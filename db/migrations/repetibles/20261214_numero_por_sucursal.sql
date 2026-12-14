-- =====================================================================
-- Número de pedido por sucursal: cada restaurante lleva su propia cuenta (antes se decía el id global,
-- así que Leeds y Hoover compartían números). Los pedidos que ya existen se numeran en orden dentro de
-- su sucursal. Repetible: la corre el deploy; solo llena los que no tienen número.
-- =====================================================================
BEGIN;
ALTER TABLE phone_orders ADD COLUMN IF NOT EXISTS number int;

WITH sin_numero AS (
  SELECT o.id,
         COALESCE((SELECT MAX(p.number) FROM phone_orders p WHERE p.location_id = o.location_id), 0)
           + ROW_NUMBER() OVER (PARTITION BY o.location_id ORDER BY o.id) AS n
    FROM phone_orders o
   WHERE o.number IS NULL
)
UPDATE phone_orders o
   SET number = s.n
  FROM sin_numero s
 WHERE o.id = s.id;

CREATE UNIQUE INDEX IF NOT EXISTS phone_orders_location_number
    ON phone_orders (location_id, number);
COMMIT;
