-- Phase 1 : catalogue d'une marque sans usine.
-- Sources du modèle : les fichiers Excel de LSDS Lab (nomenclatures, stock chez les façonniers,
-- modèle d'OF papier, coût de revient avec et sans 6+1, prix B2B / export / B2C).

-- Toute table créée à partir d'ici passe par cette fonction : même règle d'isolation que 0002.
CREATE FUNCTION apply_brand_isolation(t regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY brand_isolation ON %s USING (brand_id = app_brand()) WITH CHECK (brand_id = app_brand())', t);
END $$;

-- ---------------------------------------------------------------- Composants : d'où ils viennent
-- Une référence fournisseur par composant (le même pot peut venir de deux fournisseurs).
CREATE TABLE product_suppliers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id           uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  product_id         uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  vendor_id          uuid NOT NULL REFERENCES parties(id),
  vendor_ref         text,
  vendor_description text,
  unit_price         numeric(14,5) NOT NULL CHECK (unit_price >= 0),   -- prix unitaire HT (prix au mille / 1000)
  moq                numeric(14,2),
  packaging          text,                                           -- ex. croisillon sur palette
  is_default         boolean NOT NULL DEFAULT true,
  UNIQUE (product_id, vendor_id, vendor_ref)
);
SELECT apply_brand_isolation('product_suppliers');
CREATE UNIQUE INDEX product_suppliers_one_default ON product_suppliers (product_id) WHERE is_default;

-- ---------------------------------------------------------------- Nomenclatures
-- Une nomenclature appartient à un façonnier : le même savon noir a deux recettes de coût
-- (Sandralex et Nectarome). La façon (prix de main-d'œuvre du façonnier) s'ajoute aux composants.
ALTER TABLE boms
  ADD COLUMN name            text,
  ADD COLUMN subcontractor_id uuid REFERENCES parties(id),
  ADD COLUMN processing_cost numeric(12,4) NOT NULL DEFAULT 0 CHECK (processing_cost >= 0),
  ADD COLUMN output_qty      numeric(14,4) NOT NULL DEFAULT 1 CHECK (output_qty > 0),
  ADD COLUMN notes           text;
ALTER TABLE bom_lines
  ADD COLUMN unit       text NOT NULL DEFAULT 'u',     -- u, g, kg, ml
  ADD COLUMN scrap_pct  numeric(5,2) NOT NULL DEFAULT 0 CHECK (scrap_pct BETWEEN 0 AND 100);

-- Une seule nomenclature par défaut par produit et façonnier
CREATE UNIQUE INDEX boms_one_active ON boms (product_id, COALESCE(subcontractor_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE active;

-- Coût de revient d'une nomenclature : composants au prix fournisseur par défaut, pertes, puis façon.
-- Un composant sans prix connu est compté à 0 et signalé (missing_prices).
CREATE VIEW bom_costs WITH (security_invoker = true) AS
SELECT b.id AS bom_id, b.brand_id, b.product_id, b.subcontractor_id, b.processing_cost,
       COALESCE(SUM(l.qty * (1 + l.scrap_pct / 100) * COALESCE(ps.unit_price, 0)), 0) / b.output_qty AS components_cost,
       COALESCE(SUM(l.qty * (1 + l.scrap_pct / 100) * COALESCE(ps.unit_price, 0)), 0) / b.output_qty + b.processing_cost AS unit_cost,
       COUNT(l.component_id) FILTER (WHERE ps.unit_price IS NULL) AS missing_prices
FROM boms b
LEFT JOIN bom_lines l ON l.bom_id = b.id
LEFT JOIN product_suppliers ps ON ps.product_id = l.component_id AND ps.is_default
GROUP BY b.id;

-- ---------------------------------------------------------------- Tarifs par canal
-- Prix HT d'un produit sur un canal (B2B France, export, web TTC converti HT…).
CREATE TABLE channel_prices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  channel_id  uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  product_id  uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  valid_from  date NOT NULL DEFAULT CURRENT_DATE,
  UNIQUE (channel_id, product_id, valid_from)
);
SELECT apply_brand_isolation('channel_prices');

-- ---------------------------------------------------------------- Ordres de fabrication chez le façonnier
CREATE TYPE production_status AS ENUM ('draft', 'sent', 'done', 'cancelled');
CREATE TABLE production_orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id          uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number            text NOT NULL,
  product_id        uuid NOT NULL REFERENCES products(id),
  bom_id            uuid NOT NULL REFERENCES boms(id),
  subcontractor_id  uuid NOT NULL REFERENCES parties(id),
  location_id       uuid NOT NULL REFERENCES locations(id),   -- stock chez le façonnier
  qty_planned       numeric(14,4) NOT NULL CHECK (qty_planned > 0),
  qty_produced      numeric(14,4) CHECK (qty_produced >= 0),
  lot_id            uuid REFERENCES lots(id),
  status            production_status NOT NULL DEFAULT 'draft',
  planned_start     date,
  finished_on       date,
  notes             text,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, number),
  CHECK (status <> 'done' OR (qty_produced IS NOT NULL AND lot_id IS NOT NULL AND finished_on IS NOT NULL))
);
SELECT apply_brand_isolation('production_orders');

-- Composants prévus (copiés de la nomenclature à la création) et réellement consommés, avec leur lot.
CREATE TABLE production_order_lines (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id             uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  production_order_id  uuid NOT NULL REFERENCES production_orders(id) ON DELETE CASCADE,
  component_id         uuid NOT NULL REFERENCES products(id),
  unit                 text NOT NULL DEFAULT 'u',
  qty_planned          numeric(14,4) NOT NULL CHECK (qty_planned >= 0),
  qty_consumed         numeric(14,4) CHECK (qty_consumed >= 0),
  lot_id               uuid REFERENCES lots(id)
);
SELECT apply_brand_isolation('production_order_lines');
