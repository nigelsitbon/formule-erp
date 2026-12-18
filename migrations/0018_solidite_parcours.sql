-- Solidité du parcours commande → expédition → facture, et ses trois manques.
-- Revue d'architecture du 18/12/2026 (fiche technique 07, ADR 0002). En bref :
--  A. Ce qui fait foi ne se modifie plus : journal de stock, factures, avoirs, paiements. La base refuse, pas seulement l'écran.
--  B. Une facture est cohérente au moment où la transaction se termine (total = somme des lignes, échéances = TTC),
--     et sa date ne recule jamais par rapport à la précédente (numérotation chronologique sans trou).
--  C. Clés d'idempotence : une requête rejouée (réseau, double envoi, fichier logisticien relu) ne crée rien deux fois.
--  D. Écart au dépôt : le stock non parti est mis de côté (« écarts à vérifier »), puis retrouvé, déclaré manquant ou abîmé.
--  E. Conditions de paiement modifiables à l'écran, avec des règles vérifiées par la base.
--  F. Facture d'acompte séparée, déduite ensuite de la facture finale.

-- ---------------------------------------------------------------- A. Journaux et pièces inaltérables
-- Le stock est la somme des mouvements : un mouvement faux se corrige par un mouvement inverse, jamais en réécrivant l'histoire.
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- Une pièce comptable émise ne se modifie pas et ne s'efface pas : on la corrige par un avoir.
CREATE FUNCTION refuse_legal_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Pièce comptable : % interdit sur % (corriger par un avoir ou une écriture inverse)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END $$;

-- Facture : seul l'état peut évoluer (ex. annulée par avoir total). Tout le reste est figé à l'émission.
CREATE FUNCTION invoices_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pièce comptable : la facture % ne s''efface pas (émettre un avoir)', OLD.number USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'Pièce comptable : la facture % est émise, elle ne se modifie plus (émettre un avoir)', OLD.number USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_frozen BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_frozen();

CREATE TRIGGER invoice_lines_frozen BEFORE UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION refuse_legal_change();
CREATE TRIGGER invoice_installments_frozen BEFORE UPDATE OR DELETE ON invoice_installments FOR EACH ROW EXECUTE FUNCTION refuse_legal_change();
CREATE TRIGGER credit_notes_frozen BEFORE UPDATE OR DELETE ON credit_notes FOR EACH ROW EXECUTE FUNCTION refuse_legal_change();
CREATE TRIGGER credit_note_lines_frozen BEFORE UPDATE OR DELETE ON credit_note_lines FOR EACH ROW EXECUTE FUNCTION refuse_legal_change();
CREATE TRIGGER payments_frozen BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION refuse_legal_change();
CREATE TRIGGER payment_allocations_frozen BEFORE UPDATE OR DELETE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION refuse_legal_change();

-- ---------------------------------------------------------------- B. Facture cohérente et chronologique
-- La date d'une facture ne précède jamais celle de la facture précédente de la marque : numéros et dates avancent ensemble.
-- next_number() verrouille le compteur de la marque jusqu'à la fin de la transaction, donc deux factures ne se croisent pas.
CREATE FUNCTION invoices_chronological() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last date;
BEGIN
  SELECT MAX(issued_on) INTO last FROM invoices WHERE brand_id = NEW.brand_id;
  IF last IS NOT NULL AND NEW.issued_on < last THEN
    RAISE EXCEPTION 'Facture % datée du % : la précédente est du %, une facture ne peut pas être antidatée', NEW.number, NEW.issued_on, last
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_chronological BEFORE INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_chronological();

-- Vérifié au COMMIT (les lignes sont écrites après l'en-tête) : au moins une ligne, total HT = somme des lignes,
-- TTC = HT + TVA, et si des échéances existent, leur somme = TTC.
CREATE FUNCTION invoices_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int; s numeric; inst numeric; ninst int;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(amount_net), 0) INTO n, s FROM invoice_lines WHERE invoice_id = NEW.id;
  SELECT COUNT(*), COALESCE(SUM(amount), 0) INTO ninst, inst FROM invoice_installments WHERE invoice_id = NEW.id;
  IF n = 0 THEN RAISE EXCEPTION 'Facture % sans ligne', NEW.number USING ERRCODE = 'P0001'; END IF;
  IF s <> NEW.total_net THEN
    RAISE EXCEPTION 'Facture % : total HT % différent de la somme des lignes %', NEW.number, NEW.total_net, s USING ERRCODE = 'P0001';
  END IF;
  IF NEW.total_gross <> NEW.total_net + NEW.total_tax THEN
    RAISE EXCEPTION 'Facture % : TTC % différent de HT + TVA', NEW.number, NEW.total_gross USING ERRCODE = 'P0001';
  END IF;
  IF ninst > 0 AND inst <> NEW.total_gross THEN
    RAISE EXCEPTION 'Facture % : échéances % différentes du TTC %', NEW.number, inst, NEW.total_gross USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER invoices_consistent AFTER INSERT ON invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoices_consistent();

CREATE FUNCTION credit_notes_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int; s numeric;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(amount_net), 0) INTO n, s FROM credit_note_lines WHERE credit_note_id = NEW.id;
  IF n = 0 THEN RAISE EXCEPTION 'Avoir % sans ligne', NEW.number USING ERRCODE = 'P0001'; END IF;
  IF s <> NEW.total_net OR NEW.total_gross <> NEW.total_net + NEW.total_tax THEN
    RAISE EXCEPTION 'Avoir % : totaux incohérents avec ses lignes', NEW.number USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER credit_notes_consistent AFTER INSERT ON credit_notes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION credit_notes_consistent();

-- ---------------------------------------------------------------- C. Idempotence
-- Une requête qui porte l'en-tête Idempotency-Key n'est exécutée qu'une fois par marque. La clé est écrite dans la même
-- transaction que l'opération : si l'opération échoue, la clé disparaît avec elle et on peut réessayer.
CREATE TABLE idempotency_keys (
  brand_id     uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (length(key) BETWEEN 8 AND 200),
  user_id      uuid REFERENCES users(id),
  request_hash text NOT NULL,
  status       int,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, key)
);
SELECT apply_brand_isolation('idempotency_keys');

-- ---------------------------------------------------------------- D. Écarts au dépôt
-- Emplacement « écarts à vérifier » rattaché à un entrepôt : le stock y est mis de côté, il n'est plus réservable.
ALTER TYPE location_kind ADD VALUE IF NOT EXISTS 'quarantine';
ALTER TABLE locations ADD COLUMN parent_id uuid REFERENCES locations(id);

-- Sur une ligne de BL partie en partie :
--   gap_action      ce qu'on a fait du non-parti à la confirmation
--                   kept       resté en rayon (pas préparé, camion plein) : rien ne bouge, il redevient du reliquat
--                   quarantine raison inconnue (ligne absente du retour dépôt…) : mis de côté en « écarts à vérifier »
--                   missing    introuvable : sortie de stock (écart d'inventaire, motif obligatoire)
--                   damaged    abîmé : transféré à l'emplacement « défectueux » de l'entrepôt (destruction plus tard, avec PV)
--   gap_resolution  issue d'un écart mis de côté, en quantités : {"found": 3, "missing": 2, "damaged": 0}
--                   (found = retrouvé et remis en rayon). Les mouvements de stock correspondants portent source_type = 'shipment_gap'.
ALTER TABLE shipment_lines
  ADD COLUMN gap_action      text CHECK (gap_action IN ('kept', 'quarantine', 'missing', 'damaged')),
  ADD COLUMN gap_resolution  jsonb,
  ADD COLUMN gap_resolved_at timestamptz,
  ADD COLUMN gap_resolved_by uuid REFERENCES users(id),
  ADD COLUMN gap_note        text,
  ADD CONSTRAINT shipment_lines_gap_resolution CHECK (gap_resolution IS NULL OR gap_action = 'quarantine');
CREATE INDEX shipment_lines_open_gaps ON shipment_lines (brand_id) WHERE gap_action = 'quarantine' AND gap_resolved_at IS NULL;

-- ---------------------------------------------------------------- E. Conditions de paiement
ALTER TABLE payment_terms
  ADD COLUMN active     boolean NOT NULL DEFAULT true,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
-- Un paiement « avant enlèvement » se compte depuis la commande.
ALTER TABLE payment_term_installments
  ADD CONSTRAINT payment_term_installments_before_shipment CHECK (NOT before_shipment OR basis = 'order'),
  ADD CONSTRAINT payment_term_installments_days CHECK (days BETWEEN 0 AND 365);

-- Les échéances d'une condition font 100 %, vérifié au COMMIT (on remplace toutes les échéances d'un coup).
CREATE FUNCTION payment_terms_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t uuid := COALESCE(NEW.term_id, OLD.term_id); s numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM payment_terms WHERE id = t) THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM(percent), 0) INTO s FROM payment_term_installments WHERE term_id = t;
  IF s <> 100 THEN
    RAISE EXCEPTION 'Conditions de paiement : les échéances font % %%, il faut 100 %%', s USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_terms_total AFTER INSERT OR UPDATE OR DELETE ON payment_term_installments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payment_terms_total();

-- ---------------------------------------------------------------- F. Facture d'acompte
-- kind = deposit : facture d'acompte (une ligne par taux de TVA, sans article). La facture finale porte, en lignes négatives,
-- la déduction de chaque acompte facturé (deposit_line_id pointe la ligne d'acompte déduite).
ALTER TABLE invoices ADD COLUMN kind text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'deposit'));
ALTER TABLE invoice_lines ADD COLUMN deposit_line_id uuid REFERENCES invoice_lines(id);
CREATE INDEX ON invoice_lines (deposit_line_id) WHERE deposit_line_id IS NOT NULL;
