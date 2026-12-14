-- "Agotado hoy" por platillo (cada sucursal tiene sus propios platillos). Repetible.
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS sold_out_until timestamptz;
