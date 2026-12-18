---
titre: Base de données, tenants et statuts
mise_a_jour: 18/12/2026
---

# Base de données, tenants et statuts

**Une marque cliente = un tenant = une ligne de `brands`.** Toutes les tables métier portent `brand_id`, et PostgreSQL filtre chaque requête sur la marque de la session (RLS forcée). Sans marque posée, aucune ligne n'est visible.

## Comment la marque est posée

Chaque requête passe par `withContext({ brandId, userId })` (`src/db/pool.ts`) : une transaction qui pose `app.brand_id` et `app.user_id`. Les fonctions `app_brand()` et `app_user()` les relisent dans les règles RLS.

**Inaltérables** (depuis 0018) : `stock_movements`, `invoices` (sauf l'état), `invoice_lines`, `invoice_installments`, `credit_notes`, `credit_note_lines`, `payments`, `payment_allocations` refusent `UPDATE` et `DELETE`. Voir la fiche 07.

**Piège** : une migration qui modifie des données d'une table en `FORCE ROW LEVEL SECURITY` ne touche aucune ligne. Il faut lever `FORCE` le temps de l'`UPDATE` (exemple : `0009`).

## Les domaines

| Domaine | Tables | À retenir |
| --- | --- | --- |
| Socle | `brands`, `users`, `memberships`, `role_permissions`, `brand_settings`, `number_sequences`, `auth_sessions`, `auth_events`, `audit_log` | un utilisateur peut appartenir à plusieurs marques, avec plusieurs rôles |
| Tiers | `parties` (+ `party_assignments`) | un seul tiers peut être client, fournisseur, façonnier ou logisticien |
| Articles | `products`, `product_suppliers`, `supplier_price_breaks`, `channel_prices`, `price_rules`, `free_goods_rules` | code article figé, ancien code BC dans « ancienne référence » |
| Sous-articles | `boms`, `bom_lines`, vue `bom_costs` | une nomenclature par façonnier, versionnée ; un coffret contient des produits finis, qui contiennent vrac et composants |
| Stock | `locations`, `lots`, `stock_movements`, `stock_reservations`, vues `stock_levels`, `stock_available` | stock = somme des mouvements, par article × emplacement × lot |
| Ventes | `quotes`, `sales_orders`, `sales_order_lines`, `shipments`, `shipment_lines`, `invoices`, `invoice_lines`, `invoice_installments`, `credit_notes`, `credit_note_lines`, `payments`, `payment_allocations`, vue `invoice_balances` | une ligne de commande ne disparaît jamais, elle change d'état |
| Fabrication | `production_orders`, `production_order_lines` | la clôture consomme les composants et crée le produit fini, dans la même transaction |
| Échanges | `integration_messages` | chaque message brut, entrant ou sortant, avec son état et un responsable |

## Les types et statuts

| Objet | Champ | Valeurs |
| --- | --- | --- |
| Article | `products.kind` | `finished` produit fini, `kit` coffret, `bulk` vrac, `raw_material` matière première, `packaging` article de conditionnement, `service` |
| Tiers | `parties.roles` | `customer`, `distributor`, `vendor`, `subcontractor`, `logistician` |
| Emplacement | `locations.kind` | `warehouse` dépôt logisticien, `subcontractor` chez un façonnier, `consignment` dépôt-vente, `defective`, `transit`, `store`, `web` |
| Mouvement | `stock_movements.kind` | `receipt`, `shipment`, `transfer_out`, `transfer_in`, `adjustment` (motif obligatoire), `production_in`, `consumption`, `return` |
| Devis | `quotes.status` | `draft`, `sent`, `accepted`, `refused`, `expired` |
| Commande | `sales_orders.status` | `draft` → `confirmed` → `in_progress` → `closed`, ou `cancelled` |
| Ligne de commande | `sales_order_lines.state` | `requested`, `reserved`, `sent_to_warehouse`, `partially_shipped`, `shipped`, `backordered`, `cancelled` |
| Facture | `invoices.status` | `draft`, `issued`, `paid`, `cancelled` |
| OF | `production_orders.status` | `draft`, `sent`, `done`, `cancelled` |
| Message d'échange | `integration_messages.status` | `received`, `processed`, `discrepancy`, `error`, `queued`, `sent` |
| Droit | `role_permissions.level` | `none` < `view` < `edit`, sur 8 domaines |
| Rôle | `memberships.roles` | `direction`, `commercial`, `adv`, `compta`, `marketing`, `supply`, `appro`, `stock`, `ecommerce`, `reglementaire` |

## Ce qui manque pour la bascule

| Ajout | Pourquoi |
| --- | --- |
| `product_categories` + attributs | arbre Corps > Huiles, Visage > Crèmes ; senteur, voyage, contenance, cabine / vente (aujourd'hui seulement `range_name`) |
| Sous-canaux | DI, PARF, INSTITUT, SPA, HOTEL… utilisés partout dans BC |
| `purchase_orders`, réceptions | achats fournisseurs, réception chez nous ou directement chez le façonnier |
| `logistics_orders`, comptes rendus, états de stock | modèle commun à tous les logisticiens, rapprochement ligne à ligne |
| `partner_adapters` | un traducteur par logisticien (CSV générique, Le Roy…) |
| `archived_at` sur les fiches | reprise complète de BC, vieux et inactifs archivés |
| Blocage du départ export | tant que la tranche « avant enlèvement » n'est pas encaissée (≈ 82 % du CA export) |
| Mode de facturation des dépôts-vente | à l'envoi ou à la vente, réglable par client |
