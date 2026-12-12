-- =====================================================================
-- Dirección de cada sucursal: la IA la dice si el cliente pregunta dónde estamos.
-- locations.address: texto; NULL = la IA no la sabe (como antes).
-- Repetible: la corre el deploy. Solo llena la de Hoover si todavía está vacía (no pisa cambios hechos después).
-- =====================================================================
BEGIN;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS address varchar(200);
UPDATE locations
   SET address = '3435 South Shades Crest Road, Hoover, Alabama'
 WHERE address IS NULL AND name ILIKE '%hoover%';
COMMIT;
