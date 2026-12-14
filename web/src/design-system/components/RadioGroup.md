# RadioGroup

Choix exclusif parmi deux à cinq options visibles.

## À fournir

`label` (la question), `options` (`[{ value, label, hint? }]`), puis `value` + `onChange` ou `defaultValue`. `orientation` : `vertical` (défaut) ou `horizontal` pour des libellés d'un mot.

## Règles

- Présélectionnez l'option la plus courante quand il y en a une.
- L'aide sous une option explique sa conséquence, pas son nom.
- Sélectionné : anneau `ink`. Pas d'`accent`.
