# AppShell

Ossature de l'application : la navigation d'un côté, le contenu de l'autre. C'est aussi le conteneur que tous les composants interrogent pour s'adapter.

## À fournir

`nav` (une `Sidebar`) et le contenu de la page en `children`. Il occupe toute la hauteur de la fenêtre ; seul le contenu défile.

## Comportement

- Au-dessus de `bp-medium` (1 080 px) : barre latérale complète.
- Entre `bp-compact` et `bp-medium` : la barre se réduit à ses icônes, d'elle-même.
- Sous `bp-compact` (720 px) : une colonne, la navigation passe en barre basse. Seule l'entrée active garde son libellé.

## Règles

- Un seul `AppShell` par application, à la racine. Sans lui, aucun composant ne passe en version mobile.
- Pour un écran sans navigation (connexion, page publique), utilisez `AppShell` sans `nav` : le contenu garde les mêmes adaptations.
- Les fenêtres modales se rendent à l'intérieur de l'`AppShell`, qui leur sert de cadre.
- Cinq entrées au plus dans la navigation si l'application doit servir sur mobile ; le reste va dans Réglages.
