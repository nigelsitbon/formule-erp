# Stat

Tuile de chiffre clé : un libellé, une valeur, sa variation.

## À fournir

`label`, `value` (déjà formatée : « 1 284 », « 92 »), `unit` facultative (« % », « kg »), `delta` + `deltaDirection` (`up` ou `down`), `hint` (la période comparée : « ce mois »), `icon` facultative. `tone` : `sunken` (défaut, dans une carte), `surface` (directement sur `ground`), `deep` (le chiffre mis en avant).

## Règles

- `deltaTone` corrige le ton quand une baisse est une bonne nouvelle (moins de lots bloqués) : `positive`, `negative` ou `neutral`.
- Trois ou quatre tuiles par rangée, une seule en `deep`. Rangez-les dans une `Grid` : elles passent à la ligne seules.
- Formatez la valeur à la française : espace pour les milliers, virgule décimale.
- Pas de tuile sans comparaison ni période : un chiffre seul ne dit rien.
