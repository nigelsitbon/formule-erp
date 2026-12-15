-- Prix fournisseurs : d'où vient le prix (saisi, devis, facture), sa validité et ses paliers de quantité.
-- Le prix de base (unit_price) reste le prix de référence ; les paliers le précisent selon la quantité achetée.
CREATE TYPE price_source AS ENUM ('manual', 'quote', 'invoice');
ALTER TABLE product_suppliers
  ADD COLUMN source       price_source NOT NULL DEFAULT 'manual',
  ADD COLUMN source_ref   text,          -- numéro du devis ou de la facture fournisseur
  ADD COLUMN quoted_on    date,
  ADD COLUMN valid_until  date,
  ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_by   uuid REFERENCES users(id);

CREATE TABLE supplier_price_breaks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id            uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  product_supplier_id uuid NOT NULL REFERENCES product_suppliers(id) ON DELETE CASCADE,
  min_qty             numeric(14,2) NOT NULL CHECK (min_qty > 0),
  unit_price          numeric(14,5) NOT NULL CHECK (unit_price >= 0),
  UNIQUE (product_supplier_id, min_qty)
);
SELECT apply_brand_isolation('supplier_price_breaks');

-- Prix d'un composant pour une quantité achetée : le palier le plus haut atteint, sinon le prix de base.
CREATE FUNCTION supplier_price(ps_id uuid, qty numeric) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT b.unit_price FROM supplier_price_breaks b
      WHERE b.product_supplier_id = ps_id AND b.min_qty <= qty ORDER BY b.min_qty DESC LIMIT 1),
    (SELECT unit_price FROM product_suppliers WHERE id = ps_id));
$$;
