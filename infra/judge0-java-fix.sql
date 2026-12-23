-- Caps OpenJDK 13 virtual memory reservations so Java (language_id = 62) compiles and
-- runs cleanly under Judge0's per-process RLIMIT_AS mode (cgroup v2 / WSL2).
-- Apply after Judge0 seeds its database on a fresh deployment:
--   docker exec -i infra-judge0-db-1 psql -U judge0 -d judge0 < infra/judge0-java-fix.sql
UPDATE languages
SET compile_cmd = '/usr/local/openjdk13/bin/javac -J-Xmx256m -J-XX:+UseSerialGC -J-XX:CompressedClassSpaceSize=64m -J-XX:MaxMetaspaceSize=128m %s Main.java',
    run_cmd     = '/usr/local/openjdk13/bin/java -Xmx128m -XX:+UseSerialGC -XX:CompressedClassSpaceSize=32m -XX:MaxMetaspaceSize=64m -XX:ReservedCodeCacheSize=32m Main'
WHERE id = 62;
