# Menu

Liste d'actions qui s'ouvre sous un bouton.

## À fournir

`label` (bouton avec libellé) ou `label` + `icon` (bouton icône, `ellipsis` par défaut), `items` (`[{ id, label, icon?, danger?, disabled? }]`, ou `{ separator: true }`), `onSelect(id)`. `align` : `start` ou `end`. `variant` et `size` passent au déclencheur.

## Règles

- Sept entrées au plus, un verbe chacune. L'action destructive est la dernière, séparée, en `danger`.
- Le menu flotte : `surface`, contour `line`, `shadow-lg`.
- Flèches haut et bas pour parcourir, Échap pour fermer.
