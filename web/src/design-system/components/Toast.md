# Toast

Notification brève qui confirme une action, en bas de l'écran.

## À fournir

Le message en `children`, `tone` (`neutral`, `positive`, `negative`), `actionLabel` + `onAction` (« Annuler »), `onClose`.

## Règles

- Une phrase, au passé : « Formule dupliquée. »
- Disparaît seul après cinq secondes, sauf en `negative`. L'apparition et la durée sont à la charge de l'application.
- Aplat `ink`, `shadow-lg`. Jamais pour une information qu'il faut pouvoir relire.
