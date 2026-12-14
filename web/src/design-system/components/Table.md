# Table

Tableau de données complet : tri, sélection, actions par ligne, barre d'outils, pagination, états de chargement et vide, et deux comportements sur petit écran.

## À fournir

- `columns` : `[{ key, label, align?, mono?, width?, render?, sortable?, sortValue?, primary? }]`. `primary` désigne la colonne qui nomme la ligne (la première par défaut).
- `rows`, `rowKey` (`id` par défaut), `caption` (titre lu par les lecteurs d'écran).
- Tri : `sortable` sur la colonne, `defaultSort` (`{ key, direction }`). Le tri se fait dans le composant ; pour trier côté serveur, pilotez `sort` + `onSortChange`. `sortValue(row)` donne la valeur à comparer quand la cellule affiche un texte formaté (« 4 800 », une date).
- Sélection : `selectable`, puis `selected` + `onSelectedChange` ou `defaultSelected`. `bulkActions(keys)` rend les boutons de la barre qui remplace la barre d'outils dès qu'une ligne est cochée.
- `actions(row)` : le contenu de la dernière colonne, un `Menu` en icône ou un `IconButton` `ghost`.
- `toolbar` (recherche, filtres, export) et `footer` (compteur et `Pagination`).
- États : `loading` affiche des lignes en `Skeleton` ; sans ligne, `empty` (un `EmptyState`) ou le message par défaut.
- `density` : `comfortable` (56 px par ligne, défaut) ou `compact` (44 px). `maxHeight` fixe l'en-tête et fait défiler le corps.
- `responsive` : `stack` (défaut) ou `scroll`.

## Sur petit écran

- `stack` : quand le tableau fait moins de 600 px de large, chaque ligne devient une fiche. La colonne `primary` sert de titre, les autres s'affichent en libellé-valeur. À prendre par défaut, jusqu'à six colonnes.
- `scroll` : le tableau garde ses colonnes et défile à l'horizontale, la colonne `primary` reste fixe. Pour les tableaux à comparer colonne par colonne (spécifications, résultats d'analyse).
- C'est la largeur du tableau qui compte, pas celle de l'écran : un tableau dans une colonne étroite s'empile aussi sur ordinateur.

## Règles

- Chiffres alignés à droite (`align: 'right'`), références en `mono: true` (numéros de lot, CAS).
- Statuts en `Badge` `variant="dot"`, jamais en pastilles pleines sur toutes les lignes.
- Posez le tableau dans une `Card` `surface` ; il porte son propre contour `line`.
- Une seule colonne triée à la fois ; triez par défaut sur ce que l'utilisateur vient chercher (la date la plus récente).
- La barre d'outils filtre, le titre de la carte porte l'action de création : ne mettez pas le bouton `accent` dans la barre d'outils.
- Le pied dit toujours où l'on est : « 1 à 6 sur 128 lots ».
