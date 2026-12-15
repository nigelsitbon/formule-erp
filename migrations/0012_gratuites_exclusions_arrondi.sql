-- Gratuités : articles exclus d'une offre (échantillons, accessoires classés en produit fini…),
-- et arrondi de la tranche entamée, geste commercial que chaque offre autorise ou non.
ALTER TABLE free_goods_rules
  ADD COLUMN exclude_product_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN allow_round_up      boolean NOT NULL DEFAULT true;

-- Offres dont la tranche entamée est arrondie au-dessus sur un devis.
ALTER TABLE sales_orders ADD COLUMN free_rules_round_up uuid[] NOT NULL DEFAULT '{}';
