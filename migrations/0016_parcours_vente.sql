-- Parcours commande → expédition → facture, de bout en bout.
-- 1. Conditions de paiement avec acompte avant enlèvement (export : la commande ne part pas tant que l'acompte n'est pas reçu).
-- 2. Expédition en deux temps : bon de livraison « à préparer » envoyé au dépôt, puis confirmation des quantités
--    réellement parties. Une ligne absente de la confirmation n'est jamais ignorée : elle compte zéro et l'écart est visible.
-- 3. Adresses de facturation et de livraison des clients, pour imprimer BL et factures.
-- 4. Échéances de facture issues des conditions, acomptes reçus sur commande déduits automatiquement de la facture.

-- ---------------------------------------------------------------- Conditions de paiement
ALTER TABLE payment_term_installments ADD COLUMN before_shipment boolean NOT NULL DEFAULT false;

-- Conditions proposées à chaque marque (modifiables) : comptant, 30 jours, 45 jours fin de mois,
-- 30 % d'acompte avant enlèvement puis solde à 30 jours, 100 % avant enlèvement.
CREATE FUNCTION seed_default_payment_terms(p_brand uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE t uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM payment_terms WHERE brand_id = p_brand) THEN RETURN; END IF;
  INSERT INTO payment_terms (brand_id, code, label) VALUES (p_brand, 'COMPTANT', 'Comptant à réception de facture') RETURNING id INTO t;
  INSERT INTO payment_term_installments (term_id, brand_id, seq, percent, days, basis) VALUES (t, p_brand, 1, 100, 0, 'invoice');
  INSERT INTO payment_terms (brand_id, code, label) VALUES (p_brand, '30J', '30 jours date de facture') RETURNING id INTO t;
  INSERT INTO payment_term_installments (term_id, brand_id, seq, percent, days, basis) VALUES (t, p_brand, 1, 100, 30, 'invoice');
  INSERT INTO payment_terms (brand_id, code, label) VALUES (p_brand, '45FM', '45 jours fin de mois') RETURNING id INTO t;
  INSERT INTO payment_term_installments (term_id, brand_id, seq, percent, days, basis) VALUES (t, p_brand, 1, 100, 45, 'end_of_month');
  INSERT INTO payment_terms (brand_id, code, label) VALUES (p_brand, 'AC30', '30 % d''acompte avant enlèvement, solde à 30 jours') RETURNING id INTO t;
  INSERT INTO payment_term_installments (term_id, brand_id, seq, percent, days, basis, before_shipment) VALUES
    (t, p_brand, 1, 30, 0, 'order', true), (t, p_brand, 2, 70, 30, 'invoice', false);
  INSERT INTO payment_terms (brand_id, code, label) VALUES (p_brand, 'AE100', 'Paiement total avant enlèvement') RETURNING id INTO t;
  INSERT INTO payment_term_installments (term_id, brand_id, seq, percent, days, basis, before_shipment) VALUES (t, p_brand, 1, 100, 0, 'order', true);
END $$;

-- Les marques déjà ouvertes reçoivent les mêmes conditions (la migration ne s'exécute pour aucune marque : FORCE levé le temps de l'écriture).
ALTER TABLE payment_terms NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_term_installments NO FORCE ROW LEVEL SECURITY;
SELECT seed_default_payment_terms(id) FROM brands;
ALTER TABLE payment_terms FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_term_installments FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------- Clients : adresses
ALTER TABLE parties
  ADD COLUMN billing_address  text,
  ADD COLUMN shipping_address text;

-- Commande : adresse de livraison figée à la commande (le client peut déménager, la commande garde la sienne),
-- acompte libéré à la main par la direction ou la compta (motif obligatoire, journalisé).
ALTER TABLE sales_orders
  ADD COLUMN shipping_address  text,
  ADD COLUMN deposit_waived_at timestamptz,
  ADD COLUMN deposit_waived_by uuid REFERENCES users(id),
  ADD COLUMN deposit_waiver    text;

-- ---------------------------------------------------------------- Expédition en deux temps
-- shipments.status : to_prepare (envoyé au dépôt), shipped (le dépôt a confirmé), cancelled.
-- Les BL créés avant cette migration sont tous partis.
ALTER TABLE shipments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE shipment_lines NO FORCE ROW LEVEL SECURITY;
UPDATE shipments SET status = 'shipped' WHERE status NOT IN ('to_prepare', 'shipped', 'cancelled');
UPDATE shipment_lines SET qty_shipped = qty_requested WHERE qty_shipped IS NULL;
ALTER TABLE shipments FORCE ROW LEVEL SECURITY;
ALTER TABLE shipment_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE shipments
  ALTER COLUMN status SET DEFAULT 'to_prepare',
  ADD COLUMN carrier      text,
  ADD COLUMN tracking     text,
  ADD COLUMN notes        text,
  ADD COLUMN created_by   uuid REFERENCES users(id),
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN confirmed_by uuid REFERENCES users(id),
  ADD CONSTRAINT shipments_status_check CHECK (status IN ('to_prepare', 'shipped', 'cancelled'));

-- Motif d'un écart entre demandé et parti (casse, manquant au dépôt…).
ALTER TABLE shipment_lines ADD COLUMN gap_reason text;

-- Une réservation peut être attachée à une ligne de BL en préparation : elle n'est plus disponible pour un autre BL.
ALTER TABLE stock_reservations ADD COLUMN shipment_line_id uuid REFERENCES shipment_lines(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------- Acomptes et échéances
-- Un paiement peut être reçu sur une commande (acompte) avant toute facture ; il est affecté à la facture quand elle est émise.
ALTER TABLE payments ADD COLUMN order_id uuid REFERENCES sales_orders(id);
CREATE INDEX ON payments (order_id) WHERE order_id IS NOT NULL;

-- Reste non affecté d'un paiement.
CREATE VIEW payment_balances WITH (security_invoker = true) AS
  SELECT p.id AS payment_id, p.brand_id, p.order_id, p.amount,
         p.amount - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0) AS unallocated
  FROM payments p;
