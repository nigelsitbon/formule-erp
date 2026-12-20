-- Ce que montrent les vrais fichiers Le Roy (SABPRP321/322 et SABEX du 03 au 07/08/2026, transmis par Valentin le 19/12/2026).
--
-- A. Le dépôt choisit le lot. Une même ligne-rang revient sur deux ou trois lignes avec des lots différents
--    (ex. 1-001 : 24 du lot 26.0175 + 6 du lot 26.0402). lot_policy dit, par dépôt, qui choisit :
--      erp    le dépôt doit servir le lot de l'ordre, un autre lot est une erreur (comportement d'origine)
--      depot  le dépôt sert le lot qu'il veut : le stock sort des lots réellement partis
-- B. Les lots réellement partis sur une ligne de BL, pour la traçabilité (rappel de lot). Si le lot annoncé par le dépôt
--    est inconnu de l'ERP ou sans stock, la sortie se fait sur le lot réservé et la ligne le dit (note) : on n'arrête pas
--    l'expédition, le rapprochement de stock corrigera.
-- C. Le suivi Le Roy (SABEX) donne un envoi par BL, avec poids et montant de contre-remboursement. En messagerie, il n'y a
--    pas de n° de suivi (le « Code GTF » répète le n° de BL).

ALTER TABLE warehouse_connectors ADD COLUMN lot_policy text NOT NULL DEFAULT 'erp' CHECK (lot_policy IN ('erp', 'depot'));

CREATE TABLE shipment_line_lots (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id          uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  shipment_line_id  uuid NOT NULL REFERENCES shipment_lines(id),
  lot_id            uuid REFERENCES lots(id),     -- lot dont le stock est sorti
  lot_code          text,                         -- lot annoncé par le dépôt
  qty               numeric(14,4) NOT NULL CHECK (qty > 0),
  note              text,                         -- ex. lot inconnu de l'ERP, sorti sur le lot réservé
  created_at        timestamptz NOT NULL DEFAULT now()
);
SELECT apply_brand_isolation('shipment_line_lots');
CREATE INDEX ON shipment_line_lots (brand_id, shipment_line_id);

ALTER TABLE shipment_parcels
  ALTER COLUMN tracking DROP NOT NULL,
  ADD COLUMN weight_kg  numeric(10,3),
  ADD COLUMN cod_amount numeric(14,2);
