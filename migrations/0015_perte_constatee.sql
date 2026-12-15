-- Écart d'inventaire et perte constatée sont deux choses différentes (réponse de Jeanne et Tao, 15/12/2026) :
--  - un ajustement d'inventaire recale la quantité (en plus ou en moins) : aucune écriture comptable, seule la valorisation du stock change ;
--  - une perte (casse, vol, péremption, destruction) est réglementée : elle doit être constatée (procès-verbal d'huissier),
--    donc elle porte la référence et la date de ce constat.
ALTER TYPE movement_kind ADD VALUE IF NOT EXISTS 'loss';

ALTER TABLE stock_movements
  ADD COLUMN proof_ref  text,     -- n° du procès-verbal de constat
  ADD COLUMN proof_date date;

-- Comparaison en texte : la nouvelle valeur d'enum ne peut pas servir en littéral dans la même transaction.
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_loss_proof
  CHECK (kind::text <> 'loss' OR (qty < 0 AND reason IS NOT NULL AND proof_ref IS NOT NULL AND proof_date IS NOT NULL));
