-- Agotado por platillo con detalle, e ingredientes agotados por sucursal (base / verdura) con hora de fin. Repetible.
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS sold_out_note text;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS ingredient_outages jsonb;
