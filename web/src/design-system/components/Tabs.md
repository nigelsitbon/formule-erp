# Tabs

Groupe de pastilles pour passer d'une vue à l'autre : navigation principale, ou filtre de période dans une carte.

## À fournir

`items` (`[{ id, label }]`), `label` (nom accessible du groupe), puis soit `value` + `onChange` (contrôlé), soit `defaultValue`. `tone` : `surface` (défaut, posé sur `ground`) ou `sunken` (posé dans une carte `surface`).

## Règles

- L'onglet actif est le seul aplat `ink` du groupe ; les autres sont en `ink-muted`.
- Deux à sept entrées, un ou deux mots chacune. Au-delà, passez à une navigation latérale.
- Quand la place manque, le groupe défile à l'horizontale ; il ne passe jamais à la ligne.
- Flèches gauche et droite, Début et Fin déplacent la sélection au clavier.
