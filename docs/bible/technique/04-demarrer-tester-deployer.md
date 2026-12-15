---
titre: Démarrer, tester, déployer
mise_a_jour: 15/12/2026
---

# Démarrer, tester, déployer

## En local

```bash
npm install
cp .env.example .env      # DATABASE_URL, JWT_SECRET (16 caractères au moins)
npm run migrate:dev
npm run dev               # API sur le port 3000
npm run dev:web           # écrans sur http://localhost:5173
```

Pour créer une première marque en local, poser `SIGNUP_OPEN=true` dans `.env`.

## Tests

Les tests tournent sur une vraie base PostgreSQL, effacée à chaque lancement, avec un compte **non super-utilisateur** (un super-utilisateur contourne l'isolation des marques).

```bash
TEST_DATABASE_URL=postgres://formule:formule@localhost:5432/formule_test npm test
npm run typecheck
```

## Déploiement

- Scalingo, région `osc-fr1`, app de staging `formule-saas`, déploiement automatique de `main`.
- Le `Procfile` lance l'API et applique les migrations après chaque déploiement.
- Variables : `JWT_SECRET`, `NODE_ENV=production` (cookie `Secure`, HSTS). `SIGNUP_OPEN` jamais en production.
- `/health` répond `isolation: true` si le compte base ne contourne pas l'isolation.

## Règles de travail

- Une branche et une pull request par livraison, relue par Yaniv pour la sécurité, les droits, les migrations et les échanges.
- Une migration n'est jamais modifiée une fois passée en production : on en ajoute une nouvelle. Réserver son numéro auprès des autres fils en cours.
- La PR contient les fiches de la bible à jour et les PDF sont régénérés (`npm run bible`).
