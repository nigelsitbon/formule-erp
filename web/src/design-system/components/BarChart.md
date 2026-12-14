# BarChart

Histogramme pour comparer des périodes ou des catégories, avec une ou deux séries.

## À fournir

`data` (`[{ label, <clé>: nombre }]`), `series` (`[{ key, label, tone }]`, tons `ink`, `accent`, `muted`), `stacked` (vrai par défaut), `height`, `format` pour les nombres, `label` (titre lu par les lecteurs d'écran).

## Règles

- Série principale en `ink`, série mise en avant en `accent`, reste à faire en `muted` (hachures).
- Deux séries au plus. Posez le graphique dans une `Card` dont le titre dit ce qu'on y lit et sur quelle période.
- Les valeurs sont aussi rendues dans un tableau masqué, pour les lecteurs d'écran.
