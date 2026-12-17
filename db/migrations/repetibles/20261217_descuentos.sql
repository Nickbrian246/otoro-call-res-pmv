-- Descuentos que ofrece cada sucursal (militar, policía, bomberos...), los pone el gerente en Staff Manager.
-- La IA solo los menciona: se piden y se aplican al pagar en el restaurante. Repetible.
ALTER TABLE locations ADD COLUMN IF NOT EXISTS discounts text;
