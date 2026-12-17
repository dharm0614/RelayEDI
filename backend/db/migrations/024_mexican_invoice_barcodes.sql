-- Published Mexican / Mexico-Central GTINs confirmed on Open Food Facts.
-- Do not invent codes. Size is filled only when OFF or the invoice printed it.

INSERT INTO upc_database (upc, item_name, brand, pack_size, size, category, source, weight, name_normalized)
VALUES
  ('7500478045952', 'Sabritas Receta Crujiente 100g', 'Sabritas', '100g', '100g', 'Snacks', 'open_food_facts', 22, 'sabritas receta crujiente 100g'),
  ('7500478044207', 'Cheetos Colmillos 100g', 'Cheetos', '100g', '100g', 'Snacks', 'open_food_facts', 22, 'cheetos colmillos 100g'),
  ('7622201692780', 'Bubbaloo Mora Azul 47ct', 'Adams', '47ct', '239.7g', 'Candy', 'open_food_facts', 22, 'bubbaloo mora azul 47ct'),
  ('7501011143777', 'Cheetos Bolitas 40g', 'Sabritas', '40g', '40g', 'Snacks', 'open_food_facts', 22, 'cheetos bolitas 40g'),
  ('090478321004', 'Sangria Senorial', 'Jarritos', NULL, NULL, 'Beverages', 'open_food_facts', 18, 'sangria senorial'),
  ('090478321301', 'Sangria Senorial', 'Jarritos', NULL, NULL, 'Beverages', 'open_food_facts', 18, 'sangria senorial')
ON CONFLICT (upc) DO UPDATE SET
  size = COALESCE(upc_database.size, EXCLUDED.size),
  pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
  brand = COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand),
  category = COALESCE(NULLIF(upc_database.category, ''), EXCLUDED.category),
  weight = GREATEST(upc_database.weight, EXCLUDED.weight),
  name_normalized = COALESCE(NULLIF(upc_database.name_normalized, ''), EXCLUDED.name_normalized);

INSERT INTO upc_name_aliases (name_normalized, upc, source)
VALUES
  ('sabritas receta crujiente familiar 35 100 gr', '7500478045952', 'open_food_facts'),
  ('sabritas receta crujiente 100g', '7500478045952', 'open_food_facts'),
  ('sabritas cheetos colmillo grande 16 100 grmas', '7500478044207', 'open_food_facts'),
  ('cheetos colmillos 100g', '7500478044207', 'open_food_facts'),
  ('adams bubbaloo mora azul 47 pz', '7622201692780', 'open_food_facts'),
  ('bubbaloo mora azul 47ct', '7622201692780', 'open_food_facts'),
  ('cheetos bolitas 40g', '7501011143777', 'open_food_facts')
ON CONFLICT (name_normalized, upc) DO NOTHING;
