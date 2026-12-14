# Select

Liste déroulante native pour choisir une valeur parmi plus de cinq.

## À fournir

`label`, `options` (`[{ value, label }]`), `placeholder`, `hint`, `error`, `size`. Les attributs de `<select>` passent tels quels (`value`, `onChange`).

## Règles

- Cinq options ou moins : préférez un `RadioGroup`, tout est visible d'un coup.
- Le placeholder invite (« Choisir une catégorie »), il n'est pas une option valide.
- Triez les options dans l'ordre que l'utilisateur attend : alphabétique, ou le plus fréquent d'abord.
