---
titre: Sécurité des connexions
mise_a_jour: 15/12/2026
---

# Sécurité des connexions

Une connexion = une session en base, qu'on peut couper à tout moment. Le navigateur ne voit jamais le jeton. Livré par la PR n° 1 (migration `0013_securite.sql`, `src/security.ts`).

## Les règles

| Règle | Valeur | Où la changer |
| --- | --- | --- |
| Durée maximale d'une session | 12 h | `SECURITY.sessionHours` |
| Coupure après inactivité | 4 h | `SECURITY.idleMinutes` |
| Verrouillage du compte | après 5 mots de passe faux, 15 min doublées à chaque nouvel échec | `maxFailedLogins`, `lockMinutes` |
| Longueur du mot de passe | 12 caractères au moins | `minPasswordLength` |
| Limite par adresse IP | 10 connexions ou inscriptions par minute, 600 requêtes par minute | `registerSecurity` |
| Inscription libre d'une marque | fermée, sauf `SIGNUP_OPEN=true` | variable d'environnement |

## Comment une requête est vérifiée

1. Le jeton est lu dans l'en-tête `Authorization: Bearer` (clients API) ou dans le cookie `formule_session` (navigateur).
2. Sa signature est vérifiée (JWT, secret `JWT_SECRET`).
3. Avec le cookie, une écriture doit porter `x-requested-with: formule`, sinon refus (protection contre les requêtes forgées depuis un autre site).
4. La session `sid` doit exister en base, ne pas être coupée, ni expirée, ni inactive depuis plus de 4 h.
5. L'appartenance à la marque et les droits sont relus.

## Tables

- `auth_sessions` : une ligne par connexion (appareil, IP, dernière activité, coupure). Visible par son propriétaire et par sa marque.
- `auth_events` : connexions, échecs, verrouillages, déconnexions, coupures. Écriture seule pour tous, lecture par la personne concernée. **Ajout seul**, comme `audit_log` : un trigger refuse toute modification ou suppression.

## Routes

| Route | Effet |
| --- | --- |
| `GET /auth/config` | inscription ouverte ou non |
| `POST /login` | vérifie, verrouille si besoin, crée la session, pose le cookie |
| `POST /logout` | coupe la session en cours |
| `GET /sessions`, `DELETE /sessions/:id` | voir et couper mes connexions |
| `POST /settings/members/revoke-sessions` | la direction coupe toutes les connexions d'un membre |

## En attente

Double facteur ou SSO Microsoft 365 (décision D4 de Yaniv) : se branchera sur `auth_sessions`. Décision écrite : `docs/adr/0001-sessions-revocables.md`.

## Tests

`test/security.test.ts` : inscription fermée, cookie, requête forgée refusée, déconnexion réelle, coupure par la direction, verrouillage, limite par IP, en-têtes, journal intouchable.
