-- Lista negra en dos intentos (Nick, 26 dic.). Repetible.
-- Aviso en grande en la tableta para el pedido de un cliente que ya no recogió uno.
ALTER TABLE phone_orders ADD COLUMN IF NOT EXISTS alert text;
-- Los 5 clientes que se sacaron a mano de la lista negra el 26 dic. ya tenían un pedido sin recoger:
-- quedan con el primer aviso y vuelven a las reglas automáticas.
UPDATE customers SET list = 'warning', list_manual = false
  WHERE list = 'none' AND list_manual = true AND list_reason LIKE 'Lista negra limpiada%';
