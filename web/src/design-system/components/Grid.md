# Grid

Grille de colonnes égales qui passent à la ligne d'elles-mêmes quand la place manque.

## À fournir

Les éléments en `children`, `min` (largeur minimale d'une colonne en px, 220 par défaut), `gap` (échelon d'espacement : `4` pour `space-4`, `6` pour `space-6`).

## Règles

- Pour les rangées de `Stat`, de cartes ou de champs de formulaire. Aucun point de rupture à écrire : le nombre de colonnes suit la largeur disponible.
- Réglez `min` sur la largeur en dessous de laquelle le contenu devient illisible (200 pour un `Stat`, 280 pour un champ).
- Pour des colonnes de largeurs différentes, écrivez la grille à la main avec les tokens `space-*`.
