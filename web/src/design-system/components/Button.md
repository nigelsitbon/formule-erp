# Button

Déclenche une action. Le libellé commence par un verbe à l'infinitif, en casse de phrase : « Créer une formule », « Libérer le lot ».

## Variantes

- `secondary` (défaut) : toutes les actions courantes. Aplat `fill`.
- `primary` : l'action qui valide un formulaire ou une fenêtre. Aplat `ink`, texte `on-ink`.
- `accent` : l'action clé de l'écran, celle pour laquelle l'écran existe. Aplat `accent`, texte `on-accent`. **Une seule par écran.**
- `ghost` : action de retrait (Annuler, Fermer) à côté d'un bouton plein.

## À fournir

`children` (le libellé), `variant`, `size` (`sm` 32 px, `md` 40 px, `lg` 48 px), `icon` et `iconRight` (noms du composant `Icon`), `block` pour occuper toute la largeur. Tous les attributs de `<button>` passent tels quels.

## Sur mobile

Dans un `AppShell` étroit, la taille `md` passe à 48 px de haut pour le doigt.

## Règles

- Jamais deux `accent` ni deux `primary` dans la même zone.
- Pas d'icône décorative : l'icône répète le sens du verbe ou disparaît.
- Un bouton désactivé reste lisible ; expliquez à côté pourquoi l'action est indisponible.
