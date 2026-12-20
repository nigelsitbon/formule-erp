---
titre: La bible de Formule ERP
mise_a_jour: 20/12/2026
---

# La bible de Formule ERP

Tout ce qu'il faut pour reprendre le code ou se servir de l'outil, au même endroit. Chaque fiche existe en Markdown dans le dépôt (`docs/bible/`) et en PDF dans les fichiers du projet.

## Deux familles de fiches

| Famille | Pour qui | Dossier | Contenu |
| --- | --- | --- | --- |
| Fiches techniques | un développeur qui reprend le code, Yaniv pour la revue | `technique/` | à quoi sert le module, tables, routes, règles, pièges, tests |
| Mini-tutos | le personnel LSDS, par rôle | `tutos/` | une tâche du quotidien en étapes numérotées, avec captures |

## La règle

**Une fonctionnalité n'est pas terminée tant que sa fiche technique et ses mini-tutos ne sont pas à jour.** La pull request qui livre la fonctionnalité contient aussi les fiches. Les PDF sont régénérés à chaque livraison (`npm run bible`).

## Fiches disponibles

### Technique
1. [Architecture](technique/01-architecture.md)
2. [Base de données, tenants et statuts](technique/02-base-de-donnees.md)
3. [Sécurité des connexions](technique/03-securite-connexions.md)
4. [Démarrer, tester, déployer](technique/04-demarrer-tester-deployer.md)
5. [Reprise des données Business Central](technique/05-reprise-bc.md)
6. [Ventes et achats, de la commande à la facture](technique/06-ventes-et-achats.md)
7. [Solidité de l'architecture, revue du 18/12/2026](technique/07-solidite-architecture.md)
8. [Logisticiens : connecteur par dépôt, format commun, rapprochement de stock](technique/08-logisticiens.md)

### Mini-tutos
1. [Se connecter, se déconnecter, compte verrouillé](tutos/connexion.md) : tous les rôles
2. [Couper les connexions d'un membre](tutos/couper-connexions-membre.md) : direction
3. [Saisir une commande, l'expédier, la facturer](tutos/commande-expedition-facture.md) : commercial, ADV, comptabilité
4. [Commander à un fournisseur et réceptionner](tutos/achats-receptions.md) : appro, supply, stock
5. [Le dépôt signale un écart sur un bon de livraison](tutos/ecart-depot.md) : ADV, stock
6. [Créer ou modifier des conditions de paiement](tutos/conditions-paiement.md) : comptabilité, direction
7. [Faire une facture d'acompte](tutos/facture-acompte.md) : comptabilité, ADV
8. [Suivre les échanges de fichiers avec le dépôt](tutos/echanges-depot.md) : stock, ADV
9. [Régler un rapprochement de stock avec le dépôt](tutos/rapprochement-stock.md) : stock, supply

## À écrire (fonctionnalités déjà codées)

| Fiche | Rôles | Fonctionnalité |
| --- | --- | --- |
| Importer le catalogue depuis Excel | direction, stock | import en 2 temps, correspondance des colonnes |
| Créer un article et sa codification | stock, supply | types d'articles, code figé, ancienne référence |
| Nomenclature et coût de revient | supply, stock | façonniers, séries, coffrets à plusieurs niveaux |
| Paramétrer une gratuité 6+1 | marketing, direction | règles, exclusions, arrondi |
| Régler les droits par rôle | direction | matrice rôle × domaine |

## À écrire (prochaines livraisons)

Traducteur Le Roy (après sa spec), transport SFTP, écrans logisticien, OF en deux étapes, Shopify, export comptable, archivage des fiches.

## Schéma de référence

`schemas/architecture-et-base.excalidraw` (ouvrable sur excalidraw.com) et sa version image. Le schéma se régénère depuis `schemas/model.py`.
