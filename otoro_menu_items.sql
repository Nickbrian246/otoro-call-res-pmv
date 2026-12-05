-- Menu items extracted from the provided OTORO menu photos.
-- PostgreSQL
-- Prices are in USD.
-- NULL means the menu did not show a readable description/detail.

INSERT INTO menu_items (display_name, price, description, details)
VALUES
    -- SUSHI (8 PIECES)
    ('California Roll', 6.00, 'Crabstick, avocado, cucumber, masago', 'No sauce'),
    ('Spicy Tuna Roll', 7.00, 'Spicy tuna, cucumber', 'No sauce'),
    ('Spicy Crab Roll', 7.00, 'Spicy crab, cucumber', 'No sauce'),
    ('Cucumber Roll', 5.00, NULL, 'No sauce'),
    ('Veggie Roll', 6.00, 'Cucumber, avocado, carrots', 'No sauce'),
    ('Salmon Roll', 6.00, NULL, 'No sauce'),
    ('Crunchy Shrimp', 8.00, 'Fried shrimp, crab mix, cucumber', 'Eel sauce'),
    ('Super Crunch', 10.00, 'Fried shrimp, crab, cucumber, smoked salmon, crunchy topping, cream cheese',
        'Crunchy topping, spicy mayo, eel sauce'),
    ('Rainbow Roll', 11.00, 'Fried shrimp, crab, cucumber, tuna, white fish, salmon, shrimp', 'No sauce'),
    ('University Roll', 11.00, 'Spicy crawfish, crab mix, cream cheese, deep fried', 'Spicy mayo, eel sauce'),
    ('Philly Roll', 7.00, 'Smoked salmon, cream cheese, avocado', 'No sauce'),
    ('Tiger Roll', 11.00, 'Crab, avocado on top and inside, cucumber, cooked shrimp', 'Spicy mayo, eel sauce'),
    ('Crimson Roll', 11.00, 'Shrimp tempura, crab, avocado, tuna', 'No sauce'),
    ('Volcano Roll', 11.00, 'Fried shrimp, cream cheese, cucumber, spicy mixed seafood', 'Eel sauce'),
    ('OTORO Roll', 11.00, 'Fried shrimp, crab sticks, cucumber, topped with raw salmon and tuna', 'No sauce'),
    ('Spider Roll', 11.00, 'Crab, cucumber, avocado, masago', 'Eel sauce'),
    ('Avocado Roll', 8.00, 'Cucumber, carrots, avocado', 'No sauce'),

    -- SIDES & APPETIZERS
    ('Spring Rolls', 3.00, NULL, '3 pieces'),
    ('Crab Rangoon', 4.00, NULL, '4 pieces'),
    ('Edamame', 4.00, NULL, NULL),
    ('Sesame Chicken', 6.00, NULL, NULL),
    ('Gyoza', 5.00, NULL, NULL),
    ('Noodles', 2.50, NULL, NULL),
    ('Side Chicken', 6.00, NULL, NULL),
    ('Side Shrimp', 7.00, NULL, NULL),
    ('Side Scallops', 8.00, NULL, NULL),
    ('Side Steak', 7.00, NULL, NULL),
    ('Side Filet Mignon', 9.00, NULL, NULL),
    ('Salad w/ OTORO dressing', 3.00, NULL, 'Includes OTORO dressing'),
    ('Calamari', 7.00, NULL, NULL),
    ('Steamed Rice', 2.00, NULL, NULL),
    ('Fried Rice', 2.50, NULL, 'Egg only'),
    ('Chicken Fingers w/Fries', 6.00, NULL, '4 pieces'),
    ('Fries', 3.00, NULL, NULL),
    ('Firecracker Shrimp', 6.00, NULL, NULL),

    -- OTORO WINGS
    ('Wings 5pc', 7.00, NULL, '5 pieces; flavors: Teriyaki, Sweet Chili, Hot & Sweet Sriracha'),
    ('Wings 10pc', 12.00, NULL, '10 pieces; flavors: Teriyaki, Sweet Chili, Hot & Sweet Sriracha'),
    ('Wings 5pc & Shrimp', 13.00, NULL,
        'Served with fried rice (egg only) or steamed rice; flavors: Teriyaki, Sweet Chili, Hot & Sweet Sriracha'),

    -- ADDITIONAL ITEM VISIBLE IN THE PHOTO
    ('Salmon & Shrimp', 14.00, 'Broccoli, zucchini, onions, carrots, mushrooms',
        'Served with fried rice (egg only) or steamed rice');

-- Not included:
-- Drinks: prices were not visible in the photo.
-- Some Bowl / Box entries: names and/or prices were cut off by the photo framing.
