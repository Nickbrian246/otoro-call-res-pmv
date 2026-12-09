-- =====================================================================
-- Costo de cada llamada según Telnyx (webhook call.cost, "Enable Call Cost").
-- Columnas nuevas opcionales: no cambia nada de lo que ya funciona. Repetible: la corre el deploy.
-- =====================================================================
BEGIN;
ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS telnyx_cost numeric(10,4);
ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS billed_sec int;
COMMIT;
