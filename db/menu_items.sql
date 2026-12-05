-- Menú de OTORO. Precios en USD.
-- Fuente: otoro_menu_items.sql (extraído de las fotos del menú), con las columnas
-- category_name, category_temperature, extras y status ya asignadas.
-- En sushi: details = porción, extras = salsas (NULL = sin salsa).
-- Recargar: npm run db:seed

INSERT INTO menu_items
    (display_name, price, description, details, category_name, category_temperature, extras, status)
VALUES
    -- SUSHI (8 PIECES)
    ('California Roll', 6.00, 'Crabstick, avocado, cucumber, masago', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Spicy Tuna Roll', 7.00, 'Spicy tuna, cucumber', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Spicy Crab Roll', 7.00, 'Spicy crab, cucumber', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Cucumber Roll', 5.00, NULL, '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Veggie Roll', 6.00, 'Cucumber, avocado, carrots', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Salmon Roll', 6.00, NULL, '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Crunchy Shrimp', 8.00, 'Fried shrimp, crab mix, cucumber', '8 pieces', 'sushi', 'cold', 'Eel sauce', 'active'),
    ('Super Crunch', 10.00, 'Fried shrimp, crab, cucumber, smoked salmon, crunchy topping, cream cheese', '8 pieces', 'sushi', 'cold', 'Crunchy topping, spicy mayo, eel sauce', 'active'),
    ('Rainbow Roll', 11.00, 'Fried shrimp, crab, cucumber, tuna, white fish, salmon, shrimp', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('University Roll', 11.00, 'Spicy crawfish, crab mix, cream cheese, deep fried', '8 pieces', 'sushi', 'cold', 'Spicy mayo, eel sauce', 'active'),
    ('Philly Roll', 7.00, 'Smoked salmon, cream cheese, avocado', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Tiger Roll', 11.00, 'Crab, avocado on top and inside, cucumber, cooked shrimp', '8 pieces', 'sushi', 'cold', 'Spicy mayo, eel sauce', 'active'),
    ('Crimson Roll', 11.00, 'Shrimp tempura, crab, avocado, tuna', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Volcano Roll', 11.00, 'Fried shrimp, cream cheese, cucumber, spicy mixed seafood', '8 pieces', 'sushi', 'cold', 'Eel sauce', 'active'),
    ('OTORO Roll', 11.00, 'Fried shrimp, crab sticks, cucumber, topped with raw salmon and tuna', '8 pieces', 'sushi', 'cold', NULL, 'active'),
    ('Spider Roll', 11.00, 'Crab, cucumber, avocado, masago', '8 pieces', 'sushi', 'cold', 'Eel sauce', 'active'),
    ('Avocado Roll', 8.00, 'Cucumber, carrots, avocado', '8 pieces', 'sushi', 'cold', NULL, 'active'),

    -- SIDES & APPETIZERS
    ('Spring Rolls', 3.00, NULL, '3 pieces', 'sides_appetizers', 'hot', NULL, 'active'),
    ('Crab Rangoon', 4.00, NULL, '4 pieces', 'sides_appetizers', 'hot', NULL, 'active'),
    ('Edamame', 4.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Sesame Chicken', 6.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Gyoza', 5.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Noodles', 2.50, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Side Chicken', 6.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Side Shrimp', 7.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Side Scallops', 8.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Side Steak', 7.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Side Filet Mignon', 9.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Salad w/ OTORO dressing', 3.00, NULL, 'Includes OTORO dressing', 'sides_appetizers', 'cold', NULL, 'active'),
    ('Calamari', 7.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Steamed Rice', 2.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Fried Rice', 2.50, NULL, 'Egg only', 'sides_appetizers', 'hot', NULL, 'active'),
    ('Chicken Fingers w/Fries', 6.00, NULL, '4 pieces', 'sides_appetizers', 'hot', NULL, 'active'),
    ('Fries', 3.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),
    ('Firecracker Shrimp', 6.00, NULL, NULL, 'sides_appetizers', 'hot', NULL, 'active'),

    -- OTORO WINGS
    ('Wings 5pc', 7.00, NULL, '5 pieces; flavors: Teriyaki, Sweet Chili, Hot & Sweet Sriracha', 'wings', 'hot', NULL, 'active'),
    ('Wings 10pc', 12.00, NULL, '10 pieces; flavors: Teriyaki, Sweet Chili, Hot & Sweet Sriracha', 'wings', 'hot', NULL, 'active'),
    ('Wings 5pc & Shrimp', 13.00, NULL, 'Served with fried rice (egg only) or steamed rice; flavors: Teriyaki, Sweet Chili, Hot & Sweet Sriracha', 'wings', 'hot', NULL, 'active'),

    -- DINNERS
    ('Salmon & Shrimp', 14.00, 'Broccoli, zucchini, onions, carrots, mushrooms', 'Served with fried rice (egg only) or steamed rice', 'dinners', 'hot', NULL, 'active');

-- Pendientes (no venían en las fotos): drinks, bowls, combos y specials.
