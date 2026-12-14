# PageHeader

En-tête de page : fil d'Ariane, titre, description, actions.

## À fournir

`title`, `description`, `actions` (des `Button`), `breadcrumb` (un `Breadcrumb`). `size="display"` pour l'écran d'accueil, `title` (défaut) partout ailleurs.

## Règles

- Un seul par page ; il porte le seul `<h1>`.
- Deux actions au plus, dont une seule `accent` ; le reste va dans un `Menu`.
- Pas de surtitre : le fil d'Ariane donne le contexte.
- Sur mobile, le titre se réduit et les actions prennent toute la largeur.
