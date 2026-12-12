-- =====================================================================
-- Missed Orders: llamadas que terminaron sin pedido, con la conversación y un resumen para la tableta.
-- Columnas nuevas opcionales: no cambia nada de lo que ya funciona. Repetible: la corre el deploy.
-- =====================================================================
BEGIN;
ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS transcript jsonb;
ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS summary text;
ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
CREATE INDEX IF NOT EXISTS call_logs_missed_idx ON call_logs (location_id, started_at)
  WHERE transcript IS NOT NULL;
COMMIT;
