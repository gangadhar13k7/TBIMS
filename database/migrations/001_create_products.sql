CREATE TABLE products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku text NOT NULL CONSTRAINT products_sku_key UNIQUE,
  name text NOT NULL,
  category text,
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  on_hand integer NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved integer NOT NULL DEFAULT 0 CHECK (
    reserved >= 0 AND reserved <= on_hand
  ),
  CHECK (btrim(sku) <> ''),
  CHECK (btrim(name) <> ''),
  CHECK (category IS NULL OR btrim(category) <> '')
);
