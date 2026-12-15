# ADR 0001 : sessions révocables en cookie HttpOnly

Date : 15/12/2026. Statut : proposé, à valider par Yaniv.

## Contexte

Le premier socle donnait au navigateur un jeton JWT de 12 h, gardé dans `localStorage` et impossible à couper. Un script injecté dans la page pouvait le lire, et un départ de salarié ne coupait l'accès qu'au bout de 12 h (l'appartenance à la marque était déjà relue à chaque requête).

## Décision

- Le JWT reste le format du jeton, mais il porte un identifiant de session `sid`. Chaque requête vérifie en base que la session n'est ni coupée, ni expirée (12 h), ni inactive depuis plus de 4 h.
- Le navigateur reçoit le jeton dans un cookie `HttpOnly`, `SameSite=Strict`, `Secure` en production. Le code des écrans ne le voit plus.
- Avec le cookie, toute écriture exige l'en-tête `x-requested-with: formule`.
- Les clients API et les tests gardent `Authorization: Bearer`.

## Conséquences

- Déconnexion réelle, coupure d'un appareil, coupure de toutes les connexions d'un membre par la direction.
- Une lecture en base de plus par requête (clé primaire, négligeable).
- Le jeton est encore renvoyé dans le corps de `/login` pour les clients API : à retirer si Yaniv préfère un accès API par clés dédiées.
- Le double facteur ou le SSO Microsoft 365 (décision D4) se brancheront sur cette même table de sessions.
