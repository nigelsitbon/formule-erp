---
titre: Reprise des données Business Central
mise_a_jour: 15/12/2026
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
| OF façonniers (OFL) | `boms` + `bom_lines` | quantité par produit = consommé ÷ produit, comparée entre les 2 derniers OF |
| Services consommés par l'OF | `boms.processing_cost` | la façon, en € par produit |
| Fournisseurs, clients | `parties` | même code et même nom = un tiers à 2 rôles ; même code, autre nom = client renommé `-C` |
| Emplacements | `locations` | M- écartés, D*/DF- défectueux, V- dépôt-vente, Z- virtuels, 4*/5* façonniers, Axelis archivé |
| Stock | mouvements « Reprise BC » | quantité totale BC posée sur l'emplacement `BC-REPRISE` (à ventiler par dépôt) |

## Nettoyage appliqué

- **Archivage** : bloqué dans BC, ou aucun mouvement depuis 24 mois sans stock. Un article dormant avec du stock reste actif et sort en anomalie.
- **Stock** : les services et articles non stockés repartent à 0 ; un stock négatif repart à 0 avec une anomalie.
- **Nomenclatures** : quantité entière si elle est à moins de 10 % d'un entier, l'excédent devient la perte (%) ; vrac et matières gardent 4 chiffres significatifs. Confiance : *Sûre* (2 OF identiques à 5 % près), *Probable* (un seul OF), *À vérifier* (2 OF différents). Les boucles sont écartées.
- **Tiers** : comptes de test et fiches vides archivés ; fournisseur sans écriture depuis 24 mois archivé ; e-mail : première adresse valide.
- **Coût** : sans tarif fournisseur, le coût unitaire BC sert de repli dans le coût de revient, marqué « coût repris de BC » et d'une `*`.

Toutes les règles lisibles sont dans `src/migration/bc/rules.ts`. Le reste est dans `clean.ts` (fonctions pures, testées).

## Lancer une reprise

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

Articles BC = articles repris ; archivés comme prévu ; stock total par unité identique ; articles fabriqués par OF = nomenclatures reprises + écartées ; lignes de nomenclature ; tiers BC = repris + fusionnés ; emplacements BC = repris + écartés ; aucun EAN en double entre produits actifs ; aucun produit vendu actif sans catégorie.

Chaque passage est tracé dans `import_runs` ; ses anomalies dans `data_issues` (celles du passage précédent sont marquées résolues).

## Limites connues

Le miroir BC Explorer n'a ni lots, ni dépôt sur les écritures, ni unités de mesure secondaires, ni nomenclatures de production. Pages BC à publier en lecture (Valentin ou Apogea) : 38 écritures article, 99000786/99000788 nomenclatures, 5404 unités, 31 fiche article (douane, origine, poids), 7001 prix, 300 adresses de livraison. La façon récente n'est pas dans les OF (facturée par le façonnier) : à reprendre des factures d'achat.

## Tests

`test/reprise-bc.test.ts` : règles sur un jeu fictif, essai à blanc vs chargement, rejeu sans effet, rapport, lecture d'un faux schéma miroir.
