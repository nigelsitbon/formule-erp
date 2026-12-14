# IconButton

Action sans libellé visible, réservée aux gestes universels (rechercher, notifier, régler, fermer).

## À fournir

`icon` (nom du composant `Icon`) et `label`, obligatoire : il sert de nom accessible et d'infobulle. `variant` : `soft` (défaut, aplat `fill`), `ghost` (dans une ligne de tableau ou une barre dense), `solid` (aplat `ink`). `size` : `sm`, `md`, `lg`. `dot` affiche une pastille `negative` ; dites alors ce qu'elle signale dans `label` (« Notifications, 3 non lues »).

## Règles

- Si l'icône n'est pas comprise sans légende, utilisez un `Button` avec libellé.
- Cible minimale 40 px ; `sm` uniquement dans une barre où les boutons se touchent.
