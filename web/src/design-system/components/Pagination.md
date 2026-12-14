# Pagination

Navigation entre les pages d'une liste ou d'un tableau.

## À fournir

`pageCount`, puis `page` + `onChange` ou `defaultPage`.

## Règles

- Sous le tableau, alignée à droite. La page courante est le seul aplat `ink`.
- En dessous de deux pages, ne l'affichez pas.
- Au-delà de sept pages, les pages intermédiaires se replient en points de suspension.
- Sur mobile ou dans un tableau étroit, elle se réduit à « 5 sur 12 » entre les deux flèches.
