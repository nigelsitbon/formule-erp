# Sidebar

Navigation principale verticale, pour une application de plus de sept rubriques ou avec des groupes.

## À fournir

`items` (`[{ id, label, icon, count? }]`, ou `{ heading }` pour un titre de groupe), `value` + `onChange` ou `defaultValue`, `brand` (le nom, en texte), `brandShort` (ce qu'il en reste en mode réduit, l'initiale par défaut), `footer` (profil, aide). `collapsed` la réduit à une colonne d'icônes de 72 px.

## Règles

- Une seule entrée active, en aplat `ink` ; les autres en `ink-muted`.
- Chaque entrée a une icône : en mode réduit, c'est tout ce qu'il reste, avec le libellé en infobulle.
- La barre est une carte `surface` posée sur `ground`, pas une colonne collée au bord.
- N'affichez pas `Tabs` et `Sidebar` pour le même niveau de navigation.
- Placée dans `AppShell`, elle se réduit seule en rail sur tablette et en barre basse sur mobile.
