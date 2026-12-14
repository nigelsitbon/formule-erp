# FileUpload

Zone de dépôt de fichiers, cliquable et utilisable au clavier.

## À fournir

`onFiles(files)`, `accept`, `multiple`, `hint` (formats et taille maximale). `title` et `description` changent les deux lignes de texte.

## Règles

- Dites toujours les formats et la taille acceptés dans `hint`.
- Après le dépôt, listez les fichiers reçus sous la zone, chacun avec son état.
- Contour pointillé `line-strong` ; au survol d'un fichier, fond `accent-soft`.
