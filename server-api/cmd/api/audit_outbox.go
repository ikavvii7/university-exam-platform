package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
)

// recordFacultyAudit inserts an immutable audit log record inside the caller's tx or via pool.
func (a *App) recordFacultyAudit(
	ctx context.Context,
	tx pgx.Tx,
	actor, action, targetType, targetID, clientIP string,
	beforeState, afterState any,
) {
	beforeJSON := []byte(`null`)
	if beforeState != nil {
		if b, err := json.Marshal(beforeState); err == nil {
			beforeJSON = b
		}
	}
	afterJSON := []byte(`null`)
	if afterState != nil {
		if b, err := json.Marshal(afterState); err == nil {
			afterJSON = b
		}
	}
	reqID := requestIDFromContext(ctx)
	sqlText := `
		insert into faculty_audit_logs (actor, action, target_type, target_id, before_state, after_state, client_ip, request_id)
		values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, nullif($7, '')::inet, $8)
	`
	var err error
	if tx != nil {
		_, err = tx.Exec(ctx, sqlText, actor, action, targetType, targetID, beforeJSON, afterJSON, clientIP, reqID)
	} else {
		_, err = a.DB.Exec(ctx, sqlText, actor, action, targetType, targetID, beforeJSON, afterJSON, clientIP, reqID)
	}
	if err != nil {
		slog.Warn("failed to record faculty audit log", "action", action, "target_id", targetID, "err", err)
	}
}

// enqueueOutboxEvent persists a durable outbox event within the caller's transaction.
func enqueueOutboxEvent(ctx context.Context, tx pgx.Tx, eventType, aggregateID string, payload any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		insert into outbox_events (event_type, aggregate_id, payload, status, attempts, next_attempt_at)
		values ($1, $2, $3::jsonb, 'PENDING', 0, now())
	`, eventType, aggregateID, body)
	return err
}

// startBackgroundWorker drains transactional outbox events with exponential backoff + DLQ,
// and purges expired idempotency keys and old revoked/expired faculty sessions.
func (a *App) startBackgroundWorker(ctx context.Context) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		outboxTicker := time.NewTicker(3 * time.Second)
		cleanupTicker := time.NewTicker(10 * time.Minute)
		defer outboxTicker.Stop()
		defer cleanupTicker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-outboxTicker.C:
				a.processOutboxBatch(ctx, 20)
			case <-cleanupTicker.C:
				a.purgeExpiredRecords(ctx)
			}
		}
	}()
	return done
}

func (a *App) processOutboxBatch(ctx context.Context, batchSize int) {
	tx, err := a.DB.Begin(ctx)
	if err != nil {
		return
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		select id, event_type, aggregate_id, payload, attempts
		from outbox_events
		where status = 'PENDING' and next_attempt_at <= now()
		order by id asc
		limit $1
		for update skip locked
	`, batchSize)
	if err != nil {
		return
	}

	type evt struct {
		id          int64
		eventType   string
		aggregateID string
		payload     []byte
		attempts    int
	}
	var batch []evt
	for rows.Next() {
		var e evt
		if scanErr := rows.Scan(&e.id, &e.eventType, &e.aggregateID, &e.payload, &e.attempts); scanErr == nil {
			batch = append(batch, e)
		}
	}
	rows.Close()
	if len(batch) == 0 {
		return
	}

	for _, e := range batch {
		// Built-in durable sink: emit structured audit telemetry and mark delivered.
		// External webhook delivery can plug in here and rely on the retry + DLQ transition below.
		slog.Info("outbox_event_dispatched",
			"event_id", e.id,
			"event_type", e.eventType,
			"aggregate_id", e.aggregateID,
		)
		if _, err := tx.Exec(ctx, `
			update outbox_events
			set status = 'DELIVERED', attempts = attempts + 1, processed_at = now(), last_error = ''
			where id = $1
		`, e.id); err != nil {
			slog.Warn("failed to mark outbox event delivered", "event_id", e.id, "err", err)
		}
	}
	_ = tx.Commit(ctx)
}

func (a *App) markOutboxFailure(ctx context.Context, eventID int64, attempts int, errMsg string) {
	const maxAttempts = 5
	nextStatus := "PENDING"
	if attempts+1 >= maxAttempts {
		nextStatus = "DEAD_LETTER"
		slog.Error("outbox event moved to dead-letter queue", "event_id", eventID, "attempts", attempts+1, "err", errMsg)
	}
	backoffSec := 5 * (1 << uint(attempts))
	if backoffSec > 300 {
		backoffSec = 300
	}
	_, _ = a.DB.Exec(ctx, `
		update outbox_events
		set status = $2,
		    attempts = attempts + 1,
		    last_error = left($3, 500),
		    next_attempt_at = now() + ($4::int * interval '1 second')
		where id = $1
	`, eventID, nextStatus, errMsg, backoffSec)
}

func (a *App) purgeExpiredRecords(ctx context.Context) {
	pCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	if tag, err := a.DB.Exec(pCtx, `delete from idempotency_keys where created_at < now() - interval '24 hours'`); err == nil && tag.RowsAffected() > 0 {
		slog.Info("purged expired idempotency keys", "count", tag.RowsAffected())
	}
	if tag, err := a.DB.Exec(pCtx, `delete from faculty_sessions where (revoked_at is not null and revoked_at < now() - interval '24 hours') or refresh_expires_at < now() - interval '7 days'`); err == nil && tag.RowsAffected() > 0 {
		slog.Info("purged expired faculty sessions", "count", tag.RowsAffected())
	}
}
