# Checkbox

Case à cocher pour une option indépendante ou la sélection de lignes.

## À fournir

`label` (ou `aria-label` quand la case est seule dans une cellule), puis `checked` + `onChange` ou `defaultChecked`. Les attributs de `<input type="checkbox">` passent tels quels.

## Règles

- Le libellé décrit l'état coché à l'affirmative : « Prévenir le responsable qualité », pas « Ne pas prévenir ».
- Cochée : aplat `ink`, coche `on-ink`. Jamais d'`accent` pour une case.
- Pour un choix exclusif, utilisez des `Tabs` ou un groupe radio, pas des cases.
