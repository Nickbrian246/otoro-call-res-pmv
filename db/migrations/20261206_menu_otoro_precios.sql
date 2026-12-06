-- =====================================================================
-- Migración: menú de Otoro Hibachi con precios actualizados
-- Fecha: 2026-12-06
--
-- Fuente: los menús de las pantallas de Otoro en Menu Studio, las versiones
--   que están en producción (Proposal 2 v9: Specials/Combos/Bento/Bowl/Drinks,
--   Proposal 7 v7: Appetizers/Sides/Wings, Proposal 8 v7: Sushi).
--   Los Dinners no están en las pantallas: vienen del asistente de Telnyx.
-- Precios en USD, antes de impuestos.
--
-- 88 platillos: specials 8, combos 9, dinners 16, bento 7, bowls 6, sides_appetizers 21, wings 2, sushi 18, drinks 1
--
-- Qué hace:
--   1. Agrega la categoría 'bento' al enum (no existía).
--   2. Marca TODO el menú actual como 'inactive' (no borra nada: los
--      pedidos viejos y los ids siguen valiendo).
--   3. Inserta o actualiza cada platillo de la sucursal 1 por nombre y lo deja 'active'.
--   Requiere el esquema de 20261206_esquema.sql (tabla locations, columna location_id).
--   Un platillo viejo que ya no está en esta lista queda 'inactive'.
--
-- Es idempotente: se puede correr varias veces.
-- Correr con:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261206_menu_otoro_precios.sql
--
-- OJO en el código: agrega 'bento' a MENU_CATEGORIES (src/menu/menu.entities.ts)
-- y a CATEGORY_TITLES (src/menu/menu.service.ts), o en desarrollo
-- TypeORM (synchronize) intentará quitar el valor del enum.
-- =====================================================================

-- 1. Nueva categoría. Va fuera de la transacción: un valor nuevo de enum
--    no se puede usar en la misma transacción que lo crea.
ALTER TYPE menu_items_category_name_enum ADD VALUE IF NOT EXISTS 'bento';

BEGIN;

-- 2. Todo el menú de la sucursal 1 (la principal) inactivo; lo que siga en el menú se reactiva abajo.
UPDATE menu_items SET status = 'inactive' WHERE location_id = 1;

-- 3. Menú actualizado.
INSERT INTO menu_items
    (location_id, display_name, price, description, details, category_name, category_temperature, extras, status)
VALUES
    (1, 'Hibachi Veggies', 9.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice.', 'specials', 'hot', NULL, 'active'),
    (1, 'Teriyaki Chicken', 11.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice.', 'specials', 'hot', NULL, 'active'),
    (1, 'Hibachi Shrimp', 12.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'specials', 'hot', NULL, 'active'),
    (1, 'Hibachi Steak', 12.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'specials', 'hot', NULL, 'active'),
    (1, 'Hibachi Filet Mignon', 15.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'specials', 'hot', NULL, 'active'),
    (1, 'Hibachi Salmon', 14.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'specials', 'hot', NULL, 'active'),
    (1, 'Hibachi Scallop', 14.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'specials', 'hot', NULL, 'active'),
    (1, 'Hibachi Mahi Mahi', 14.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Comes with vegetables and fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'specials', 'hot', NULL, 'active'),
    (1, 'Chicken & Shrimp', 14.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Chicken & Scallops', 16.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Steak & Chicken', 15.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Steak & Shrimp', 16.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Steak, Salmon & Shrimp', 21.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Filet Mignon & Shrimp', 17.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Filet Mignon & Chicken', 16.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Salmon & Shrimp', 16.00, NULL, 'Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Wings & Shrimp', 14.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice and the wing flavor: Teriyaki, Sweet Chili or Hot & Sweet Sriracha. Cooked to order / may contain raw ingredients.', 'combos', 'hot', NULL, 'active'),
    (1, 'Chicken Dinner', 14.00, NULL, 'Comes with vegetables, rice, noodles and salad. 8 oz of protein.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Steak Dinner', 15.00, NULL, 'Comes with vegetables, rice, noodles and salad. 8 oz of protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Shrimp Dinner', 15.00, NULL, 'Comes with vegetables, rice, noodles and salad. 8 oz of protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Salmon Dinner', 16.00, NULL, 'Comes with vegetables, rice, noodles and salad. 8 oz of protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Filet Mignon Dinner', 19.00, NULL, 'Comes with vegetables, rice, noodles and salad. 8 oz of protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Scallop Dinner', 19.00, NULL, 'Comes with vegetables, rice, noodles and salad. 8 oz of protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Chicken & Shrimp Dinner', 16.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Steak & Chicken Dinner', 17.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Steak & Shrimp Dinner', 18.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Filet & Shrimp Dinner', 19.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Steak, Chicken & Shrimp Dinner', 21.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Chicken, Shrimp & Scallop Dinner', 21.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Filet Mignon, Chicken & Shrimp Dinner', 23.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Filet, Chicken & Scallop Dinner', 24.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Steak, Shrimp & Scallop Dinner', 24.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Shrimp, Scallop & Salmon Dinner', 25.00, NULL, 'Comes with vegetables, rice, noodles and salad. 5 oz of each protein. Cooked to order / may contain raw ingredients.', 'dinners', 'hot', NULL, 'active'),
    (1, 'Teriyaki Chicken Bento', 12.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only.', 'bento', 'hot', NULL, 'active'),
    (1, 'Steak Bento', 13.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only. Cooked to order / may contain raw ingredients.', 'bento', 'hot', NULL, 'active'),
    (1, 'Shrimp Bento', 13.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only. Cooked to order / may contain raw ingredients.', 'bento', 'hot', NULL, 'active'),
    (1, 'Vegetable Bento', 10.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only.', 'bento', 'hot', NULL, 'active'),
    (1, 'Salmon Bento', 14.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only. Cooked to order / may contain raw ingredients.', 'bento', 'hot', NULL, 'active'),
    (1, 'Scallops Bento', 15.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only. Cooked to order / may contain raw ingredients.', 'bento', 'hot', NULL, 'active'),
    (1, 'Filet Mignon Bento', 16.00, NULL, '2 pieces California Roll, 1 Spring Roll, vegetables, edamame, and fried rice (egg only) or steamed rice; ask which rice. Substitutions: rice or vegetables only. Cooked to order / may contain raw ingredients.', 'bento', 'hot', NULL, 'active'),
    (1, 'Teriyaki Chicken Bowl', 8.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice.', 'bowls', 'hot', NULL, 'active'),
    (1, 'Steak Bowl', 10.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'bowls', 'hot', NULL, 'active'),
    (1, 'Shrimp Bowl', 10.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'bowls', 'hot', NULL, 'active'),
    (1, 'Vegetable Bowl', 7.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice.', 'bowls', 'hot', NULL, 'active'),
    (1, 'Filet Bowl', 12.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice. Cooked to order / may contain raw ingredients.', 'bowls', 'hot', NULL, 'active'),
    (1, 'Sesame Bowl', 9.00, NULL, 'Comes with fried rice (egg only) or steamed rice; ask which rice.', 'bowls', 'hot', NULL, 'active'),
    (1, 'Spring Rolls', 4.00, NULL, '3 pieces Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Crab Rangoon', 5.00, NULL, '4 pieces Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Edamame', 5.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Gyoza', 6.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Fire Cracker Shrimp', 9.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Chicken Fingers with Fries', 7.00, NULL, '4 pieces, with fries', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Soft Shell Crab', 8.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Shrimp Tempura', 8.00, NULL, '6 pieces Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Calamari', 8.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Fried Ice Cream', 6.00, NULL, NULL, 'sides_appetizers', 'cold', NULL, 'active'),
    (1, 'Side Chicken', 7.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Shrimp', 8.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Scallops', 8.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Steak', 8.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Filet Mignon', 10.00, NULL, 'Cooked to order / may contain raw ingredients.', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Sesame Chicken', 7.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Salad with OTORO dressing', 4.00, NULL, 'Comes with OTORO dressing', 'sides_appetizers', 'cold', NULL, 'active'),
    (1, 'Side Steamed Rice', 3.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Fried Rice', 4.00, NULL, 'Egg only', 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Side Fries', 3.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Noodles', 4.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    (1, 'Wings 5 pcs', 8.00, NULL, '5 pieces; flavors: Teriyaki, Sweet Chili or Hot & Sweet Sriracha; comes with fried rice (egg only) or steamed rice. Ask flavor and rice.', 'wings', 'hot', NULL, 'active'),
    (1, 'Wings 10 pcs', 12.00, NULL, '10 pieces; flavors: Teriyaki, Sweet Chili or Hot & Sweet Sriracha; comes with fried rice (egg only) or steamed rice. Ask flavor and rice.', 'wings', 'hot', NULL, 'active'),
    (1, 'California Roll', 7.00, 'Crabstick, avocado, cucumber, masago', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Deep Fried California Roll', 8.00, 'Crabstick, avocado, cucumber, masago, deep fried', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Eel sauce', 'active'),
    (1, 'Spicy Tuna Roll', 8.00, 'Spicy tuna, cucumber', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Spicy Crab Roll', 8.00, 'Spicy crab, cucumber', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Cucumber Roll', 6.00, NULL, '8 pieces. Caller may ask for spicy mayo or eel sauce.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Veggie Roll', 6.00, 'Cucumber, avocado, carrots', '8 pieces. Caller may ask for spicy mayo or eel sauce.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Salmon Roll', 8.00, NULL, '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Crunchy Shrimp Roll', 9.00, 'Fried shrimp, crab mix, cucumber', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Eel sauce', 'active'),
    (1, 'Crimson Roll', 12.00, 'Shrimp tempura, crab, avocado; topped with tuna', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Tiger Roll', 12.00, 'Crab, cucumber; topped with cooked shrimp and avocado', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Spicy mayo, eel sauce', 'active'),
    (1, 'University Roll', 12.00, 'Crab, crawfish, crab mix, cream cheese, deep fried', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Spicy mayo, eel sauce', 'active'),
    (1, 'Philly Roll', 8.00, 'Smoked salmon, cream cheese, avocado', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Super Crunch Roll', 11.00, 'Fried shrimp, crab, cucumber, cream cheese; topped with smoked salmon and crunch', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Spicy mayo, eel sauce', 'active'),
    (1, 'Rainbow Roll', 12.00, 'Fried shrimp, crab, cucumber; topped with tuna, white fish, salmon, shrimp', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Volcano Roll', 12.00, 'Fried shrimp, cream cheese, cucumber; topped with spicy mixed seafood', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Eel sauce', 'active'),
    (1, 'OTORO Roll', 12.00, 'Fried shrimp, crab sticks, cucumber; topped with raw salmon and tuna', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Spider Roll', 12.00, 'Crab, cucumber, avocado, masago on top', '8 pieces. Caller may ask for spicy mayo or eel sauce. Cooked to order / may contain raw ingredients.', 'sushi', 'cold', 'Eel sauce', 'active'),
    (1, 'Avocado Roll', 8.00, 'Cucumber, carrots, avocado', '8 pieces. Caller may ask for spicy mayo or eel sauce.', 'sushi', 'cold', NULL, 'active'),
    (1, 'Coke products', 2.80, NULL, 'Coca-Cola soft drinks; ask which one.', 'drinks', 'cold', NULL, 'active')
ON CONFLICT (location_id, display_name) DO UPDATE SET
    price                = EXCLUDED.price,
    description          = EXCLUDED.description,
    details              = EXCLUDED.details,
    category_name        = EXCLUDED.category_name,
    category_temperature = EXCLUDED.category_temperature,
    extras               = EXCLUDED.extras,
    status               = 'active';

COMMIT;

