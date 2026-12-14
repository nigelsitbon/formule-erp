# Modal

Fenêtre qui interrompt pour une décision ou une saisie courte.

## À fournir

`open`, `onClose`, `title`, `description`, le contenu en `children`, `footer` (les boutons). `size` : `sm`, `md` (défaut), `lg`.

## Règles

- Le titre est la question ou l'action : « Libérer le lot LOT-2612-017 ? ». Le bouton de validation reprend le même verbe.
- Dans le pied : `ghost` pour annuler, puis un seul `primary`. Pas d'`accent` dans une modale.
- Échap et clic sur le voile ferment. Pas de modale ouverte depuis une modale.
- Pour une saisie longue, utilisez une page.
- Sur mobile, elle devient une feuille ancrée en bas, boutons empilés sur toute la largeur.
