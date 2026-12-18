-- Logisticiens : un connecteur par dépôt, un format commun, le rapprochement de stock quotidien.
--
-- A. Connecteur par dépôt : quel traducteur (format du logisticien), quel transport (dossier, SFTP, dépôt manuel),
--    les réglages non secrets (dossiers, fréquence). Le mot de passe n'est JAMAIS en base : secret_ref nomme
--    la variable d'environnement (coffre Scalingo) qui le contient.
-- B. Correspondance des codes : le code article chez le logisticien, par dépôt. Sans correspondance, on envoie notre code.
-- C. Fichiers échangés : chaque fichier est gardé brut dans integration_messages (une fois par nom de fichier et par dépôt ;
--    le même nom avec un autre contenu est refusé, c'est la faille SABEXP de novembre 2026). Chaque élément du fichier
--    (un BL, un état de stock) est traité dans sa propre transaction et noté dans integration_message_items :
--    clé = fichier + élément. Un élément déjà traité ne l'est jamais deux fois ; un élément en erreur se rejoue.
-- D. Colis : plusieurs n° de suivi par BL, plusieurs transporteurs.
-- E. Rapprochement de stock : l'état de stock envoyé par le dépôt, comparé ligne à ligne (article, lot) au stock de l'ERP.
--    Chaque écart se règle : aligner l'ERP sur le dépôt (mouvement d'inventaire tracé) ou garder l'ERP (motif).

-- ---------------------------------------------------------------- A. Connecteur
CREATE TABLE warehouse_connectors (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  location_id   uuid NOT NULL REFERENCES locations(id),
  adapter       text NOT NULL,                  -- traducteur : bc-ftp (fichiers EX / SABPRP / SABEXP), demain leroy, autre…
  transport     text NOT NULL CHECK (transport IN ('manual', 'folder', 'sftp')),
  settings      jsonb NOT NULL DEFAULT '{}',    -- dossiers aller/retour/archive, hôte, port, utilisateur : rien de secret
  secret_ref    text CHECK (secret_ref IS NULL OR secret_ref ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  every_minutes int NOT NULL DEFAULT 60 CHECK (every_minutes BETWEEN 10 AND 1440),
  active        boolean NOT NULL DEFAULT true,
  last_run_at   timestamptz,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, location_id)
);
SELECT apply_brand_isolation('warehouse_connectors');

-- Le planificateur parcourt les connecteurs de toutes les marques pour savoir lesquels lancer. Il ne lit que cette table,
-- dans une transaction à part où il pose app.scheduler = on, puis travaille marque par marque dans le contexte de chacune.
-- (Une fonction SECURITY DEFINER ne suffirait pas : FORCE ROW LEVEL SECURITY s'applique aussi au propriétaire.)
CREATE POLICY scheduler_read ON warehouse_connectors FOR SELECT USING (current_setting('app.scheduler', true) = 'on');

-- ---------------------------------------------------------------- B. Codes articles chez le logisticien
CREATE TABLE warehouse_item_codes (
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  location_id   uuid NOT NULL REFERENCES locations(id),
  product_id    uuid NOT NULL REFERENCES products(id),
  external_code text NOT NULL CHECK (length(external_code) BETWEEN 1 AND 60),
  PRIMARY KEY (brand_id, location_id, product_id),
  UNIQUE (brand_id, location_id, external_code)
);
SELECT apply_brand_isolation('warehouse_item_codes');

-- ---------------------------------------------------------------- C. Fichiers et éléments traités
ALTER TABLE integration_messages
  ADD COLUMN location_id  uuid REFERENCES locations(id),
  ADD COLUMN file_name    text,
  ADD COLUMN content_hash text;
-- Un nom de fichier ne sert qu'une fois par dépôt et par sens.
CREATE UNIQUE INDEX integration_messages_file ON integration_messages (brand_id, location_id, direction, file_name) WHERE file_name IS NOT NULL;
-- Un BL n'est envoyé qu'une fois au dépôt.
CREATE UNIQUE INDEX integration_messages_out_ref ON integration_messages (brand_id, location_id, kind, external_ref) WHERE direction = 'out';

CREATE TABLE integration_message_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  message_id  uuid NOT NULL REFERENCES integration_messages(id) ON DELETE CASCADE,
  item_key    text NOT NULL,                 -- n° de BL, « stock »…
  line_nos    int[] NOT NULL DEFAULT '{}',   -- lignes du fichier concernées
  status      message_status NOT NULL,       -- processed, discrepancy (traité avec écart), error (à rejouer)
  detail      text,
  attempts    int NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, item_key)
);
SELECT apply_brand_isolation('integration_message_items');
CREATE INDEX integration_message_items_open ON integration_message_items (brand_id) WHERE status = 'error';

-- ---------------------------------------------------------------- D. Colis
CREATE TABLE shipment_parcels (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  shipment_id  uuid NOT NULL REFERENCES shipments(id),
  carrier      text NOT NULL,
  tracking     text NOT NULL,
  message_id   uuid REFERENCES integration_messages(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, shipment_id, carrier, tracking)
);
SELECT apply_brand_isolation('shipment_parcels');

-- ---------------------------------------------------------------- E. Rapprochement de stock
CREATE TABLE stock_counts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id    uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  number      text NOT NULL,
  location_id uuid NOT NULL REFERENCES locations(id),
  as_of       timestamptz NOT NULL,            -- date et heure de l'état envoyé par le dépôt
  message_id  uuid REFERENCES integration_messages(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand_id, number)
);
SELECT apply_brand_isolation('stock_counts');

-- Une ligne par (article, lot) présent d'un côté ou de l'autre.
--   qty_depot    ce que dit le dépôt
--   qty_erp      stock de l'ERP au moment de l'import : le dépôt et ses emplacements rattachés (écarts à vérifier, défectueux),
--                qui sont physiquement chez le logisticien
--   qty_pending  sur un BL envoyé au dépôt pas encore confirmé : le dépôt l'a peut-être déjà sorti, l'écart peut venir de là
--   resolution   aligned (l'ERP a été corrigé), kept (l'ERP a raison, motif), NULL = à traiter
CREATE TABLE stock_count_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  count_id      uuid NOT NULL REFERENCES stock_counts(id),
  product_id    uuid REFERENCES products(id),  -- NULL : code inconnu de l'ERP
  external_code text,
  lot_id        uuid REFERENCES lots(id),
  lot_code      text,
  qty_depot     numeric(14,4) NOT NULL,
  qty_erp       numeric(14,4) NOT NULL,
  qty_pending   numeric(14,4) NOT NULL DEFAULT 0,
  resolution    text CHECK (resolution IN ('aligned', 'kept')),
  note          text,
  resolved_at   timestamptz,
  resolved_by   uuid REFERENCES users(id),
  CHECK ((resolution IS NULL) = (resolved_at IS NULL)),
  CHECK (resolution IS DISTINCT FROM 'aligned' OR product_id IS NOT NULL)
);
SELECT apply_brand_isolation('stock_count_lines');
CREATE INDEX stock_count_lines_open ON stock_count_lines (brand_id, count_id) WHERE resolution IS NULL AND qty_depot <> qty_erp;
