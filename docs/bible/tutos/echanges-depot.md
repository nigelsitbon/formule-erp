---
titre: Suivre les échanges de fichiers avec le dépôt
roles: stock, adv
mise_a_jour: 20/12/2026
---

# Suivre les échanges de fichiers avec le dépôt

**Pour qui** : stock, ADV. **Quand** : chaque matin, ou quand un BL ne se confirme pas.

L'ERP envoie au dépôt un ordre de préparation par BL, puis lit ses retours : compte rendu de préparation, suivi transporteur, état de stock. Tout passe par **Stock › Échanges dépôts**.

## Voir ce qui demande votre attention

1. Ouvrez **Stock**, onglet **Échanges dépôts**. Le filtre **À regarder** est choisi par défaut.
2. Chaque ligne est un fichier. L'état dit ce qu'il faut faire :
   - *À transmettre* : l'ordre attend d'être envoyé (en mode manuel, téléchargez-le et transmettez-le au dépôt).
   - *En erreur* : une partie du fichier n'a pas pu s'appliquer.
   - *Traité avec écart* : le fichier est passé, mais il a révélé un écart (ligne non servie, stock différent).

![Échanges dépôts](../../captures/logisticien/l1-fichiers.png)

## Traiter un fichier en erreur

1. Cliquez sur le fichier. La liste **Contenu traité** montre chaque BL du fichier et la raison de l'erreur en clair (« Bon de livraison inconnu », « Code article inconnu »…).
2. Corrigez la cause : ajoutez la correspondance de code article dans **Dépôts › Codes articles**, ou vérifiez le n° du BL avec le dépôt.
3. Cliquez sur **Rejouer les erreurs**. Seuls les éléments en erreur sont repris. Ce qui est déjà passé ne repasse jamais : aucun risque de sortir le stock deux fois.
4. Si l'erreur ne se corrigera jamais (fichier de test, BL annulé), cliquez sur **Classer** et écrivez le motif.

![Fichier en erreur](../../captures/logisticien/l2-fichier-erreur.png)

## Déposer un fichier reçu par mail

1. Ouvrez **Stock › Dépôts**, puis le dépôt.
2. Glissez le fichier dans **Déposer un fichier du dépôt**. Il est traité comme s'il avait été lu automatiquement.
3. Un même fichier déposé deux fois n'est lu qu'une fois.

![Fiche du dépôt](../../captures/logisticien/l5-depot.png)

## Bon à savoir

- Chez Le Roy, **le dépôt choisit le lot**. Le réglage « Qui choisit le lot ? » du dépôt doit être sur *le dépôt*. Si le dépôt déclare un lot que l'ERP ne connaît pas, le stock sort sur le lot réservé et une note l'indique sur le BL.
- Une ligne absente du compte rendu compte zéro partie : elle part en « Écarts à vérifier » et revient en reliquat sur la commande (voir le tuto *Le dépôt signale un écart*).
