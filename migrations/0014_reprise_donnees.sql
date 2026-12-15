-- Reprise des données d'un ancien système (Business Central d'abord) : ce qu'il faut pour arriver propre.
-- Catégories d'articles, archivage réactivable, EAN imprimé sur les composants, anomalies à traiter,
-- trace de chaque reprise, et quantités de nomenclature assez fines pour les essences (quelques grammes au kilo).

-- Objets marketing (PLV, flyers, accessoires offerts) et emplacements virtuels (en attente, à refacturer…)
ALTER TYPE product_kind ADD VALUE IF NOT EXISTS 'marketing';
ALTER TYPE location_kind ADD VALUE IF NOT EXISTS 'virtual';

-- ---------------------------------------------------------------- Catégories d'articles
-- Arbre à deux niveaux : famille (PF, MP, OM…) puis catégorie (ex. MP ETIQ = étiquettes).
CREATE TABLE product_categories (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  code         text NOT NULL,
  name         text NOT NULL,
  family       text,                 -- regroupement d'affichage (Produits finis, Matières et emballages…)
  archived_at  timestamptz,
  UNIQUE (brand_id, code)
);
SELECT apply_brand_isolation('product_categories');

ALTER TABLE products
  ADD COLUMN category_id     uuid REFERENCES product_categories(id),
  ADD COLUMN printed_ean     text,         -- EAN imprimé sur un composant (étiquette, étui) : c'est celui du produit fini
  ADD COLUMN flags           text[] NOT NULL DEFAULT '{}',  -- sample, hotel, cabin, dangerous, face, body, sellable
  ADD COLUMN archived_at     timestamptz,  -- archivé = masqué partout, réactivable
  ADD COLUMN archive_reason  text;
CREATE INDEX products_category ON products (category_id);

ALTER TABLE parties
  ADD COLUMN archived_at     timestamptz,
  ADD COLUMN archive_reason  text;
ALTER TABLE locations
  ADD COLUMN archived_at     timestamptz,
  ADD COLUMN archive_reason  text;

-- ---------------------------------------------------------------- Nomenclatures : origine et précision
-- Une essence se consomme en kilos par unité produite (0,00012 kg) : 4 décimales ne suffisent pas.
DROP VIEW bom_costs;
ALTER TABLE bom_lines ALTER COLUMN qty TYPE numeric(18,8);
CREATE VIEW bom_costs WITH (security_invoker = true) AS
SELECT b.id AS bom_id, b.brand_id, b.product_id, b.subcontractor_id, b.processing_cost,
       COALESCE(SUM(l.qty * (1 + l.scrap_pct / 100) * COALESCE(ps.unit_price, 0)), 0) / b.output_qty AS components_cost,
       COALESCE(SUM(l.qty * (1 + l.scrap_pct / 100) * COALESCE(ps.unit_price, 0)), 0) / b.output_qty + b.processing_cost AS unit_cost,
       COUNT(l.component_id) FILTER (WHERE ps.unit_price IS NULL) AS missing_prices
FROM boms b
LEFT JOIN bom_lines l ON l.bom_id = b.id
LEFT JOIN product_suppliers ps ON ps.product_id = l.component_id AND ps.is_default
GROUP BY b.id;

ALTER TABLE boms
  ADD COLUMN source      text,   -- ex. « Déduite de l'OF OFL00003641 du 11/12/2026 (3 562 u) »
  ADD COLUMN confidence  text CHECK (confidence IN ('sure', 'probable', 'to_check'));

-- ---------------------------------------------------------------- Reprises et anomalies
-- Chaque passage (essai à blanc ou chargement) est tracé avec ses comptes et ses contrôles.
CREATE TABLE import_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  source       text NOT NULL,          -- ex. bc-explorer
  mode         text NOT NULL CHECK (mode IN ('dry_run', 'load')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  counts       jsonb NOT NULL DEFAULT '{}',
  controls     jsonb NOT NULL DEFAULT '[]',
  created_by   uuid REFERENCES users(id)
);
SELECT apply_brand_isolation('import_runs');

-- Ce que le nettoyage n'a pas pu trancher seul : à corriger dans la source ou à valider ici.
CREATE TABLE data_issues (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  run_id       uuid REFERENCES import_runs(id) ON DELETE CASCADE,
  entity       text NOT NULL,          -- article, nomenclature, client, fournisseur, emplacement, stock
  ref          text NOT NULL,          -- code dans la source
  code         text NOT NULL,          -- ex. ean_duplicate, unit_conflict
  severity     text NOT NULL CHECK (severity IN ('error', 'warning', 'info')),
  message      text NOT NULL,
  resolved_at  timestamptz,
  resolved_by  uuid REFERENCES users(id)
);
SELECT apply_brand_isolation('data_issues');
CREATE INDEX data_issues_open ON data_issues (brand_id, entity) WHERE resolved_at IS NULL;
