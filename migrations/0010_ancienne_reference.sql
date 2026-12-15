-- Le code d'un article est figé une fois créé. Quand une marque arrive avec ses anciens codes (BC, Excel, ancien ERP)
-- et adopte la codification Formule, l'ancien code est gardé ici : il reste cherchable et reconnu dans les imports.
ALTER TABLE products ADD COLUMN legacy_ref text;
CREATE UNIQUE INDEX products_legacy_ref ON products (brand_id, lower(legacy_ref)) WHERE legacy_ref IS NOT NULL;
