-- =====================================================================
-- Hora de recogida programada ("lo recojo a las 6:30"): la cocina la ve en el ticket.
-- phone_orders.pickup_at: NULL = lo antes posible (como siempre). Solo una columna nueva. Repetible.
-- =====================================================================
BEGIN;
ALTER TABLE phone_orders ADD COLUMN IF NOT EXISTS pickup_at timestamptz;
COMMIT;
