---
titre: Créer ou modifier des conditions de paiement
roles: compta, direction
mise_a_jour: 18/12/2026
---

# Créer ou modifier des conditions de paiement

**Pour qui** : comptabilité, direction (droit « Facturation » ou « Paramètres » en modification).

## Créer une condition

1. Ouvrez **Paramètres**, puis **Conditions de paiement**, et cliquez sur **Nouvelle condition**.
2. Donnez un code court (AC40) et un libellé : c'est lui qui s'imprime sur les factures.
3. Ajoutez les échéances. Pour chacune : la part en %, puis soit **Avant enlèvement** (l'envoi est bloqué tant qu'elle n'est pas payée), soit un nombre de jours et leur point de départ (date de facture, fin de mois, date de commande).
4. Le total doit faire 100 %. Cliquez sur **Enregistrer**.

![Liste des conditions](../../captures/complements/c1-conditions.png)

## Modifier, retirer

- Le libellé se modifie toujours.
- Les échéances se modifient tant qu'aucune commande n'utilise la condition. Ensuite, créez-en une nouvelle et **Retirez** l'ancienne : les commandes passées gardent leurs conditions, les nouvelles ne peuvent plus la choisir.
- Les conditions d'un client se changent sur sa fiche ; une commande reprend celles du client au moment de la saisie.
