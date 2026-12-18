-- Achats : commande fournisseur → envoi → réceptions partielles par lot → solde.
-- La marchandise peut être livrée à l'entrepôt ou directement chez un façonnier (emplacement de type subcontractor).
-- Chaque réception entre en stock et met à jour le coût moyen pondéré (CMP) de l'article.

CREATE TABLE purchase_orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number        text NOT NULL,
  vendor_id     uuid NOT NULL REFERENCES parties(id),
  location_id   uuid NOT NULL REFERENCES locations(id),       -- où livrer
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'partial', 'received', 'closed', 'cancelled')),
  ordered_on    date NOT NULL DEFAULT current_date,
  expected_on   date,
  vendor_ref    text,                                         -- n° de confirmation du fournisseur
  notes         text,
  currency      char(3) NOT NULL DEFAULT 'EUR',
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  closed_reason text,
  UNIQUE (brand_id, number)
);
SELECT apply_brand_isolation('purchase_orders');

CREATE TABLE purchase_order_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id            uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  order_id            uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  seq                 int NOT NULL,
  product_id          uuid NOT NULL REFERENCES products(id),
  product_supplier_id uuid REFERENCES product_suppliers(id),
  vendor_ref          text,
  qty                 numeric(14,4) NOT NULL CHECK (qty > 0),
  unit_price          numeric(14,5) NOT NULL CHECK (unit_price >= 0),
  qty_received        numeric(14,4) NOT NULL DEFAULT 0,
  qty_cancelled       numeric(14,4) NOT NULL DEFAULT 0,
  UNIQUE (order_id, seq)
);
SELECT apply_brand_isolation('purchase_order_lines');

CREATE TABLE purchase_receipts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id       uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number         text NOT NULL,
  order_id       uuid NOT NULL REFERENCES purchase_orders(id),
  location_id    uuid NOT NULL REFERENCES locations(id),
  received_on    date NOT NULL DEFAULT current_date,
  delivery_note  text,                                        -- n° du BL fournisseur
  notes          text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, number)
);
SELECT apply_brand_isolation('purchase_receipts');

-- Une ligne de réception : un lot. Le refusé (non conforme) n'entre pas en stock mais reste tracé.
CREATE TABLE purchase_receipt_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id       uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  receipt_id     uuid NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
  order_line_id  uuid NOT NULL REFERENCES purchase_order_lines(id),
  lot_id         uuid REFERENCES lots(id),
  qty            numeric(14,4) NOT NULL CHECK (qty >= 0),       -- accepté, entré en stock
  qty_refused    numeric(14,4) NOT NULL DEFAULT 0 CHECK (qty_refused >= 0),
  refused_reason text,
  unit_cost      numeric(14,5) NOT NULL,
  CHECK (qty > 0 OR qty_refused > 0),
  CHECK (qty_refused = 0 OR refused_reason IS NOT NULL)
);
SELECT apply_brand_isolation('purchase_receipt_lines');

-- Coût moyen pondéré : valeur courante sur l'article, historique de chaque recalcul.
ALTER TABLE products ADD COLUMN avg_cost numeric(14,5);
CREATE TABLE product_cost_history (
  id           bigserial PRIMARY KEY,
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  product_id   uuid NOT NULL REFERENCES products(id),
  at           timestamptz NOT NULL DEFAULT now(),
  stock_before numeric(14,4) NOT NULL,
  cost_before  numeric(14,5),
  qty_in       numeric(14,4) NOT NULL,
  unit_cost_in numeric(14,5) NOT NULL,
  cost_after   numeric(14,5) NOT NULL,
  source_type  text NOT NULL,
  source_id    uuid
);
SELECT apply_brand_isolation('product_cost_history');
CREATE INDEX ON product_cost_history (brand_id, product_id, at);
