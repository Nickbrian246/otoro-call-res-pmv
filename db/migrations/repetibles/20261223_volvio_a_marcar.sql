-- "Volvió a marcar": marca por sucursal y teléfono de la última llamada sin pedido (ia / transfer_unanswered),
-- para alternar IA y gerente (nunca dos veces seguidas al gerente). Repetible.
CREATE TABLE IF NOT EXISTS callback_marks (
  location_id int NOT NULL,
  phone varchar(32) NOT NULL,
  reason varchar(24) NOT NULL,
  started_at timestamptz NOT NULL,
  PRIMARY KEY (location_id, phone)
);
