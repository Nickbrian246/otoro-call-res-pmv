-- =====================================================================
-- Ticket de cocina configurable por sucursal (se edita desde Staff Manager).
-- locations.ticket: JSON con { header[], footer[], showPhone, showPrices, showNotes, width, language }.
-- NULL = el ticket de siempre. Es solo una columna nueva: no cambia nada de lo que ya funciona.
-- Correr con:  lo corre el deploy solo (es repetible); a mano: psql ... -f db/migrations/repetibles/20261207_ticket_por_sucursal.sql
-- =====================================================================
BEGIN;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS ticket jsonb;
COMMIT;
