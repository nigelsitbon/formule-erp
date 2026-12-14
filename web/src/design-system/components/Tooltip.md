# Tooltip

Infobulle qui nomme un contrôle au survol et au focus.

## À fournir

`content` (texte court) et un seul enfant focalisable. `placement` : `top` (défaut) ou `bottom`. `open` force l'affichage.

## Règles

- Quelques mots, pas de phrase : le nom de l'action ou le sens d'une abréviation.
- Jamais d'information indispensable : elle est invisible au toucher.
- `IconButton` affiche déjà son `label` en infobulle native ; n'en ajoutez une que pour un contenu différent.
