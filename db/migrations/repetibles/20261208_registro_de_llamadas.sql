-- =====================================================================
-- Registro de llamadas contestadas por la IA (para los reportes de Staff Manager).
-- Tabla nueva: no cambia nada de lo que ya funciona. Repetible: la corre el deploy.
-- =====================================================================
BEGIN;
CREATE TABLE IF NOT EXISTS call_logs (
  id           serial PRIMARY KEY,
  call_id      varchar(200) NOT NULL,
  location_id  int NOT NULL,
  caller_phone varchar(32) NOT NULL DEFAULT '',
  started_at   timestamptz NOT NULL,
  ended_at     timestamptz,
  duration_sec int,
  outcome      varchar(16) NOT NULL DEFAULT 'in_progress',
  order_id     int
);
CREATE UNIQUE INDEX IF NOT EXISTS call_logs_call_id_uq ON call_logs (call_id);
CREATE INDEX IF NOT EXISTS call_logs_location_started_idx ON call_logs (location_id, started_at);
COMMIT;
