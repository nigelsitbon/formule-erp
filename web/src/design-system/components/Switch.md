# Switch

Interrupteur pour un réglage qui s'applique tout de suite, sans bouton Enregistrer.

## À fournir

`label`, `hint`, puis `checked` + `onChange` ou `defaultChecked`.

## Règles

- Dans un formulaire validé par un bouton, utilisez une `Checkbox`.
- Le libellé nomme le réglage, pas l'état : « Alerte de fin de stabilité », pas « Activer l'alerte ».
- Activé : piste `ink`. Désactivé : piste `line-strong`.
