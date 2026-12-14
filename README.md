# Formule ERP

SaaS B2B pour les marques cosmétiques sans usine : ventes France et export, stock par lot, façonnage, échanges avec logisticiens et sites web. Une marque s'inscrit seule ; chaque marque est isolée des autres directement dans la base.

Phase 0 (ce dépôt aujourd'hui) : le socle. API TypeScript (Fastify), PostgreSQL, isolation multi-marques, schéma du cœur, tests.

## Principes posés dans le schéma

- **Isolation par la base.** Toute table métier porte `brand_id`. Chaque transaction pose `app.brand_id` ; les règles RLS (forcées, même pour le propriétaire) filtrent tout le reste. Sans contexte, aucune ligne n'est visible.
- **Le stock est un journal.** On n'écrit jamais un niveau de stock : on enregistre des mouvements signés (réception, envoi, transfert, ajustement avec motif obligatoire, production, consommation). La vue `stock_levels` les additionne, par emplacement et par lot.
- **Une ligne ne disparaît jamais.** Chaque ligne de commande a un état (`requested` → `shipped`, `backordered` ou `cancelled`). Un envoi peut servir une ligne avec plusieurs lots.
- **Tout échange externe est journalisé.** `integration_messages` stocke chaque message brut (logisticien, Shopify, BC…) avec un état lisible : reçu, traité, écart, erreur, et un responsable.
- **Les règles commerciales sont des données.** Remises par canal ou client (`price_rules`), gratuités type 6+1 (`free_goods_rules`), échéanciers acompte + solde (`payment_term_installments`).
- **Façonnage prévu.** Produits finis, composants, vrac ; nomenclatures (`boms`) ; emplacements de type façonnier, dépôt-vente, défectueux.

## Démarrer en local

```bash
npm install
cp .env.example .env            # puis renseigner DATABASE_URL et JWT_SECRET
npm run migrate:dev
npm run dev        # API sur le port 3000
npm run dev:web    # écrans sur http://localhost:5173, appels relayés vers l'API
```

En production, `npm run build` compile l'API et les écrans (`web/`, React + Vite, design system Formule) ; l'API sert les écrans à la racine du même domaine.

L'application doit se connecter avec un compte PostgreSQL **non super-utilisateur** : un super-utilisateur contourne l'isolation. Un test le vérifie.

Tests (base dédiée, effacée à chaque lancement) :

```bash
TEST_DATABASE_URL=postgres://formule:formule@localhost:5432/formule_test npm test
```

## Déployer sur Scalingo

1. Créer l'app (région `osc-fr1`) et ajouter l'addon PostgreSQL :
   ```bash
   scalingo create formule-erp --region osc-fr1
   scalingo --app formule-erp addons-add postgresql postgresql-starter-512
   ```
2. Variables d'environnement :
   ```bash
   scalingo --app formule-erp env-set JWT_SECRET="$(openssl rand -hex 32)"
   ```
   `SCALINGO_POSTGRESQL_URL` est fourni par l'addon et lu automatiquement.
3. Relier le dépôt GitHub dans le tableau de bord Scalingo (déploiement automatique de `main`), ou `git push scalingo main`.

Le `Procfile` lance l'API (`web`) et applique les migrations après chaque déploiement (`postdeploy`).

## API disponible

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/health` | Santé de l'app et de la base |
| POST | `/signup` | Inscription d'une marque et de son premier utilisateur (rôle direction) |
| POST | `/login` | Connexion, choix de la marque si plusieurs |
| GET | `/me` | Marque, utilisateur et rôles courants |
| GET, POST | `/products` | Produits finis, composants, vrac |
| GET, POST | `/parties` | Tiers : clients, distributeurs, fournisseurs, façonniers, logisticiens |
| GET | `/products/:sku` | Fiche produit : fournisseurs, nomenclatures par façonnier avec coût de revient, prix par canal et ratio prix / coût, stock par emplacement et lot |
| POST | `/products/:sku/suppliers` | Référence fournisseur d'un composant et son prix unitaire |
| POST | `/boms` | Nouvelle version de nomenclature (produit + façonnier, façon, pertes) ; l'ancienne est archivée |
| PUT | `/channel-prices` | Prix HT d'un produit sur un canal |
| GET, POST | `/channels`, `/locations` | Canaux de vente, emplacements de stock |
| GET | `/stock` | Stock par produit, emplacement et lot (filtres `location`, `sku`) |
| POST | `/stock/adjustments` | Ajustement de stock, raison obligatoire |
| POST | `/production-orders` | OF chez un façonnier : composants prévus d'après la nomenclature |
| GET | `/production-orders/:number` | OF avec le disponible chez le façonnier et les manques |
| POST | `/production-orders/:number/send`, `/complete` | Envoi, puis clôture : sortie des composants et entrée du produit fini avec son lot, dans la même transaction |
| GET, PUT | `/settings/permissions` | Matrice des droits de la marque (rôle × domaine : aucun, voit, modifie) |
| GET, PUT | `/settings/members` | Membres de la marque et leurs rôles (cumul possible) |
| POST | `/import/catalogue` | Import du classeur Excel modèle (`?dryRun=true` pour vérifier sans enregistrer) |

## Droits par rôle

8 domaines (ventes, prix de vente, coûts et marges, achats, fabrication, stock, factures, paramètres) et 3 niveaux.
La matrice par défaut est posée à l'inscription ; la direction la règle, sauf pour elle-même.
Les droits sont relus à chaque requête. Un bloc sans droit n'est pas masqué par l'écran : le serveur ne l'envoie pas.
`GET /me` renvoie les droits et les menus à afficher. Chaque consultation des coûts est journalisée.

## Import Excel

Le classeur modèle est dans `test/fixtures/modele-import-catalogue.xlsx` : feuilles Tiers, Produits, Achats,
Nomenclatures, Prix, Stock. L'import est tout ou rien : la moindre ligne fausse et rien n'est enregistré, le rapport
donne la feuille, la ligne et la raison. Réimporter le même fichier ne crée pas de doublon.

## Suite (phase 1)

Devis et proformas, commandes avec états de ligne, envois partiels et lots servis, factures, avoirs, échéances, encaissements, tableau de bord.
