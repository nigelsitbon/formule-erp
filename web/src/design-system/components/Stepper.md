# Stepper

Progression dans un parcours en étapes : développement d'une formule, création d'un lot.

## À fournir

`steps` (`[{ label, description? }]`) et `current` (index de l'étape en cours, à partir de 0).

## Règles

- Terminée : aplat `ink` et coche. En cours : aplat `accent`. À venir : `fill`.
- Trois à cinq étapes, un ou deux mots chacune. La description donne l'état (« Jour 61 sur 90 »).
- C'est un repère, pas une navigation : les étapes ne sont pas cliquables.
- Sur mobile, les étapes s'empilent à la verticale.
