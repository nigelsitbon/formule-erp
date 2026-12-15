---
titre: Couper les connexions d'un membre
roles: direction
mise_a_jour: 15/12/2026
---

# Couper les connexions d'un membre

**Pour qui** : la direction (droit « Paramètres » en modification). **Quand** : départ d'un salarié, ordinateur ou téléphone perdu, doute sur un compte.

## Ce que ça fait

Toutes les connexions ouvertes de la personne sont coupées **immédiatement**, sur tous ses appareils. L'action est inscrite au journal d'audit.

## Étapes

> L'écran arrive avec la prochaine livraison. En attendant, l'action se fait par l'API (`POST /settings/members/revoke-sessions` avec l'e-mail du membre) : demandez-la à l'équipe Formule.

1. Ouvrez **Paramètres**, puis **Membres**.
2. Sur la ligne de la personne, cliquez sur **Couper ses connexions**.
3. Confirmez. Le nombre de connexions coupées s'affiche.

## Pour un départ définitif

1. Coupez ses connexions (ci-dessus).
2. Retirez-lui tous ses rôles dans **Membres** : elle ne peut plus se reconnecter à la marque.
