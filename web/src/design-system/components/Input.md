# Input

Champ de saisie sur une ligne, avec libellé, aide et erreur.

## À fournir

`label` (toujours, sauf recherche évidente où `aria-label` suffit), `hint`, `error` (remplace l'aide et passe le champ en `negative`), `icon` en tête, `size` (`md` 40 px, `lg` 48 px). Tous les attributs de `<input>` passent tels quels (`type`, `placeholder`, `value`, `onChange`, `inputMode`).

## Règles

- Le libellé est au-dessus du champ, jamais remplacé par le placeholder.
- Le message d'erreur dit quoi corriger : « La limite pour cet usage est de 10 %. », pas « Valeur invalide ».
- L'unité va dans le libellé (« Concentration (%) »).
- Contour `line-strong` au repos, `ink` au survol et au focus avec `focus-ring`.
