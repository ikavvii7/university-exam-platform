export function SidebarSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading assessments" style={{ padding: 6 }}>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="skeleton-card">
          <div className="skeleton-line" style={{ width: i % 2 === 0 ? "78%" : "64%", height: 12 }} />
          <div className="skeleton-line" style={{ width: "45%", height: 10, marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="table-wrap" aria-busy="true" aria-label="Loading table">
      <table className="data-table">
        <thead>
          <tr>
            {Array.from({ length: cols }).map((_, i) => (
              <th key={i}>
                <div className="skeleton-line" style={{ width: "60%", height: 10 }} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, r) => (
            <tr key={r}>
              {Array.from({ length: cols }).map((_, c) => (
                <td key={c}>
                  <div className="skeleton-line" style={{ width: c === 0 ? "70%" : "85%", height: 11 }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QuestionListSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading questions" style={{ padding: 6 }}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="skeleton-card">
          <div className="skeleton-line" style={{ width: "55%", height: 10 }} />
          <div className="skeleton-line" style={{ width: "86%", height: 12, marginTop: 6 }} />
        </div>
      ))}
    </div>
  );
}
