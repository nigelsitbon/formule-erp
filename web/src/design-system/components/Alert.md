# Alert

Bandeau de message dans la page, à l'endroit qu'il concerne.

## À fournir

`tone` (`info` par défaut, `positive`, `warning`, `negative`), `title`, le détail en `children`, `action` (un `Button` `sm`), `onClose` pour le rendre refermable.

## Règles

- Le titre dit ce qui se passe, le texte dit quoi faire ou ce que cela change.
- Une erreur bloquante ne se referme pas : pas de `onClose` en `negative` tant qu'elle n'est pas résolue.
- Un par zone. Pour un retour éphémère après une action, utilisez un `Toast`.
