---
titre: Reprise des données Business Central
mise_a_jour: 16/12/2026
---

# Reprise des données Business Central

Copie à sens unique BC → Formule, rejouable autant de fois que nécessaire jusqu'à la bascule. BC reste maître et n'est **jamais modifié** : la source est lue dans une transaction `READ ONLY`.

## Ce qui est repris

| Donnée BC | Devient | Règle principale |
| --- | --- | --- |
| Catégories article | `product_categories` | libellé français, famille (Corps, Visage, Maison…) |
| Articles | `products` | type déduit de la catégorie, sinon du libellé ; code BC gardé en ancienne référence |
| Unités | `products.unit` | UNITE/PIECE → u, KG → kg, L → l ; contenance lue dans le libellé (CL, L, KG convertis en ml ou g) |
| EAN | `ean` / `printed_ean` | un EAN appartient au produit vendu ; étiquettes et étuis qui le portent gardent `printed_ean` |
| Nomenclatures de production BC (classeur Excel) | `boms` + `bom_lines` | si le classeur est déposé : lignes telles quelles, unité convertie dans celle du composant ; nomenclatures sans article écartées |
| OF façonniers (OFL) | `boms` + `bom_lines` | sans classeur : quantité par produit = consommé ÷ produit, comparée entre les 2 derniers OF |
| Services consommés par l'OF | `boms.processing_cost` | la façon, en € par produit |
| Fournisseurs, clients | `parties` | même code et même nom = un tiers à 2 rôles ; même code, autre nom = client renommé `-C` |
| Emplacements | `locations` | M- écartés, D*/DF- défectueux, V- dépôt-vente, Z- virtuels, 4*/5* façonniers, Axelis archivé |
| Stock | mouvements « Reprise BC » par article, emplacement et lot | ventilé avec l'export « écritures article ouvertes » s'il est déposé ; sinon, ou pour ce qui ne colle pas, posé sur l'emplacement d'attente `BC-REPRISE` |

## Nettoyage appliqué

- **Archivage** : bloqué dans BC, ou aucun mouvement depuis 24 mois sans stock. Un article dormant avec du stock reste actif et sort en anomalie.
- **Stock** : les services et articles non stockés repartent à 0 ; un stock négatif repart à 0 avec une anomalie.
- **Stock par dépôt et par lot** : le miroir BC n'a ni lot ni emplacement sur les écritures. On les prend dans l'export Excel BC « Écritures comptables article » filtré sur Ouvert = Oui, déposé sur l'écran Reprise BC (`POST /reprise-bc/open-entries`, gardé en mémoire du serveur, à redéposer après un redémarrage). Lecture : `src/migration/bc/open-entries.ts` (colonnes FR ou EN, dates Excel converties). Le stock total reste celui de BC : les lignes ouvertes sont regroupées par (emplacement, lot) ; un emplacement écarté va en attente (`stock_location_excluded`) ; si les lignes dépassent le stock BC, tout l'article va en attente (`stock_split_over`) ; s'il en manque, le reste va en attente (`stock_split_gap` / `stock_split_missing`). Les lots sont créés avec leur date de péremption (colonne « Date d'expiration », si elle est dans l'export) et leur date de premier lot. Le chargement pose seulement l'écart avec ce qui est déjà en base, et ramène à 0 ce qui n'est plus dans BC. Changer de fichier oblige à refaire un essai à blanc avant de charger.
- **Nomenclatures BC (classeur)** : déposé sur l'écran Reprise BC (`POST /reprise-bc/boms`, en mémoire comme l'autre fichier). Lecture : `src/migration/bc/boms-file.ts`, qui cherche une feuille de lignes (N° nomenclature, N° composant, Quantité par, Unité, % perte ; seules les lignes de type Article) et une feuille de lien (N° article, N° nomenclature). Chaque article lié reçoit les lignes de sa nomenclature (une nomenclature partagée est copiée sur chaque article). GR → g, KG → kg, L → l, puis conversion g↔kg et ml↔l vers l'unité du composant ; une unité incompatible (grammes pour un article à l'unité) reprend la quantité telle quelle, nomenclature *À vérifier* (`unit_mismatch`). Les nomenclatures rattachées à aucun article sont écartées. La façon reste celle déduite des OF. Un article fabriqué d'après ses OF mais sans nomenclature dans BC sort en anomalie `no_bc_bom`. Classeur du 16/12/2026 : `reprise-bc/nomenclatures-bc-2026-12-16.xlsx` (822 nomenclatures, 4 038 lignes, 784 articles, 46 orphelines), lu en lecture seule dans BC (tables 99000771/99000772 et 27).
- **Nomenclatures déduites des OF** (sans classeur) : quantité entière si elle est à moins de 10 % d'un entier, l'excédent devient la perte (%) ; vrac et matières gardent 4 chiffres significatifs. Confiance : *Sûre* (2 OF identiques à 5 % près), *Probable* (un seul OF), *À vérifier* (2 OF différents). Les boucles sont écartées.
- **Tiers** : comptes de test et fiches vides archivés ; fournisseur sans écriture depuis 24 mois archivé ; e-mail : première adresse valide.
- **Coût** : sans tarif fournisseur, le coût unitaire BC sert de repli dans le coût de revient, marqué « coût repris de BC » et d'une `*`.

Toutes les règles lisibles sont dans `src/migration/bc/rules.ts`. Le reste est dans `clean.ts` (fonctions pures, testées).

## Lancer une reprise depuis l'écran (le plus simple)

Paramètres > **Reprise BC**. L'onglet n'apparaît que si deux variables sont posées sur l'app Scalingo :
- `BC_MIRROR_URL` : l'adresse de la base du miroir BC Explorer (`SCALINGO_POSTGRESQL_URL` de l'app BC Explorer ; un compte en lecture seule est préférable, la lecture se fait de toute façon en transaction `READ ONLY`) ;
- `REPRISE_ADMINS` : les e-mails autorisés, séparés par des virgules. Les données BC sont celles de LSDS : aucune autre marque ne voit cet onglet.

Bouton « Lancer un essai à blanc », puis, si tous les contrôles sont justes, case de confirmation et « Charger pour de vrai ». La reprise va dans la marque « LSDS (reprise BC) », créée au premier passage et rattachée à celui qui la lance (sélecteur de marque du menu). Rapport à l'écran, anomalies en Excel. Une reprise à la fois ; l'état vit en mémoire du serveur (`src/routes/reprise.ts`).

## Lancer une reprise en ligne de commande

```bash
# Essai à blanc : rien n'est gardé, rapport + Excel des anomalies
BC_MIRROR_URL=postgres://lecture@…/bcexplorer \
node dist/migration/bc/cli.js --brand lsds-reprise --owner nom@domaine --create "LSDS (reprise BC)" --out ./reprise

# Chargement réel (rejouable : ce qui n'a pas changé n'est pas réécrit)
node dist/migration/bc/cli.js --brand lsds-reprise --owner nom@domaine --load --out ./reprise
```

Options : `--from x.json` (lire un extrait sauvé), `--save x.json` (sauver l'extrait), `--as-of 2026-12-15` (date de référence de l'archivage), `--recode` (donner aux nouveaux articles un code de la codification de la marque).

Sortie : `rapport.md` (contrôles et anomalies) et `reprise.xlsx` (onglets Anomalies, Articles, Nomenclatures, Tiers, Emplacements, Catégories, Écartés). Code retour 2 si un contrôle est faux.

## Contrôles chiffrés (tous doivent être OK)

Articles BC = articles repris ; archivés comme prévu ; stock total par unité identique (tous emplacements) ; stock BC = lignes par emplacement et lot ; lignes en attente comme prévu ; articles fabriqués par OF (ou, avec le classeur, articles liés + nomenclatures orphelines) = nomenclatures reprises + écartées ; lignes de nomenclature ; tiers BC = repris + fusionnés ; emplacements BC = repris + écartés ; aucun EAN en double entre produits actifs ; aucun produit vendu actif sans catégorie.

Chaque passage est tracé dans `import_runs` ; ses anomalies dans `data_issues` (celles du passage précédent sont marquées résolues).

## Limites connues

Le miroir BC Explorer n'a ni lots, ni dépôt sur les écritures, ni unités de mesure secondaires, ni nomenclatures de production (ces dernières arrivent par le classeur Excel). Pages BC à publier en lecture (Valentin ou Apogea) : 38 écritures article, 99000786/99000788 nomenclatures, 5404 unités, 31 fiche article (douane, origine, poids), 7001 prix, 300 adresses de livraison. La façon récente n'est pas dans les OF (facturée par le façonnier) : à reprendre des factures d'achat.

## Ajustements BC (réponse de Jeanne, 15/12/2026)

Les écritures d'ajustement T1, T2… de BC sont les **transferts Axelis → Le Roy** (sortie Axelis, entrée Le Roy), pas des pertes. La reprise ne copie que les soldes, donc elles n'ont pas d'effet ; si l'historique est repris un jour, elles deviennent des paires `transfer_out` / `transfer_in`.

Dans Formule, un mouvement manuel a deux natures distinctes (`POST /stock/adjustments`, champ `type`) :
- `inventory` (défaut) : écart d'inventaire, en plus ou en moins, raison obligatoire. Aucune écriture comptable : seule la valorisation du stock change.
- `loss` : perte constatée (casse, vol, destruction). Sortie uniquement, avec le n° et la date du procès-verbal d'huissier (`proof_ref`, `proof_date`), vérifiés aussi par la base (migration 0015).

## Tests

`test/reprise-bc.test.ts` : règles sur un jeu fictif, essai à blanc vs chargement, rejeu sans effet, rapport, lecture d'un faux schéma miroir.
