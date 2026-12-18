---
titre: Logisticiens, connecteur par dépôt et rapprochement de stock
mise_a_jour: 18/12/2026
---

# Logisticiens : connecteur par dépôt, format commun, rapprochement de stock

À quoi ça sert : brancher n'importe quel logisticien (Le Roy aujourd'hui, un autre demain, plusieurs en parallèle) sans toucher au cœur de l'ERP. Changer de logisticien revient à écrire un **traducteur**, rien d'autre.

> **État au 18/12/2026.** Le moteur, le journal des fichiers et le rapprochement sont codés et testés. Le seul traducteur disponible (`bc-ftp`) est un **exemple** calé sur les fichiers que BC échangeait avec Le Roy. Les colonnes, le séparateur et le nom du fichier d'état de stock sont des hypothèses : la spec écrite de Le Roy reste à obtenir. Le transport SFTP n'est pas encore branché, faute d'accès de test.

## Le circuit

```
BL « à préparer »  ──►  ordre de préparation (EX_…)  ──►  dépôt
                                                          │
BL confirmé, écarts mis de côté  ◄──  compte rendu (SABPRP…)  ◄┤
colis et n° de suivi             ◄──  suivi transporteur (SABEXP…) ◄┤
rapprochement RS-…               ◄──  état de stock (SABSTK…)  ◄┘
```

## Les trois couches

| Couche | Fichier | Rôle |
| --- | --- | --- |
| Format commun | `src/logistics/format.ts` | Les quatre messages que l'ERP connaît : `PrepOrder` (aller), `PrepReport`, `TrackingReport`, `StockSnapshot` (retours). |
| Traducteur | `src/logistics/adapters/` | Un fichier par logisticien. Il écrit l'ordre de préparation dans le format du dépôt et lit ses fichiers retour. Il ne touche jamais à la base. |
| Transport | `src/logistics/transport.ts` | `manual` (fichiers déposés et téléchargés à l'écran), `folder` (dossier aller, retour, archive), `sftp` (à brancher). |

Le moteur (`src/logistics/engine.ts`) relie les trois couches et applique les règles.

## Tables (migration `0019_logisticiens.sql`)

| Table | Contenu |
| --- | --- |
| `warehouse_connectors` | Un connecteur par dépôt : traducteur, transport, réglages non secrets, fréquence (10 min au moins), dernier passage, dernière erreur. `secret_ref` donne le **nom** de la variable d'environnement qui contient le mot de passe, jamais le mot de passe. |
| `warehouse_item_codes` | Le code article chez le logisticien, par dépôt. Sans correspondance, on envoie notre code. En retour, on cherche dans cet ordre : la correspondance, notre code, puis l'EAN. |
| `integration_messages` (+ colonnes) | Chaque fichier, aller ou retour, gardé brut avec son nom, son empreinte et son état (`queued`, `sent`, `received`, `processed`, `discrepancy`, `error`). |
| `integration_message_items` | Chaque élément d'un fichier retour (un BL, un état de stock), avec son état, son message d'erreur en clair et son nombre d'essais. |
| `shipment_parcels` | Plusieurs colis, transporteurs et n° de suivi par BL. |
| `stock_counts`, `stock_count_lines` | Le rapprochement : une ligne par (article, lot) présente d'un côté ou de l'autre, avec la quantité au dépôt, dans l'ERP, sur un BL en cours, et le règlement de l'écart. |

Toutes ces tables ont l'isolation par marque. Le planificateur lit la liste des connecteurs de toutes les marques grâce à une règle de lecture seule (`app.scheduler = on`), puis travaille marque par marque.

## Les règles (celles qui ont manqué avec BC)

1. **Une ligne par lot, jamais regroupée.** L'ordre numérote chaque ligne `ligne-rang` : `3-001` et `3-002` désignent la ligne 3 de la commande, servie par deux lots. Le compte rendu est relu ligne-rang par ligne-rang.
2. **Une ligne absente du compte rendu compte zéro parti.** La confirmation passe par la même fonction qu'à l'écran (`confirmShipment`). Le non-parti est mis de côté en « écarts à vérifier » et revient en reliquat sur la commande. Le fichier est marqué « écart ».
3. **Un fichier n'est lu qu'une fois.** Même nom et même contenu : rien n'est refait. Même nom avec un autre contenu : refus, le fichier reste dans le dossier retour et l'erreur s'affiche sur le connecteur (c'est le cas des fichiers SABEXP écrasés en novembre 2026).
4. **Clé = fichier + élément.** Chaque élément s'applique dans sa propre transaction, qui prend la clé. Déjà appliqué : rien. En erreur : il se rejoue (`POST /logistics/messages/:id/retry`), sans risque de double sortie de stock.
5. **Une ligne illisible bloque son BL entier, pas le fichier.** Appliquer le reste du BL compterait la ligne illisible comme « non partie ». Un état de stock ne s'applique qu'entier.
6. **Le dépôt ne choisit pas le lot.** Un autre lot que celui de l'ordre, un autre article ou un BL d'un autre dépôt met l'élément en erreur, visible, à traiter. *Règle à confirmer avec Jeanne, Valentin et Le Roy.*
7. **Un BL ne se confirme qu'une fois.** Un 2ᵉ compte rendu sur un BL déjà confirmé tombe en erreur. *À confirmer avec Le Roy : prépare-t-il un BL en plusieurs fois ?*
8. **Une erreur qui ne se rejouera jamais se classe avec un motif** (`…/items/:key/dismiss`). Le classement est journalisé.

## Rapprochement de stock

- **Côté ERP** : le stock du dépôt et de ses emplacements rattachés (écarts à vérifier, défectueux), qui sont physiquement chez le logisticien.
- **Colonne « BL en cours »** : ce qui est sur un BL envoyé et pas encore confirmé. Le dépôt l'a peut-être déjà sorti, et l'écart peut venir de là.
- **Code inconnu** : la ligne apparaît sans article. On la garde avec un motif, ou on crée la correspondance.
- **Régler un écart** :
  - *Aligner* : l'écart constaté à l'import (dépôt − ERP) est passé en mouvement d'inventaire sur l'emplacement principal du dépôt, avec le motif « Rapprochement RS-… » et `source_type = 'stock_count'`. Une sortie passe par `removeStock`.
  - *Garder l'ERP* : motif obligatoire.

## Routes

| Route | Droit | Rôle |
| --- | --- | --- |
| `GET /logistics/adapters` | stock ou paramètres (lecture) | traducteurs disponibles |
| `GET /logistics/connectors` | stock ou paramètres (lecture) | connecteurs, dernière erreur, fichiers en erreur ou en attente |
| `PUT /logistics/connectors/:dépôt` | paramètres | brancher ou modifier |
| `GET/PUT /logistics/connectors/:dépôt/item-codes` | stock ou paramètres | correspondance des codes (code vide = supprimer) |
| `POST /logistics/connectors/:dépôt/run` | stock | passage immédiat : envoi, lecture, traitement, archivage |
| `POST /logistics/connectors/:dépôt/push` | stock ou ventes | préparer les fichiers aller sans attendre |
| `POST /logistics/connectors/:dépôt/files` | stock | déposer un fichier retour à la main |
| `GET /logistics/messages`, `…/:id`, `…/:id/file` | stock (lecture) | supervision. Télécharger un fichier aller en attente le marque « envoyé ». |
| `POST /logistics/messages/:id/retry`, `…/items/:key/dismiss` | stock | rejouer, classer |
| `GET /stock/counts`, `GET /stock/counts/:n` | stock (lecture) | rapprochements et leurs lignes |
| `POST /stock/counts/:n/lines/:id/resolve` | stock | aligner ou garder (accepte `Idempotency-Key`) |

## Planification

`cron.json` (Scalingo) lance `node dist/logistics/cli.js` toutes les 10 minutes, le minimum chez Scalingo. Chaque connecteur ne passe que si son intervalle (`every_minutes`) est écoulé. Un connecteur `manual` ne passe jamais tout seul.

## Ajouter un logisticien

1. Écrire `src/logistics/adapters/<nom>.ts` sur le modèle de `bc-ftp.ts` : `writePrepOrder` et `readFile`.
2. L'ajouter dans `adapters/index.ts`.
3. Écrire des tests de lecture sur de **vrais fichiers** du logisticien.
4. Brancher le dépôt (`PUT /logistics/connectors/:dépôt`), puis remplir la correspondance des codes.

## Pas encore fait

- Transport SFTP : à brancher dès qu'on a l'adresse et un accès de test.
- Écrans (supervision, rapprochement, réglages) : seule l'API existe.
- Annulation d'un BL déjà envoyé au dépôt : aucun fichier d'annulation n'est prévu pour l'instant.
- Réceptions au dépôt, retours clients, ordres de transfert entre dépôts, règle de choix du dépôt par commande.

## Tests

`test/logistique.test.ts` vérifie :
- le traducteur : une ligne par lot, le séparateur protégé, une ligne illisible qui bloque son BL ;
- le connecteur dossier : envoi, compte rendu avec ligne absente, relecture et refus du même nom, erreurs visibles, rejeu et classement, colis ;
- le rapprochement : écarts, code inconnu, alignement et motif ;
- le transport manuel, le planificateur et l'isolation entre marques.
