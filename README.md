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
   scalingo --app formule-erp env-set JWT_SECRET="$(openssl rand -hex 32)" NODE_ENV=production
   ```
   `SIGNUP_OPEN=true` ouvre l'inscription libre d'une marque : à ne poser qu'en démonstration, jamais en production.
   `SCALINGO_POSTGRESQL_URL` est fourni par l'addon et lu automatiquement.
3. Relier le dépôt GitHub dans le tableau de bord Scalingo (déploiement automatique de `main`), ou `git push scalingo main`.

Le `Procfile` lance l'API (`web`) et applique les migrations après chaque déploiement (`postdeploy`).

## API disponible

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/health` | Santé de l'app et de la base |
| GET | `/auth/config` | Dit si l'inscription libre est ouverte |
| POST | `/signup` | Inscription d'une marque et de son premier utilisateur (rôle direction) ; fermée sauf `SIGNUP_OPEN=true` |
| POST | `/login` | Connexion, choix de la marque si plusieurs ; pose le cookie de session |
| POST | `/logout` | Coupe la session en cours |
| GET | `/sessions` | Mes connexions ouvertes |
| DELETE | `/sessions/:id` | Couper une de mes connexions |
| POST | `/settings/members/revoke-sessions` | Couper toutes les connexions d'un membre (départ, appareil perdu) |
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
| GET, POST | `/payment-terms` | Conditions de paiement de la marque (dont acompte avant enlèvement) ; création |
| PUT | `/payment-terms/:code` | Libellé, retrait ; échéances tant qu'aucune commande ne les utilise |
| POST | `/orders/:number/deposit-invoice` | Facture d'acompte (même série FA), déduite ensuite de la facture finale |
| GET | `/stock/gaps` | Écarts de BL mis de côté « à vérifier » |
| POST | `/shipments/:number/gaps` | Régler un écart : retrouvé, introuvable, abîmé |

Les opérations qui créent de l'argent, du stock ou une pièce acceptent l'en-tête `Idempotency-Key` : rejouée, la demande renvoie la même réponse sans rien refaire (fiche technique 07).
| PUT | `/customers/:code` | Conditions, adresses de facturation et de livraison, n° de TVA d'un client |
| POST | `/orders/:number/deposits` | Acompte reçu sur une commande, déduit d'office de la facture |
| POST | `/orders/:number/deposit-waiver` | Laisser partir sans l'acompte (motif obligatoire, journalisé) |
| POST | `/orders/:number/shipments` | Préparer un bon de livraison : le stock réservé part au dépôt |
| GET | `/shipments/:number` | Bon de livraison (impression) |
| POST | `/shipments/:number/confirm`, `/cancel` | Le dépôt confirme ce qui est parti (une ligne absente compte zéro, l'écart reste écrit) ; ou annuler un BL pas parti |
| POST | `/orders/:number/invoice` | Facture de ce qui est parti : échéances selon les conditions, acomptes affectés |
| GET | `/vendors`, `/purchasing/catalogue?vendor=` | Fournisseurs ; tarif d'un fournisseur (réf., paliers, minimum, stock, en commande) |
| GET, POST | `/purchase-orders` | Commandes fournisseurs ; création en brouillon au prix du palier atteint |
| GET, PUT | `/purchase-orders/:number` | Détail avec réceptions ; modification tant qu'elle est en brouillon |
| POST | `/purchase-orders/:number/send` | Envoyée au fournisseur (figée) |
| POST | `/purchase-orders/:number/receipts` | Réception par lot (lot obligatoire si suivi), refus motivé, sur-livraison explicite ; recalcule le coût moyen pondéré |
| POST | `/purchase-orders/:number/close` | Solder le reliquat ou annuler, motif obligatoire |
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

## Parcours commande → expédition → facture

Devis → commande confirmée (stock réservé par lot) → acompte si les conditions l'exigent → bon de livraison « à préparer »
→ confirmation du dépôt (quantités réellement parties, écarts motivés, reliquat) → facture (échéances, acompte déduit) → encaissement.
BL et facture s'impriment (ou s'enregistrent en PDF) avec l'en-tête de Paramètres › Société et les mentions obligatoires.
Données fictives pour le voir à chaque étape : `DATABASE_URL=... npm run demo` (marque « Maison Démo », base de démonstration uniquement).

## Suite (phase 1)

Devis et proformas, commandes avec états de ligne, envois partiels et lots servis, factures, avoirs, échéances, encaissements, tableau de bord.

## Sécurité des connexions

- **Inscription libre fermée** par défaut ; une marque est ouverte par un administrateur Formule.
- **Sessions révocables** : chaque connexion est une ligne `auth_sessions`, vérifiée à chaque requête. Durée maximale 12 h, coupée après 4 h sans activité, coupée à la déconnexion ou par la direction.
- **Cookie `HttpOnly`, `SameSite=Strict`, `Secure` en production** : le code des écrans ne voit jamais le jeton. Avec le cookie, toute écriture doit porter l'en-tête `x-requested-with: formule` (protection contre les requêtes forgées). Les clients API peuvent utiliser `Authorization: Bearer`.
- **Verrouillage** après 5 mots de passe faux (15 min, doublé à chaque nouvel échec) ; une adresse inconnue répond comme un mauvais mot de passe, dans le même temps.
- **Limite par adresse IP** : 10 tentatives de connexion ou d'inscription par minute, 600 requêtes par minute en tout.
- **En-têtes** : CSP stricte, HSTS en production, `frame-ancestors 'none'`, `nosniff`.
- **Journaux en ajout seul** : `audit_log` et `auth_events` (connexions, échecs, verrouillages, déconnexions) refusent toute modification ou suppression.
- Mots de passe : 12 caractères au moins, hachés en scrypt. Double facteur ou SSO Microsoft 365 : en attente de la décision d'architecture D4.

Réglages regroupés dans `src/security.ts` (`SECURITY`).
