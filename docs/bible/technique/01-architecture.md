---
titre: Architecture
mise_a_jour: 15/12/2026
---

# Architecture

Formule ERP est **un seul programme** (monolithe modulaire) : une API, un worker de fond et une base PostgreSQL. Il remplace Business Central chez LSDS au week-end du 13-14 mars 2027, sauf la comptabilité générale.

![Architecture et base de données](../schemas/architecture-et-base.png)

## Les blocs

| Bloc | Rôle | Techno | État |
| --- | --- | --- | --- |
| Écrans | une file de travail par rôle, recherche universelle, bureau et mobile | React + Vite, design system Formule (`web/`) | en place |
| API | droits, règles métier, validation, numérotation | Node 22, Fastify, Zod (`src/`) | en place |
| Worker de fond | imports lourds, PDF, e-mails, échanges avec les partenaires | même code, process séparé, file de tâches dans Postgres | à créer |
| Base | données, isolation par marque, journaux | PostgreSQL managé Scalingo `osc-fr1` | en place |
| Stockage fichiers | PDF émis, fichiers échangés bruts | stockage objet en France | à choisir (décision D5) |

## Les partenaires

| Partenaire | Sens | Contenu |
| --- | --- | --- |
| Logisticiens (Le Roy, d'autres demain) | aller et retour, SFTP | ordres de préparation, comptes rendus, réceptions, état de stock ; un traducteur par logisticien |
| Shopify | aller et retour | commandes reçues, stock envoyé |
| Expert-comptable | aller | écritures et FEC |
| Plateforme agréée de facture électronique | aller et retour | factures fournisseurs reçues, factures émises avant le 01/09/2027 |
| Notion | lien | MASTERDATA, retours, témoins, formules : inchangé |
| BC Explorer | aller vers l'outil | copie à sens unique BC vers l'outil avant la bascule, historique consultable ensuite |

## Les principes

1. **La base est la dernière ligne de défense** : isolation par marque en RLS forcée, contraintes partout, montants en `numeric`.
2. **Le stock est un journal** : on n'écrit jamais un niveau de stock, on enregistre des mouvements signés.
3. **Rien n'est ignoré en silence** : tout échange externe est un message journalisé, rejouable, rapproché ligne à ligne.
4. **Les règles métier sont des données** réglables par la marque (gratuités, codification, droits, prix).
5. **Chaque décision d'architecture est écrite** dans `docs/adr/` et validée par Yaniv.

## Où est quoi dans le code

| Dossier | Contenu |
| --- | --- |
| `src/app.ts` | création de l'app, connexion, droits, routes produits et tiers |
| `src/security.ts` | réglages et fonctions de sécurité des connexions |
| `src/routes/` | une route par domaine : ventes, fabrication, nomenclatures, imports, gratuités, paramètres |
| `src/db/` | connexion à la base (`withContext` pose la marque et l'utilisateur), migrations |
| `migrations/` | schéma SQL, numérotées `0001` à `0013`, jamais modifiées une fois en production |
| `web/src/` | écrans React, `api.ts` pour les appels |
| `test/` | tests sur une vraie base PostgreSQL, compte non super-utilisateur |
| `docs/adr/`, `docs/bible/` | décisions d'architecture, bible |
