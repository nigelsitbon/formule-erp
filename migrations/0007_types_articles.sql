-- Types d'article plus fins : la matière première et l'article de conditionnement ne se gèrent pas pareil,
-- et le coffret contient des produits finis (nomenclature à plusieurs niveaux).
-- (Les nouvelles valeurs ne sont utilisables qu'après validation : leur emploi est dans la migration suivante.)
ALTER TYPE product_kind ADD VALUE IF NOT EXISTS 'raw_material';
ALTER TYPE product_kind ADD VALUE IF NOT EXISTS 'packaging';
ALTER TYPE product_kind ADD VALUE IF NOT EXISTS 'kit';
