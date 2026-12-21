-- Avisos temporales por sucursal ("no hay pollo hasta las 4 PM"), los pone el gerente en Staff Manager.
-- Lista JSON (ver src/locations/shortages.ts); null = ninguno. Se vencen solos por hora. Repetible.
ALTER TABLE locations ADD COLUMN IF NOT EXISTS shortages jsonb;
