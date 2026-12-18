---
titre: Ventes et achats, de la commande à la facture
mise_a_jour: 18/12/2026
---

# Ventes et achats, de la commande à la facture

Deux circuits symétriques. Le stock n'est jamais écrit directement : chaque envoi et chaque réception ajoute un mouvement signé dans `stock_movements`.

## Ventes (`src/routes/sales.ts`, `src/routes/fulfilment.ts`, migrations 0005 et 0016)

| Étape | Route | Effet |
| --- | --- | --- |
| Devis | `POST /orders` | lignes au prix du canal, gratuités appliquées, conditions de paiement et adresse de livraison copiées du client |
| Commande | `POST /orders/:n/confirm` | réservation par lot, plus ancienne DLUO d'abord (`stock_reservations`) ; le manque reste en reliquat |
| Acompte | `POST /orders/:n/deposits` | paiement avec `order_id` ; levée du blocage : `POST /orders/:n/deposit-waiver` (motif) |
| BL à préparer | `POST /orders/:n/shipments` | refusé si `deposit.blocking` ; la réservation est attachée à la ligne de BL (`shipment_line_id`) |
| Départ | `POST /shipments/:n/confirm` | quantités réellement parties ; ligne absente = 0 avec motif ; mouvement `shipment` ; la réservation attachée est soldée, le non-parti redevient reliquat |
| Facture | `POST /orders/:n/invoice` | lignes de BL partis non facturées ; `invoice_installments` selon les conditions ; acomptes non affectés imputés (`payment_balances`) |
| Paiement, avoir | `POST /invoices/:n/payments`, `/credit-notes` | reste dû = vue `invoice_balances` |

Conditions de paiement : `payment_terms` + `payment_term_installments` (pourcentage, jours, base commande / facture / fin de mois, `before_shipment`). Cinq conditions sont posées à l'inscription (`seed_default_payment_terms`).
Acompte attendu = TTC de la commande × somme des pourcentages `before_shipment`.

## Achats (`src/routes/purchasing.ts`, migration 0017)

| Étape | Route | Effet |
| --- | --- | --- |
| Brouillon | `POST /purchase-orders` | prix = `supplier_price(tarif, quantité)` (paliers compris), remplaçable ; livraison à l'entrepôt ou chez un façonnier |
| Envoyée | `POST /purchase-orders/:n/send` | figée, attend ses réceptions |
| Réception | `POST /purchase-orders/:n/receipts` | une ligne par lot ; lot obligatoire si `lot_tracked` ; refusé avec motif, hors stock ; sur-livraison seulement avec `acceptOver` ; mouvement `receipt` ; CMP recalculé |
| Solde | `POST /purchase-orders/:n/close` | motif obligatoire ; `closed` si quelque chose est reçu, sinon `cancelled` |

Coût moyen pondéré : `products.avg_cost`, historique dans `product_cost_history`.
CMP après = (stock total avant × CMP avant + quantité reçue × prix) / (stock avant + quantité reçue). Si le stock est nul ou négatif, ou si le CMP est inconnu, le prix de la réception devient le CMP.
Le CMP n'est envoyé qu'aux rôles qui voient les coûts (fiche produit, onglet Achats).

## Pièges

- Une migration qui met à jour une table RLS `FORCE` ne touche aucune ligne sans `NO FORCE` temporaire (voir 0009, 0016).
- Un écart de départ au dépôt ne corrige pas le stock : il faut un ajustement (motif) ou un inventaire.

## Tests

`test/sales.test.ts`, `test/parcours.test.ts` (acompte, BL en deux temps, écarts, échéances), `test/achats.test.ts` (paliers, réceptions partielles, refus, lots, CMP, droits, isolation).
Données fictives pour l'écran : `DATABASE_URL=... npm run demo` (base de démonstration uniquement).
