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
  lead INTEGER NOT NULL CHECK (lead BETWEEN 1 AND 365),
  lead_std_days REAL NOT NULL DEFAULT 0 CHECK (lead_std_days >= 0),
  currency TEXT NOT NULL DEFAULT 'MXN',
  order_days TEXT NOT NULL DEFAULT '1,2,3,4,5',
  delivery_days TEXT NOT NULL DEFAULT '1,2,3,4,5',
  payment_terms TEXT NOT NULL DEFAULT '',
  contact_note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE warehouses (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE) STRICT;
CREATE TABLE locations (
  id INTEGER PRIMARY KEY, warehouse INTEGER NOT NULL REFERENCES warehouses(id),
  name TEXT NOT NULL COLLATE NOCASE,
  zone TEXT NOT NULL DEFAULT '',
  aisle TEXT NOT NULL DEFAULT '',
  rack TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL DEFAULT '',
  location_type TEXT NOT NULL DEFAULT 'storage' CHECK (location_type IN ('storage','receiving','picking','staging','quarantine')),
  capacity INTEGER CHECK (capacity IS NULL OR capacity >= 0),
  UNIQUE(warehouse,name)
) STRICT;
CREATE TABLE products (
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL,
  category INTEGER NOT NULL REFERENCES categories(id), unit INTEGER NOT NULL REFERENCES units(id),
  supplier INTEGER REFERENCES suppliers(id), barcode TEXT UNIQUE,
  cost INTEGER NOT NULL CHECK (cost >= 0), minimum INTEGER NOT NULL CHECK (minimum >= 0),
  created TEXT NOT NULL,
  tracking_mode TEXT NOT NULL DEFAULT 'none' CHECK (tracking_mode IN ('none','lot','serial')),
  allocation_policy TEXT NOT NULL DEFAULT 'FIFO' CHECK (allocation_policy IN ('FIFO','FEFO')),
  shelf_life_days INTEGER CHECK (shelf_life_days IS NULL OR shelf_life_days BETWEEN 1 AND 3650),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical','high','normal','low')),
  service_level REAL NOT NULL DEFAULT 0.95 CHECK (service_level BETWEEN 0.50 AND 0.999),
  storage_units REAL NOT NULL DEFAULT 1.0 CHECK (storage_units > 0)
) STRICT;
CREATE TABLE orders (
  id INTEGER PRIMARY KEY, supplier INTEGER NOT NULL REFERENCES suppliers(id),
  location INTEGER NOT NULL REFERENCES locations(id), created TEXT NOT NULL,
  due TEXT NOT NULL, note TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1)),
  currency TEXT NOT NULL DEFAULT 'MXN',
  status_note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE TABLE order_lines (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
  product INTEGER NOT NULL REFERENCES products(id), quantity INTEGER NOT NULL CHECK(quantity > 0),
  received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND quantity),
  unit_cost INTEGER CHECK(unit_cost IS NULL OR unit_cost >= 0),
  rejected INTEGER NOT NULL DEFAULT 0 CHECK(rejected >= 0),
  discrepancy_note TEXT NOT NULL DEFAULT '',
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
CREATE INDEX order_lines_product ON order_lines(product);
CREATE INDEX orders_open_loc ON orders(closed,location);
CREATE TABLE stock_current (
  product INTEGER NOT NULL REFERENCES products(id),
  location INTEGER NOT NULL REFERENCES locations(id),
  balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000),
  version INTEGER NOT NULL,
  PRIMARY KEY(product,location)
) STRICT;
CREATE INDEX stock_current_loc ON stock_current(location,product);
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'immutable ledger'); END;
CREATE TRIGGER operations_no_update BEFORE UPDATE ON operations BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE TRIGGER operations_no_delete BEFORE DELETE ON operations BEGIN SELECT RAISE(ABORT,'immutable audit'); END;
CREATE TRIGGER ledger_sync_stock_current AFTER INSERT ON ledger BEGIN
  INSERT INTO stock_current(product,location,balance,version)
  VALUES (NEW.product,NEW.location,NEW.balance,NEW.id)
  ON CONFLICT(product,location) DO UPDATE SET balance=excluded.balance, version=excluded.version;
END;

-- v2: Lot & Serial Traceability (immutable sub-ledgers bound to ledger & operations)
CREATE TABLE lots (
  id INTEGER PRIMARY KEY,
  product INTEGER NOT NULL REFERENCES products(id),
  lot_code TEXT NOT NULL COLLATE NOCASE,
  mfg_date TEXT,
  expiry_date TEXT,
  created_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  UNIQUE(product, lot_code)
) STRICT;
CREATE INDEX lots_product_expiry ON lots(product, expiry_date);

CREATE TABLE lot_ledger (
  id INTEGER PRIMARY KEY,
  ledger_id INTEGER NOT NULL REFERENCES ledger(id),
  operation INTEGER NOT NULL REFERENCES operations(id),
  product INTEGER NOT NULL REFERENCES products(id),
  location INTEGER NOT NULL REFERENCES locations(id),
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000)
) STRICT;
CREATE INDEX lot_ledger_triple ON lot_ledger(product, location, lot_id, id DESC);
CREATE INDEX lot_ledger_op ON lot_ledger(operation);

CREATE TABLE lot_stock_current (
  product INTEGER NOT NULL REFERENCES products(id),
  location INTEGER NOT NULL REFERENCES locations(id),
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000000),
  version INTEGER NOT NULL,
  PRIMARY KEY(product, location, lot_id)
) STRICT;
CREATE INDEX lot_stock_loc ON lot_stock_current(location, product);

CREATE TRIGGER lot_ledger_no_update BEFORE UPDATE ON lot_ledger BEGIN SELECT RAISE(ABORT,'immutable lot ledger'); END;
CREATE TRIGGER lot_ledger_no_delete BEFORE DELETE ON lot_ledger BEGIN SELECT RAISE(ABORT,'immutable lot ledger'); END;
CREATE TRIGGER lot_ledger_sync_current AFTER INSERT ON lot_ledger BEGIN
  INSERT INTO lot_stock_current(product,location,lot_id,balance,version)
  VALUES (NEW.product,NEW.location,NEW.lot_id,NEW.balance,NEW.id)
  ON CONFLICT(product,location,lot_id) DO UPDATE SET balance=excluded.balance, version=excluded.version;
END;

CREATE TABLE serials (
  id INTEGER PRIMARY KEY,
  product INTEGER NOT NULL REFERENCES products(id),
  serial_code TEXT NOT NULL COLLATE NOCASE,
  lot_id INTEGER REFERENCES lots(id),
  location INTEGER REFERENCES locations(id),
  status TEXT NOT NULL CHECK(status IN ('in_stock','shipped','returned','quarantined','adjusted_out')),
  mfg_date TEXT,
  expiry_date TEXT,
  last_operation INTEGER NOT NULL REFERENCES operations(id),
  UNIQUE(product, serial_code)
) STRICT;
CREATE INDEX serials_prod_loc ON serials(product, location, status);

CREATE TABLE serial_events (
  id INTEGER PRIMARY KEY,
  serial_id INTEGER NOT NULL REFERENCES serials(id),
  operation INTEGER NOT NULL REFERENCES operations(id),
  ledger_id INTEGER NOT NULL REFERENCES ledger(id),
  from_location INTEGER REFERENCES locations(id),
  to_location INTEGER REFERENCES locations(id),
  status TEXT NOT NULL,
  at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX serial_events_serial ON serial_events(serial_id, id DESC);
CREATE TRIGGER serial_events_no_update BEFORE UPDATE ON serial_events BEGIN SELECT RAISE(ABORT,'immutable serial audit'); END;
CREATE TRIGGER serial_events_no_delete BEFORE DELETE ON serial_events BEGIN SELECT RAISE(ABORT,'immutable serial audit'); END;

-- v2: Multi-supplier sourcing catalog (prices, currencies, MOQ, multiples, lead time variability)
CREATE TABLE supplier_products (
  id INTEGER PRIMARY KEY,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  supplier_sku TEXT NOT NULL DEFAULT '',
  unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
  currency TEXT NOT NULL DEFAULT 'MXN',
  moq INTEGER NOT NULL DEFAULT 1000 CHECK(moq >= 0),
  pack_multiple INTEGER NOT NULL DEFAULT 1000 CHECK(pack_multiple >= 1),
  lead_days INTEGER NOT NULL CHECK(lead_days BETWEEN 1 AND 365),
  lead_std_days REAL NOT NULL DEFAULT 0 CHECK(lead_std_days >= 0),
  preferred INTEGER NOT NULL DEFAULT 0 CHECK(preferred IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  UNIQUE(supplier_id, product_id)
) STRICT;
CREATE INDEX supplier_products_prod ON supplier_products(product_id, active);

-- v2: Warehouse operations — Cycle count policies & Pick/Preparation orders
CREATE TABLE cycle_count_policies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  scope_type TEXT NOT NULL CHECK(scope_type IN ('all','abc','category','location')),
  scope_value TEXT NOT NULL DEFAULT '',
  frequency_days INTEGER NOT NULL CHECK(frequency_days BETWEEN 1 AND 365),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  last_run_at TEXT
) STRICT;

CREATE TABLE pick_orders (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL COLLATE NOCASE UNIQUE,
  location INTEGER NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','picking','packed','dispatched','cancelled')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('critical','high','normal','low')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  dispatch_operation INTEGER REFERENCES operations(id)
) STRICT;
CREATE INDEX pick_orders_status ON pick_orders(status, location);

CREATE TABLE pick_lines (
  id INTEGER PRIMARY KEY,
  pick_order_id INTEGER NOT NULL REFERENCES pick_orders(id),
  product INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  picked INTEGER NOT NULL DEFAULT 0 CHECK(picked BETWEEN 0 AND quantity),
  lot_id INTEGER REFERENCES lots(id),
  UNIQUE(pick_order_id, product)
) STRICT;

-- v2: Replenishment Inbox Approvals (never auto-orders without explicit user authorization)
CREATE TABLE replenishment_approvals (
  id INTEGER PRIMARY KEY,
  product INTEGER NOT NULL REFERENCES products(id),
  supplier INTEGER REFERENCES suppliers(id),
  location INTEGER NOT NULL REFERENCES locations(id),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_cost INTEGER NOT NULL CHECK(unit_cost >= 0),
  currency TEXT NOT NULL DEFAULT 'MXN',
  order_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','ordered','rejected')),
  reason TEXT NOT NULL DEFAULT '',
  constraints_json TEXT NOT NULL DEFAULT '[]',
  policy TEXT NOT NULL DEFAULT 'risk_first',
  order_id INTEGER REFERENCES orders(id),
  actor INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  decided_at TEXT
) STRICT;
CREATE INDEX replenishment_approvals_status ON replenishment_approvals(status, created_at DESC);

-- v2: Decoupled Integrations Profiles & Sync Run Audit Log
CREATE TABLE integration_profiles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  connector_type TEXT NOT NULL CHECK(connector_type IN ('csv','excel_xml','rest_api','odoo','erpnext','pos_sales')),
  direction TEXT NOT NULL CHECK(direction IN ('import','export','bidirectional')),
  mapping_json TEXT NOT NULL DEFAULT '{}',
  config_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE integration_runs (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER REFERENCES integration_profiles(id),
  connector_type TEXT NOT NULL,
  direction TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('validated','completed','failed','recovered')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  payload_hash TEXT NOT NULL DEFAULT '',
  summary_json TEXT NOT NULL DEFAULT '{}',
  error_log TEXT NOT NULL DEFAULT '',
  retry_payload TEXT NOT NULL DEFAULT '',
  mapping_json TEXT NOT NULL DEFAULT '{}',
  mode TEXT NOT NULL DEFAULT 'catalog',
  recovered_by_run INTEGER,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  actor INTEGER NOT NULL REFERENCES users(id)
) STRICT;
CREATE INDEX integration_runs_profile ON integration_runs(profile_id, id DESC);

CREATE VIEW stock AS
  SELECT product,location,balance,version FROM stock_current;
CREATE VIEW history AS
  SELECT l.*,o.at,o.action,o.note,u.name AS actor,p.sku,p.name AS product_name,
    w.name || ' / ' || s.name AS place,ol.order_id
  FROM ledger l JOIN operations o ON o.id=l.operation JOIN users u ON u.id=o.actor
  JOIN products p ON p.id=l.product JOIN locations s ON s.id=l.location
  JOIN warehouses w ON w.id=s.warehouse LEFT JOIN order_lines ol ON ol.id=l.order_line;
