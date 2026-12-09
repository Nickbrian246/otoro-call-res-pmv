-- =====================================================================
-- Categorías del menú editables desde Staff Manager (con sus reglas para la IA) y horario por sucursal.
-- Repetible: la corre el deploy antes de cambiar de versión. No borra datos.
--  1. locations.hours: horario por día (JSON). NULL = sin horario (la IA se porta como antes).
--  2. menu_categories: categorías por sucursal (nombre, orden, reglas en texto libre para la IA).
--  3. menu_items.category_name pasa de enum a texto (los valores se conservan tal cual), para poder crear
--     categorías nuevas sin tocar el esquema. Su valor es el "slug" de la categoría.
--  4. Cada sucursal que todavía no tiene categorías recibe las 9 de siempre, con las que ya usan sus platillos.
-- =====================================================================
BEGIN;

ALTER TABLE locations ADD COLUMN IF NOT EXISTS hours jsonb;

CREATE TABLE IF NOT EXISTS menu_categories (
  id          serial PRIMARY KEY,
  location_id int NOT NULL,
  slug        varchar(60) NOT NULL,
  name        varchar(80) NOT NULL,
  rules       text,
  position    int NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS menu_categories_location_slug_uq ON menu_categories (location_id, slug);
CREATE INDEX IF NOT EXISTS menu_categories_location_position_idx ON menu_categories (location_id, position);

-- De enum a texto: la segunda vez ya es varchar y no cambia nada.
ALTER TABLE menu_items ALTER COLUMN category_name TYPE varchar(60) USING category_name::text;

-- Solo para sucursales sin ninguna categoría (así no revive las que el gerente borró).
INSERT INTO menu_categories (location_id, slug, name, position)
SELECT l.id, c.slug, c.name, c.position
FROM locations l
CROSS JOIN (VALUES
  ('specials', 'Specials', 10),
  ('bowls', 'Bowls', 20),
  ('sides_appetizers', 'Sides & Appetizers', 30),
  ('wings', 'Wings', 40),
  ('drinks', 'Drinks', 50),
  ('sushi', 'Sushi', 60),
  ('combos', 'Combos', 70),
  ('dinners', 'Dinners', 80),
  ('bento', 'Bento Box', 90)
) AS c(slug, name, position)
WHERE NOT EXISTS (SELECT 1 FROM menu_categories mc WHERE mc.location_id = l.id);

-- Platillos con una categoría que su sucursal no tiene (no debería pasar): se le crea para que no se pierdan.
INSERT INTO menu_categories (location_id, slug, name, position)
SELECT DISTINCT mi.location_id, mi.category_name, initcap(replace(mi.category_name, '_', ' ')), 1000
FROM menu_items mi
WHERE NOT EXISTS (
  SELECT 1 FROM menu_categories mc WHERE mc.location_id = mi.location_id AND mc.slug = mi.category_name
);

-- Al terminar cada llamada se busca su pedido por call_id: con índice no recorre toda la tabla.
CREATE INDEX IF NOT EXISTS phone_orders_call_id_idx ON phone_orders (call_id);

COMMIT;
