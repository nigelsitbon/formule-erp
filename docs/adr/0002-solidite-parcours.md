# ADR 0002 : la base garantit le stock et les pièces comptables

Date : 18/12/2026. Statut : proposé, à valider par Yaniv. Détail : fiche technique 07.

## Contexte

Le socle reposait sur de bons choix (RLS forcée, stock en mouvements, compteur de numéros verrouillé), mais leur respect dépendait du code : une facture ou un mouvement de stock pouvait être réécrit, un stock devenir négatif, un paiement être enregistré deux fois par un double envoi.

## Décisions

1. **Journaux en ajout seul** : `stock_movements`, factures, lignes, échéances, avoirs, paiements, affectations refusent `UPDATE`/`DELETE` (déclencheurs). Seul l'état d'une facture peut évoluer. On corrige par écriture inverse ou avoir.
2. **Pièces insérées complètes** puis contrôlées au COMMIT (total = lignes, TTC = HT + TVA, échéances = TTC) ; date de facture jamais antérieure à la précédente.
3. **Toute sortie de stock passe par `src/stock.ts`** : verrou par article, pas de physique négatif, réservations libres ramenées au physique.
4. **Idempotence par clé** (`Idempotency-Key`) écrite dans la transaction de l'opération.
5. **Transaction rejouée** sur interblocage (3 essais), sinon 503.
6. **Écart au dépôt** : le non-parti va par défaut en « écarts à vérifier » (emplacement fils de l'entrepôt), jamais laissé comme stock vendable sans décision.
7. **Facture d'acompte** dans la même série que les factures, déduite par taux sur la facture finale.

## Conséquences

- Plus de correction « à la main » en SQL : toute erreur se corrige par une écriture tracée.
- Les migrations qui voudraient retoucher des pièces ou des mouvements existants devront désactiver le déclencheur explicitement, dans la migration, avec justification.
- Ouvert : clés étrangères composites `(brand_id, id)` ; archivage probant des factures ; purge des clés d'idempotence.
