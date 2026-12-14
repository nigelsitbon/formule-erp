-- Formule ERP — schéma du cœur (phase 0)
-- Toute table métier porte brand_id. L'isolation entre marques est faite par la base (0002_rls.sql).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------- Marques et utilisateurs
CREATE TABLE brands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  slug        text NOT NULL UNIQUE,
  currency    char(3) NOT NULL DEFAULT 'EUR',
  country     char(2) NOT NULL DEFAULT 'FR',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Utilisateur global (une personne peut appartenir à plusieurs marques)
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE,
  name           text NOT NULL,
  password_hash  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE member_role AS ENUM (
  'direction', 'commercial', 'adv', 'compta', 'marketing',
  'supply', 'appro', 'stock', 'ecommerce', 'reglementaire'
);

-- Une personne peut tenir plusieurs rôles dans une marque (ex. commercial + ADV)
CREATE TABLE memberships (
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  roles       member_role[] NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, user_id)
);

-- Numérotation des documents par marque
CREATE TABLE number_sequences (
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  doc_type    text NOT NULL,
  prefix      text NOT NULL,
  next_value  bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (brand_id, doc_type)
);

-- ---------------------------------------------------------------- Tiers
CREATE TABLE payment_terms (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id  uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  code      text NOT NULL,
  label     text NOT NULL,
  UNIQUE (brand_id, code)
);

-- Échéancier : acompte + soldes (ex. 40 % à la commande, 30 % à 30 j, 30 % à 60 j)
CREATE TYPE due_basis AS ENUM ('order', 'invoice', 'end_of_month');
CREATE TABLE payment_term_installments (
  term_id   uuid NOT NULL REFERENCES payment_terms(id) ON DELETE CASCADE,
  brand_id  uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  seq       int  NOT NULL,
  percent   numeric(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  days      int  NOT NULL DEFAULT 0,
  basis     due_basis NOT NULL DEFAULT 'invoice',
  PRIMARY KEY (term_id, seq)
);

CREATE TABLE channels (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id  uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  code      text NOT NULL,          -- ex. FRANCE, EXPORT, WEB
  name      text NOT NULL,
  UNIQUE (brand_id, code)
);

CREATE TYPE party_role AS ENUM ('customer', 'distributor', 'vendor', 'subcontractor', 'logistician');
CREATE TABLE parties (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id         uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  code             text NOT NULL,
  name             text NOT NULL,
  roles            party_role[] NOT NULL,
  country          char(2),
  currency         char(3) NOT NULL DEFAULT 'EUR',
  channel_id       uuid REFERENCES channels(id),
  payment_term_id  uuid REFERENCES payment_terms(id),
  vat_number       text,
  email            text,
  blocked          boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, code)
);

-- Binômes : commercial et ADV attitrés d'un client
CREATE TABLE party_assignments (
  brand_id  uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  party_id  uuid NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id),
  role      member_role NOT NULL,
  PRIMARY KEY (party_id, user_id, role)
);

-- ---------------------------------------------------------------- Produits
CREATE TYPE product_kind AS ENUM ('finished', 'component', 'bulk', 'service');
CREATE TABLE products (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  sku          text NOT NULL,
  name         text NOT NULL,
  kind         product_kind NOT NULL,
  ean          text,
  range_name   text,                 -- gamme (ex. Ayurvédique)
  volume       numeric(10,2),        -- contenance
  volume_unit  text,                 -- ml, g
  unit         text NOT NULL DEFAULT 'u',
  list_price   numeric(12,2),        -- prix public HT
  unit_cost    numeric(12,4),
  lot_tracked  boolean NOT NULL DEFAULT true,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, sku)
);

-- Nomenclature de conditionnement : composants d'un produit (fini ou semi-fini)
CREATE TABLE boms (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES products(id),
  version     int  NOT NULL DEFAULT 1,
  active      boolean NOT NULL DEFAULT true,
  UNIQUE (product_id, version)
);
CREATE TABLE bom_lines (
  bom_id        uuid NOT NULL REFERENCES boms(id) ON DELETE CASCADE,
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  component_id  uuid NOT NULL REFERENCES products(id),
  qty           numeric(14,4) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (bom_id, component_id)
);

-- ---------------------------------------------------------------- Prix, remises, gratuités
CREATE TABLE price_rules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id          uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  channel_id        uuid REFERENCES channels(id),
  party_id          uuid REFERENCES parties(id),
  product_id        uuid REFERENCES products(id),
  discount_percent  numeric(5,2) NOT NULL CHECK (discount_percent BETWEEN 0 AND 100),
  valid_from        date,
  valid_to          date
);

-- Règle de gratuité déclarative (ex. 6 achetés + 1 offert)
CREATE TABLE free_goods_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  name        text NOT NULL,
  channel_id  uuid REFERENCES channels(id),
  product_id  uuid REFERENCES products(id),
  buy_qty     int NOT NULL CHECK (buy_qty > 0),
  free_qty    int NOT NULL CHECK (free_qty > 0),
  valid_from  date,
  valid_to    date
);

-- ---------------------------------------------------------------- Stock (journal de mouvements)
CREATE TYPE location_kind AS ENUM ('warehouse', 'subcontractor', 'consignment', 'defective', 'transit', 'store', 'web');
CREATE TABLE locations (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id  uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  code      text NOT NULL,
  name      text NOT NULL,
  kind      location_kind NOT NULL,
  party_id  uuid REFERENCES parties(id),   -- logisticien, façonnier ou client dépositaire
  UNIQUE (brand_id, code)
);

CREATE TABLE lots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  product_id   uuid NOT NULL REFERENCES products(id),
  code         text NOT NULL,
  produced_on  date,
  expires_on   date,                 -- DLUO
  UNIQUE (brand_id, product_id, code)
);

CREATE TYPE movement_kind AS ENUM (
  'receipt', 'shipment', 'transfer_out', 'transfer_in',
  'adjustment', 'production_in', 'consumption', 'return'
);
CREATE TABLE stock_movements (
  id           bigserial PRIMARY KEY,
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  product_id   uuid NOT NULL REFERENCES products(id),
  location_id  uuid NOT NULL REFERENCES locations(id),
  lot_id       uuid REFERENCES lots(id),
  qty          numeric(14,4) NOT NULL CHECK (qty <> 0),   -- signé : + entrée, − sortie
  kind         movement_kind NOT NULL,
  reason       text,                                      -- obligatoire pour un ajustement
  source_type  text,
  source_id    uuid,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  CHECK (kind <> 'adjustment' OR reason IS NOT NULL)
);
CREATE INDEX ON stock_movements (brand_id, product_id, location_id);

-- Stock = somme des mouvements (jamais écrit directement)
CREATE VIEW stock_levels WITH (security_invoker = true) AS
  SELECT brand_id, product_id, location_id, lot_id, SUM(qty) AS qty
  FROM stock_movements
  GROUP BY brand_id, product_id, location_id, lot_id;

-- ---------------------------------------------------------------- Ventes
CREATE TYPE order_status AS ENUM ('draft', 'confirmed', 'in_progress', 'closed', 'cancelled');
CREATE TYPE line_state AS ENUM (
  'requested', 'reserved', 'sent_to_warehouse', 'partially_shipped',
  'shipped', 'backordered', 'cancelled'
);

CREATE TABLE quotes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number       text NOT NULL,
  party_id     uuid NOT NULL REFERENCES parties(id),
  is_proforma  boolean NOT NULL DEFAULT false,
  valid_until  date,
  status       text NOT NULL DEFAULT 'draft',
  total_net    numeric(14,2) NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, number)
);

CREATE TABLE sales_orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id          uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number            text NOT NULL,
  party_id          uuid NOT NULL REFERENCES parties(id),
  channel_id        uuid REFERENCES channels(id),
  quote_id          uuid REFERENCES quotes(id),
  payment_term_id   uuid REFERENCES payment_terms(id),
  external_ref      text,              -- n° commande client ou n° web
  status            order_status NOT NULL DEFAULT 'draft',
  partial_allowed   boolean NOT NULL DEFAULT true,
  ordered_on        date NOT NULL DEFAULT current_date,
  requested_on      date,
  currency          char(3) NOT NULL DEFAULT 'EUR',
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, number)
);

CREATE TABLE sales_order_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id          uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  order_id          uuid NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  seq               int  NOT NULL,
  product_id        uuid NOT NULL REFERENCES products(id),
  qty               numeric(14,4) NOT NULL CHECK (qty > 0),
  qty_shipped       numeric(14,4) NOT NULL DEFAULT 0,
  unit_price        numeric(12,4) NOT NULL,
  discount_percent  numeric(5,2) NOT NULL DEFAULT 0,
  is_free           boolean NOT NULL DEFAULT false,      -- gratuité
  free_rule_id      uuid REFERENCES free_goods_rules(id),
  state             line_state NOT NULL DEFAULT 'requested',
  UNIQUE (order_id, seq)
);

-- Un envoi = un BL. Une ligne de commande peut être servie par plusieurs lots.
CREATE TABLE shipments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number       text NOT NULL,
  order_id     uuid NOT NULL REFERENCES sales_orders(id),
  location_id  uuid NOT NULL REFERENCES locations(id),
  status       text NOT NULL DEFAULT 'draft',   -- draft, sent_to_warehouse, confirmed
  shipped_on   date,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, number)
);
CREATE TABLE shipment_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id       uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  shipment_id    uuid NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  order_line_id  uuid NOT NULL REFERENCES sales_order_lines(id),
  lot_id         uuid REFERENCES lots(id),
  qty_requested  numeric(14,4) NOT NULL,
  qty_shipped    numeric(14,4)                   -- NULL tant que le dépôt n'a pas confirmé
);

CREATE TABLE invoices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number       text NOT NULL,
  party_id     uuid NOT NULL REFERENCES parties(id),
  order_id     uuid REFERENCES sales_orders(id),
  issued_on    date NOT NULL DEFAULT current_date,
  status       text NOT NULL DEFAULT 'draft',   -- draft, issued, paid, cancelled
  total_net    numeric(14,2) NOT NULL DEFAULT 0,
  total_tax    numeric(14,2) NOT NULL DEFAULT 0,
  currency     char(3) NOT NULL DEFAULT 'EUR',
  UNIQUE (brand_id, number)
);
CREATE TABLE invoice_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id          uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  invoice_id        uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  shipment_line_id  uuid REFERENCES shipment_lines(id),
  product_id        uuid REFERENCES products(id),
  description       text,
  qty               numeric(14,4) NOT NULL,
  unit_price        numeric(12,4) NOT NULL,
  discount_percent  numeric(5,2) NOT NULL DEFAULT 0,
  vat_rate          numeric(5,2) NOT NULL DEFAULT 20,
  amount_net        numeric(14,2) NOT NULL
);
-- Échéances d'une facture (issues de l'échéancier de paiement)
CREATE TABLE invoice_installments (
  invoice_id  uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  seq         int  NOT NULL,
  due_on      date NOT NULL,
  amount      numeric(14,2) NOT NULL,
  PRIMARY KEY (invoice_id, seq)
);

-- Un avoir est toujours rattaché à sa facture d'origine
CREATE TABLE credit_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number      text NOT NULL,
  invoice_id  uuid NOT NULL REFERENCES invoices(id),
  reason      text NOT NULL,
  issued_on   date NOT NULL DEFAULT current_date,
  total_net   numeric(14,2) NOT NULL,
  UNIQUE (brand_id, number)
);

CREATE TABLE payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  party_id     uuid NOT NULL REFERENCES parties(id),
  received_on  date NOT NULL,
  amount       numeric(14,2) NOT NULL,
  method       text,                -- virement, prélèvement, carte
  bank_ref     text
);
CREATE TABLE payment_allocations (
  payment_id  uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  invoice_id  uuid NOT NULL REFERENCES invoices(id),
  amount      numeric(14,2) NOT NULL,
  PRIMARY KEY (payment_id, invoice_id)
);

-- ---------------------------------------------------------------- Échanges externes et audit
-- Tout message logisticien, site web, compta ou ERP est stocké brut puis traité, avec un état lisible.
CREATE TYPE message_status AS ENUM ('received', 'processed', 'discrepancy', 'error', 'queued', 'sent');
CREATE TABLE integration_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  partner       text NOT NULL,       -- ex. leroy, shopify, bc
  direction     text NOT NULL CHECK (direction IN ('in', 'out')),
  kind          text NOT NULL,       -- ex. shipment_report, order
  external_ref  text,
  payload       jsonb NOT NULL,
  status        message_status NOT NULL,
  detail        text,                -- écart ou erreur, en clair
  owner_id      uuid REFERENCES users(id),   -- qui traite l'alerte
  created_at    timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz
);
CREATE INDEX ON integration_messages (brand_id, status, created_at DESC);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  actor_id    uuid REFERENCES users(id),
  entity      text NOT NULL,
  entity_id   uuid,
  action      text NOT NULL,
  from_state  text,
  to_state    text,
  data        jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
