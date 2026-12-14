# Card

Le conteneur de contenu, posé sur `ground`.

## Tons

- `surface` (défaut) : carte standard, rayon `radius-xl`, marge interne `space-6`, sans ombre ni contour.
- `sunken` : tuile en creux **à l'intérieur** d'une carte `surface`, rayon `radius-lg`. C'est elle qui remplace la carte dans la carte.
- `deep` : la carte mise en avant de l'écran, fond `deep`, texte `on-deep`. Une seule par écran.

## À fournir

`title`, `description`, `action` (un `Button` `sm` ou des `Tabs` `sunken`), et le contenu en `children`. `as` change la balise (`section` par défaut).

## Règles

- Jamais de carte `surface` dans une carte `surface`, jamais plus de deux niveaux.
- Dans une carte `deep`, seul un bouton `accent` ou `secondary` ; pas de texte `ink-muted`.
- Gouttière de `space-6` entre cartes, de `space-4` entre tuiles.
