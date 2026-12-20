---
titre: Régler un rapprochement de stock avec le dépôt
roles: stock, supply
mise_a_jour: 20/12/2026
---

# Régler un rapprochement de stock avec le dépôt

**Pour qui** : stock, supply. **Quand** : le dépôt a envoyé son état de stock et un rapprochement RS-… affiche des écarts.

## Ouvrir le rapprochement

1. Ouvrez **Stock › Rapprochements**, puis le dernier RS-….
2. Les compteurs donnent le nombre de lignes comparées, d'écarts et d'écarts encore à régler. Le filtre **Écarts seulement** est choisi par défaut.
3. Pour chaque ligne : quantité au dépôt, dans l'ERP, l'écart, et la colonne **BL en cours** (ce que le dépôt a peut-être déjà sorti sans que le compte rendu soit arrivé).

![Rapprochement](../../captures/logisticien/l3-rapprochement.png)

## Régler un écart

1. Regardez d'abord **BL en cours** : si l'écart s'explique par un BL pas encore confirmé, attendez le compte rendu et choisissez **Garder l'ERP** avec ce motif.
2. Si le dépôt a raison (casse, erreur de réception, inventaire), cliquez sur **Aligner**, écrivez le motif et validez. L'ERP corrige son stock par un mouvement d'inventaire tracé.
3. Si le dépôt s'est trompé, cliquez sur **Garder l'ERP** et écrivez le motif. Rien ne bouge.
4. Une ligne **Code inconnu** n'a pas d'article dans l'ERP : ajoutez la correspondance du code dans **Dépôts › Codes articles**, ou gardez-la avec un motif.

![Aligner sur le dépôt](../../captures/logisticien/l4-aligner.png)

## Bon à savoir

- Le stock ERP compté comprend les emplacements rattachés au dépôt (écarts à vérifier, défectueux), qui sont physiquement chez le logisticien.
- Une perte constatée doit avoir son procès-verbal (voir les mouvements de stock « perte »).
