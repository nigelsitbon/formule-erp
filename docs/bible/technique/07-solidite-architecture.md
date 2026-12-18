---
titre: Solidité de l'architecture, revue du 18/12/2026
mise_a_jour: 18/12/2026
---

# Solidité de l'architecture, revue du 18/12/2026

Revue critique des cinq piliers sur lesquels repose tout le reste : isolation des marques, stock en journal, numérotation légale des factures, transactions, idempotence. Pour chacun : ce qui existait, ce qui était fragile, ce qui a été corrigé (migration `0018_solidite_parcours.sql`), ce qui reste à faire. Les décisions sont résumées dans `docs/adr/0002-solidite-parcours.md`, à valider par Yaniv.

## Verdict en une phrase

Le socle était sain dans ses choix (RLS forcée, stock en mouvements, compteur verrouillé, une transaction par requête). Les fragilités venaient de ce que **la base faisait confiance au code** : rien n'empêchait de réécrire un mouvement de stock ou une facture, de sortir plus que le stock réel, ou de rejouer deux fois un paiement. C'est maintenant la base qui refuse.

## 1. Isolation entre marques (RLS)

| | |
| --- | --- |
| Constat | Les 44 tables ont la RLS activée **et forcée**, avec une règle `brand_id = app_brand()`. L'application se connecte sans droit de contournement. Sans marque posée, aucune ligne. |
| Fragilité | Rien n'empêchait d'ajouter une table sans appeler `apply_brand_isolation`. |
| Correction | Test `test/architecture.test.ts` : il échoue si une table n'a pas la RLS forcée ou si une table portant `brand_id` ne filtre pas sur `app_brand()`. Toute nouvelle table (achats compris) y passe. |
| Reste à faire | Les clés étrangères vérifient l'existence d'une ligne sans regarder la marque. Comme l'API ne reçoit jamais d'identifiant interne d'une autre marque (tout passe par des numéros relus sous RLS), le risque est théorique. Pour aller au bout : clés étrangères composites `(brand_id, id)` sur la chaîne commande → BL → facture → paiement. À décider avec Yaniv. |

## 2. Le stock est un journal

| | |
| --- | --- |
| Constat | Le stock est la somme de `stock_movements` (vue `stock_levels`), par article × emplacement × lot. |
| Fragilités | (a) Un `UPDATE` ou un `DELETE` sur un mouvement réécrivait l'histoire. (b) Un ajustement négatif pouvait rendre le stock négatif, ou passer sous les réservations : on promettait à un client un stock qui n'existait plus. (c) Seule la réservation prenait le verrou de l'article. |
| Corrections | (a) Déclencheur `stock_movements_append_only` : la base refuse toute modification ; on corrige par un mouvement inverse. (b) `src/stock.ts` : toute sortie passe par `removeStock` ou `transfer`, qui prennent le verrou de l'article, refusent de sortir plus que le physique du lot, puis ramènent les réservations libres au physique (la plus récente d'abord ; le manque redevient du reliquat). Une réservation déjà sur un BL en préparation n'est jamais réduite en silence : refus explicite. (c) Même verrou (`lockProduct`) pour la réservation, l'expédition, les ajustements et les écarts. |

## 3. Numérotation légale des factures

Exigence française : numéros uniques, continus, chronologiques, et une facture émise ne se modifie pas (on fait un avoir).

| | |
| --- | --- |
| Constat | `next_number()` incrémente le compteur de la marque dans la transaction : le compteur reste verrouillé jusqu'au COMMIT, et une transaction annulée rend son numéro. Pas de trou, pas de doublon. |
| Fragilités | (a) La facture était insérée vide puis mise à jour (totaux, échéance) : la base devait donc accepter qu'on modifie une facture, donc n'importe quand. (b) Rien n'empêchait une date antérieure à la facture précédente. (c) Rien ne garantissait total = somme des lignes. (d) Arrondi au centime faux sur certains montants (1,005 € donnait 1,00 €). |
| Corrections | (a) Factures et avoirs sont calculés **avant** d'écrire et insérés une seule fois, complets. Puis la base les fige : `invoices` (seul l'état peut changer), `invoice_lines`, `invoice_installments`, `credit_notes`, `credit_note_lines`, `payments`, `payment_allocations` refusent `UPDATE` et `DELETE`. (b) `invoices_chronological` refuse une facture datée avant la précédente. (c) Contrôles au COMMIT (`invoices_consistent`, `credit_notes_consistent`) : au moins une ligne, HT = somme des lignes, TTC = HT + TVA, échéances = TTC. (d) `round2` repasse par l'écriture décimale ; la TVA est calculée par taux, la même fonction (`vatByRate`) sert à la commande, à la facture et à l'avoir. |
| Vérifié par | Dix factures émises en même temps reçoivent dix numéros qui se suivent ; une transaction annulée après numérotation ne consomme pas de numéro. |
| Reste à faire | Archivage à valeur probante (PDF scellé, empreinte chaînée) si LSDS veut se passer d'un logiciel de facturation certifié : à voir avec l'expert-comptable. |

## 4. Transactions et concurrence

| | |
| --- | --- |
| Constat | Chaque requête est une transaction (`withContext`). Les documents sont verrouillés (`FOR UPDATE`) avant d'être modifiés. |
| Fragilités | Un interblocage (deux opérations qui se croisent) remontait en erreur 500. Un module lançait plusieurs requêtes en parallèle sur la même connexion (refusé à partir de pg 9). |
| Corrections | `withContext` rejoue la transaction entière jusqu'à 3 fois sur interblocage ou conflit de sérialisation (rien n'a été écrit, donc sans risque ; règle : la fonction ne doit rien faire hors de la base). Sinon réponse 503 lisible. Requêtes enchaînées dans `costing.ts`. Les refus des garde-fous de la base deviennent des 409 avec leur message, jamais des 500. |

## 5. Idempotence

| | |
| --- | --- |
| Fragilité | Un double envoi (réseau qui coupe, fichier du logisticien relu) enregistrait deux acomptes, deux paiements, deux ajustements. |
| Correction | En-tête `Idempotency-Key` (`src/idempotency.ts`, table `idempotency_keys`) sur acompte, paiement, facture, facture d'acompte, avoir, préparation et confirmation de BL, expédition directe, règlement d'écart, ajustement de stock. La clé est écrite **dans la même transaction** que l'opération : rejouée, elle renvoie la même réponse sans rien refaire ; deux envois simultanés, le second attend puis rejoue ; opération en échec, la clé disparaît avec elle ; même clé pour une autre demande, refus 422. Les écrans envoient une clé par action et réessaient une fois, avec la même clé, si le réseau coupe. |
| Reste à faire | Le futur import des fichiers Le Roy utilisera le nom du fichier + n° de ligne comme clé. Purge des clés de plus de 30 jours (tâche planifiée à ajouter). |

## Les trois manques du parcours, livrés sur ce socle

1. **Écart signalé par le dépôt** : à la confirmation d'un BL, le non-parti est traité selon sa cause : resté en rayon (rien ne bouge), à vérifier (transfert vers `DEPOT-ECARTS`, plus vendable, choix par défaut, y compris pour une ligne absente du retour), introuvable (sortie de stock, écart d'inventaire), abîmé (transfert vers `DEPOT-DEFECT`, destruction plus tard avec PV). Un écart à vérifier se règle ensuite (`POST /shipments/:n/gaps`) en répartissant retrouvé / introuvable / abîmé. Liste : `GET /stock/gaps`. Chaque mouvement porte `source_type = 'shipment_gap'` et la ligne de BL.
2. **Conditions de paiement** : `POST /payment-terms`, `PUT /payment-terms/:code`, écran Paramètres > Conditions de paiement. Échéances = 100 % (vérifié par la base au COMMIT), « avant enlèvement » toujours comptée depuis la commande. Dès qu'une commande utilise une condition, ses échéances sont figées (sinon l'acompte exigé de la commande changerait) : on en crée une autre et on retire l'ancienne. Une condition retirée ne se choisit plus.
3. **Facture d'acompte** : `POST /orders/:n/deposit-invoice` (pourcentage, par défaut la part avant enlèvement). Même série FA que les factures, une ligne par taux de TVA, jamais plus que la commande, seulement avant la première facture de marchandise. L'acompte reçu la paie. La facture finale la déduit en lignes négatives par taux (`deposit_line_id`), et ses échéances ne comptent plus la part avant enlèvement. Le montant exigé avant enlèvement et la facture d'acompte sont calculés par la même fonction (`orderShare`) : ils tombent au centime près.

## Pièges

- Un déclencheur ligne à ligne ne se déclenche pas sur zéro ligne : `DELETE FROM payments` sans paiement « réussit ». C'est normal.
- Pour corriger une facture : avoir. Pour corriger un mouvement : mouvement inverse avec motif. Jamais de SQL direct en production.
- Une nouvelle table doit appeler `apply_brand_isolation('nom')`, sinon `test/architecture.test.ts` échoue.
- Un avoir ne crédite que les lignes d'article ; une facture d'acompte se rembourse pour l'instant par un avoir saisi à la main (à outiller si le cas devient fréquent).

## Tests

`test/architecture.test.ts` (isolation, journaux inaltérables, cohérence et chronologie des factures, numérotation sans trou en concurrence, idempotence, sorties de stock, arrondis) et `test/parcours-complements.test.ts` (écarts, conditions de paiement, facture d'acompte). 125 tests au total.
