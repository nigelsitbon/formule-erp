-- Gratuités (« 6+1 » et variantes) : chaque marque écrit ses propres règles, rien n'est codé en dur.
-- Une règle = un seuil (X achetés), une récompense (Y offerts), un périmètre (articles, gammes, types,
-- canaux, pays, clients ; vide = tout), des dates, et des règles de cumul. Elle s'applique toute seule
-- sur les devis ; le commercial peut la retirer d'un devis (tracé dans le journal).
ALTER TABLE free_goods_rules
  ADD COLUMN active             boolean NOT NULL DEFAULT true,
  ADD COLUMN description        text,
  ADD COLUMN counting           text NOT NULL DEFAULT 'per_article' CHECK (counting IN ('per_article', 'combined')),
  ADD COLUMN reward             text NOT NULL DEFAULT 'same' CHECK (reward IN ('same', 'cheapest', 'product')),
  ADD COLUMN reward_product_id  uuid REFERENCES products(id),
  ADD COLUMN repeat             boolean NOT NULL DEFAULT true,
  ADD COLUMN max_free           int CHECK (max_free > 0),
  ADD COLUMN min_order_amount   numeric(12,2) CHECK (min_order_amount >= 0),
  ADD COLUMN channel_ids        uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN party_ids          uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN countries          text[] NOT NULL DEFAULT '{}',
  ADD COLUMN product_ids        uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN ranges             text[] NOT NULL DEFAULT '{}',
  ADD COLUMN kinds              text[] NOT NULL DEFAULT '{}',
  ADD COLUMN stack_with_rules   boolean NOT NULL DEFAULT false,
  ADD COLUMN stack_with_discount boolean NOT NULL DEFAULT true,
  ADD COLUMN priority           int NOT NULL DEFAULT 100,
  ADD COLUMN created_at         timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at         timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_by         uuid REFERENCES users(id);

-- Les anciennes colonnes à valeur unique sont reprises dans les listes.
ALTER TABLE free_goods_rules NO FORCE ROW LEVEL SECURITY;
UPDATE free_goods_rules SET channel_ids = ARRAY[channel_id] WHERE channel_id IS NOT NULL;
UPDATE free_goods_rules SET product_ids = ARRAY[product_id] WHERE product_id IS NOT NULL;
ALTER TABLE free_goods_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE free_goods_rules DROP COLUMN channel_id, DROP COLUMN product_id;
ALTER TABLE free_goods_rules ADD CONSTRAINT reward_product_set CHECK (reward <> 'product' OR reward_product_id IS NOT NULL);

-- Offres retirées à la main d'un devis.
ALTER TABLE sales_orders ADD COLUMN free_rules_off uuid[] NOT NULL DEFAULT '{}';
