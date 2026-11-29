CREATE TABLE users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, password TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','operator','reader')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
) STRICT;
CREATE TABLE sessions (
  token TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
) STRICT;
CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  lead INTEGER NOT NULL CHECK (lead BETWEEN 1 AND 365)
) STRICT;
CREATE TABLE warehouses (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
CREATE TABLE locations (
  id INTEGER PRIMARY KEY, warehouse INTEGER NOT NULL REFERENCES warehouses(id),
  name TEXT NOT NULL COLLATE NOCASE, UNIQUE(warehouse,name)
) STRICT;
CREATE TABLE products (
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL,
  category INTEGER NOT NULL REFERENCES categories(id), unit INTEGER NOT NULL REFERENCES units(id),
  supplier INTEGER REFERENCES suppliers(id), barcode TEXT UNIQUE,
  cost INTEGER NOT NULL CHECK (cost >= 0), minimum INTEGER NOT NULL CHECK (minimum >= 0),
  created TEXT NOT NULL
) STRICT;
CREATE TABLE orders (
  id INTEGER PRIMARY KEY, supplier INTEGER NOT NULL REFERENCES suppliers(id),
  location INTEGER NOT NULL REFERENCES locations(id), created TEXT NOT NULL,
  due TEXT NOT NULL, note TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1))
) STRICT;
CREATE TABLE order_lines (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
  product INTEGER NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK(quantity > 0),
  received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND quantity),
  UNIQUE(order_id,product)
) STRICT;
CREATE TABLE operations (
  id INTEGER PRIMARY KEY, request TEXT NOT NULL UNIQUE, actor INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL, at TEXT NOT NULL, note TEXT NOT NULL, entity INTEGER, fingerprint TEXT NOT NULL
) STRICT;
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY, operation INTEGER NOT NULL REFERENCES operations(id),
  product INTEGER NOT NULL REFERENCES products(id), location INTEGER NOT NULL REFERENCES locations(id),
  delta INTEGER NOT NULL, balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000),
  prior INTEGER, counted INTEGER, order_line INTEGER REFERENCES order_lines(id),
  UNIQUE(operation,product,location)
) STRICT;
CREATE INDEX ledger_pair ON ledger(product,location,id DESC);
CREATE INDEX operations_date ON operations(at);
CREATE UNIQUE INDEX unique_receipt_reference ON operations(entity,note COLLATE NOCASE) WHERE action='receive';
CREATE INDEX session_expiry ON sessions(expires);
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;
CREATE TRIGGER operations_no_update BEFORE UPDATE ON operations BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE TRIGGER operations_no_delete BEFORE DELETE ON operations BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE VIEW stock AS
  SELECT l.product,l.location,l.balance,l.id AS version FROM ledger l
  JOIN (SELECT MAX(id) AS id FROM ledger GROUP BY product,location) latest ON latest.id=l.id;
CREATE VIEW history AS
  SELECT l.*,o.at,o.action,o.note,u.name AS actor,p.sku,p.name AS product_name,
    w.name || ' / ' || s.name AS place,ol.order_id
  FROM ledger l JOIN operations o ON o.id=l.operation JOIN users u ON u.id=o.actor
  JOIN products p ON p.id=l.product JOIN locations s ON s.id=l.location
  JOIN warehouses w ON w.id=s.warehouse LEFT JOIN order_lines ol ON ol.id=l.order_line;
