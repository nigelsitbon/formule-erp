-- Anciens « composants » : ceux gérés au poids ou au volume sont des matières premières, les autres du conditionnement.
UPDATE products SET kind = 'raw_material' WHERE kind = 'component' AND (unit IN ('kg', 'g', 'l', 'ml') OR name ~* '\((kg|g|l|ml)\)');
UPDATE products SET kind = 'packaging' WHERE kind = 'component';

-- Réglages propres à chaque marque : codification des articles, règles de coût, règles de prix.
-- Un seul document par marque ; le serveur complète avec les valeurs par défaut.
CREATE TABLE brand_settings (
  brand_id    uuid PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
  data        jsonb NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id)
);
SELECT apply_brand_isolation('brand_settings');

-- Recherche d'articles par début de code (des milliers d'articles)
CREATE INDEX products_sku_search ON products (brand_id, lower(sku) text_pattern_ops);
