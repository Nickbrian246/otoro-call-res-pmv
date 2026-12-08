-- =====================================================================
-- Reglas del negocio por sucursal (se editan desde Staff Manager y se agregan al prompt de la IA).
-- locations.house_rules: texto libre; NULL = sin reglas extra (el prompt queda igual que antes).
-- Es solo una columna nueva: no cambia nada de lo que ya funciona. Repetible: la corre el deploy.
-- =====================================================================
BEGIN;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS house_rules text;
COMMIT;
