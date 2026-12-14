-- Circuit de vente B2B : devis → commande (réservation par lot) → envoi partiel → facture → avoir → encaissement.
-- Les tables de base existent depuis 0001 ; on ajoute ce qu'il faut pour les faire tourner.

-- Commande : entrepôt d'expédition, commercial du compte (pour savoir à qui revient la vente), note.
ALTER TABLE sales_orders
  ADD COLUMN location_id    uuid REFERENCES locations(id),
  ADD COLUMN salesperson_id uuid REFERENCES users(id),
  ADD COLUMN created_by     uuid REFERENCES users(id),
  ADD COLUMN confirmed_at   timestamptz,
  ADD COLUMN notes          text;

ALTER TABLE sales_order_lines
  ADD COLUMN vat_rate numeric(5,2) NOT NULL DEFAULT 20,
  ADD COLUMN qty_cancelled numeric(14,4) NOT NULL DEFAULT 0;

-- Réservation : une quantité d'un lot, dans un entrepôt, mise de côté pour une ligne de commande.
-- Disponible = stock − réservations actives. Une réservation est soldée à l'envoi ou à l'annulation.
CREATE TABLE stock_reservations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id       uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  order_line_id  uuid NOT NULL REFERENCES sales_order_lines(id) ON DELETE CASCADE,
  product_id     uuid NOT NULL REFERENCES products(id),
  location_id    uuid NOT NULL REFERENCES locations(id),
  lot_id         uuid REFERENCES lots(id),
  qty            numeric(14,4) NOT NULL CHECK (qty > 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);
SELECT apply_brand_isolation('stock_reservations');
CREATE INDEX ON stock_reservations (brand_id, product_id, location_id);

CREATE VIEW stock_available WITH (security_invoker = true) AS
  SELECT s.brand_id, s.product_id, s.location_id, s.lot_id, s.qty AS on_hand,
         COALESCE(r.qty, 0) AS reserved, s.qty - COALESCE(r.qty, 0) AS available
  FROM stock_levels s
  LEFT JOIN (SELECT product_id, location_id, lot_id, SUM(qty) AS qty FROM stock_reservations
             GROUP BY product_id, location_id, lot_id) r
    ON r.product_id = s.product_id AND r.location_id = s.location_id AND r.lot_id IS NOT DISTINCT FROM s.lot_id;

-- Facture : échéance et total TTC. Une ligne de facture vient d'une ligne d'envoi (jamais facturée deux fois).
ALTER TABLE invoices
  ADD COLUMN due_on      date,
  ADD COLUMN total_gross numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN created_by  uuid REFERENCES users(id);
CREATE UNIQUE INDEX invoice_lines_once ON invoice_lines (shipment_line_id) WHERE shipment_line_id IS NOT NULL;

-- Avoir : lignes, TVA, retour en stock éventuel.
ALTER TABLE credit_notes
  ADD COLUMN total_tax   numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN total_gross numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN created_by  uuid REFERENCES users(id);
CREATE TABLE credit_note_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id        uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  credit_note_id  uuid NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE,
  invoice_line_id uuid REFERENCES invoice_lines(id),
  product_id      uuid REFERENCES products(id),
  description     text,
  qty             numeric(14,4) NOT NULL CHECK (qty > 0),
  unit_price      numeric(12,4) NOT NULL,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0,
  vat_rate        numeric(5,2) NOT NULL,
  amount_net      numeric(14,2) NOT NULL
);
SELECT apply_brand_isolation('credit_note_lines');

ALTER TABLE payments ADD COLUMN created_by uuid REFERENCES users(id);
ALTER TABLE payment_allocations ADD COLUMN credit_note_id uuid REFERENCES credit_notes(id);

-- Reste à payer d'une facture = TTC − avoirs − encaissements affectés.
CREATE VIEW invoice_balances WITH (security_invoker = true) AS
  SELECT i.id AS invoice_id, i.brand_id, i.total_gross,
         COALESCE((SELECT SUM(total_gross) FROM credit_notes c WHERE c.invoice_id = i.id), 0) AS credited,
         COALESCE((SELECT SUM(amount) FROM payment_allocations a WHERE a.invoice_id = i.id), 0) AS paid,
         i.total_gross
           - COALESCE((SELECT SUM(total_gross) FROM credit_notes c WHERE c.invoice_id = i.id), 0)
           - COALESCE((SELECT SUM(amount) FROM payment_allocations a WHERE a.invoice_id = i.id), 0) AS balance
  FROM invoices i;
