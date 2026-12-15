# Contenu du schéma : architecture + base de données (Formule ERP), 15/12/2026
ARCH = {
 "title": "1. Architecture de Formule ERP (cible bascule LSDS, 13-14 mars 2027)",
 "boxes": [
  # id, x, y, w, h, fill, stroke, title, lines, dashed
  ("roles", 0, 80, 300, 430, "#dbe4ff", "#4a6fd1", "Utilisateurs par rôle", ["Direction (Vanessa)","Commercial France / Export","ADV et SAV","Supply, appro","Stock","Compta","Marketing","E-commerce","Réglementaire","Administrateur Formule"], False),
  ("web", 380, 80, 400, 180, "#a5d8ff", "#2563eb", "Écrans (React + design system Formule)", ["File de travail par rôle","Recherche universelle","Bureau et mobile"], False),
  ("api", 380, 330, 400, 180, "#d0bfff", "#7048e8", "API (Node 22, Fastify, Zod)", ["Droits relus à chaque requête","Sessions révocables, cookie HttpOnly","Règles métier, numérotation"], False),
  ("worker", 860, 330, 340, 180, "#d0bfff", "#7048e8", "Worker de fond (à créer)", ["File de tâches dans Postgres","Imports, PDF, e-mails","Passerelle d'échanges"], True),
  ("db", 380, 600, 820, 150, "#c3fae8", "#0c8599", "PostgreSQL managé (Scalingo osc-fr1, France)", ["Isolation par marque (RLS forcée) · stock = journal de mouvements","Journaux en ajout seul (audit, connexions) · sauvegardes PITR + export chiffré"], False),
  ("files", 1300, 640, 360, 110, "#c3fae8", "#0c8599", "Stockage fichiers (à choisir, D5)", ["PDF émis, fichiers échangés bruts","Chiffré, versionné, en France"], True),
  ("lg", 1300, 80, 360, 110, "#ffd8a8", "#e8590c", "Logisticiens (SFTP)", ["Le Roy aujourd'hui, d'autres demain","1 traducteur par logisticien"], False),
  ("shop", 1300, 210, 360, 90, "#ffd8a8", "#e8590c", "Shopify", ["Commandes in, stock out"], False),
  ("compta", 1300, 320, 360, 90, "#ffd8a8", "#e8590c", "Expert-comptable", ["Écritures et FEC (export)"], False),
  ("pa", 1300, 430, 360, 110, "#ffd8a8", "#e8590c", "Plateforme agréée e-facture", ["Réception (obligatoire)","Émission avant le 01/09/2027"], False),
  ("notion", 1740, 80, 320, 110, "#fff3bf", "#e67700", "Notion (inchangé)", ["MASTERDATA, retours, témoins","Lien depuis la fiche produit"], False),
  ("bcx", 0, 600, 300, 150, "#fff3bf", "#e67700", "BC Explorer (miroir BC)", ["Avant bascule : copie BC -> outil","Après : historique consultable"], False),
  ("sup", 1740, 210, 320, 110, "#fff3bf", "#e67700", "Supervision (à créer)", ["Erreurs, lenteurs,","échanges en retard"], True),
 ],
 "arrows": [
  ("roles","web",""),("web","api","HTTPS"),("api","db",""),("worker","db",""),("api","worker","tâches"),
  ("worker","lg",""),("worker","shop",""),("worker","compta",""),("worker","pa",""),("db","files",""),("bcx","db","copie"),
 ],
}

# Base de données : zones et tables (y relatif à l'origine du bloc base)
ZONES = [
 # id, x, y, w, h, fill, stroke, title
 ("z_socle", 0, 0, 560, 1000, "#e7f5ff", "#4a6fd1", "Socle et tenants (la marque = le client SaaS)"),
 ("z_ref", 600, 0, 1060, 1000, "#ebfbee", "#2b8a3e", "Référentiels : tiers, articles, sous-articles, prix"),
 ("z_stock", 1700, 0, 560, 1000, "#fff4e6", "#e8590c", "Stock et dépôts"),
 ("z_sales", 0, 1040, 1660, 640, "#f3f0ff", "#7048e8", "Ventes : devis -> commande -> envoi -> facture -> paiement"),
 ("z_prod", 1700, 1040, 560, 300, "#fff9db", "#e67700", "Fabrication chez les façonniers"),
 ("z_ex", 1700, 1380, 560, 300, "#fff5f5", "#c92a2a", "Échanges (logisticiens, Shopify...)"),
 ("z_todo", 0, 1720, 2260, 300, "#f8f9fa", "#868e96", "À ajouter pour la bascule (pointillés)"),
]
T = "#ffffff"
TABLES = [
 # id, x, y, w, title, lines, dashed
 ("brands", 20, 50, 250, "brands  (TENANT)", ["Une ligne = une marque cliente","nom, slug, devise","Toute table porte brand_id"], False),
 ("users", 290, 50, 250, "users", ["email, nom, mot de passe haché","échecs, verrouillage"], False),
 ("memberships", 290, 210, 250, "memberships", ["user x marque","rôles (cumulables) :","direction, commercial, adv,","compta, marketing, supply,","appro, stock, ecommerce,","reglementaire"], False),
 ("perms", 20, 210, 250, "role_permissions", ["rôle x domaine -> niveau","none / view / edit","8 domaines : ventes, prix,","coûts, achats, fabrication,","stock, factures, paramètres"], False),
 ("bset", 20, 440, 250, "brand_settings", ["codification des articles","réglages coûts et prix"], False),
 ("numseq", 20, 570, 250, "number_sequences", ["numérotation sans trou","par type de document"], False),
 ("sess", 290, 440, 250, "auth_sessions / auth_events", ["sessions révocables","journal des connexions"], False),
 ("audit", 290, 570, 250, "audit_log", ["qui, quoi, avant / après","ajout seul"], False),
 ("pay_terms", 20, 700, 250, "payment_terms", ["+ installments : acompte","avant enlèvement, solde à","30 / 60 jours..."], False),
 ("channels", 290, 700, 250, "channels", ["FRANCE, EXPORT, WEB","(sous-canaux à ajouter)"], False),

 ("parties", 620, 50, 300, "parties  (tiers)", ["rôles : client, distributeur,","fournisseur, façonnier,","logisticien","canal, conditions de paiement","+ party_assignments (commercial)"], False),
 ("products", 960, 50, 320, "products  (articles)", ["sku figé + ancienne référence BC","type (kind) :","  finished = produit fini","  kit = coffret","  bulk = vrac","  raw_material = matière première","  packaging = article de cond.","  service","gamme (range_name), contenance","EAN, prix public, coût, suivi lot"], False),
 ("cats", 1320, 50, 320, "product_categories  (à ajouter)", ["arbre : Corps > Huiles,","Visage > Crèmes, Home...","+ attributs : senteur, voyage,","contenance, cabine / vente"], True),
 ("boms", 960, 420, 320, "boms + bom_lines  (sous-articles)", ["nomenclature par façonnier,","versionnée","coffret -> produits finis","produit fini -> vrac + flacon +","étui + étiquette...","pertes, coût de façon"], False),
 ("supp", 620, 330, 300, "product_suppliers", ["prix fournisseur issu d'un devis","+ supplier_price_breaks","(paliers, MOQ, validité)"], False),
 ("cprice", 1320, 300, 320, "channel_prices / price_rules", ["prix HT par canal","remises par canal, client,","article"], False),
 ("fg", 1320, 470, 320, "free_goods_rules", ["gratuités 6+1, 10+1...","seuil, offert, périmètre,","exclusions, cumul, arrondi"], False),
 ("bomcost", 620, 560, 300, "bom_costs (vue)", ["coût de revient cumulé","(coffrets à plusieurs niveaux)"], False),

 ("locs", 1720, 50, 520, "locations  (dépôts et emplacements)", ["type (kind) :","  warehouse = dépôt logisticien","  subcontractor = chez un façonnier","  consignment = dépôt-vente (facturé à","  l'envoi ou à la vente, selon le client)","  defective = défectueux","  transit, store, web","lié au tiers (logisticien, façonnier)"], False),
 ("lots", 1720, 330, 250, "lots", ["n° de lot par article","date de péremption"], False),
 ("mov", 1990, 330, 250, "stock_movements", ["journal signé (+/-)","kind : receipt, shipment,","transfer_out / in,","adjustment (motif oblig.),","production_in, consumption,","return"], False),
 ("resa", 1720, 470, 250, "stock_reservations", ["lots réservés par ligne","de commande (FEFO)"], False),
 ("levels", 1720, 600, 520, "stock_levels / stock_available (vues)", ["stock = somme des mouvements","par article x emplacement x lot","disponible = stock - réservé"], False),

 ("quotes", 20, 1090, 260, "quotes  (devis, proforma)", ["status : draft, sent,","accepted, refused, expired"], False),
 ("orders", 300, 1090, 300, "sales_orders", ["status : draft, confirmed,","in_progress, closed, cancelled","client, canal, commercial,","conditions, dépôt","départ bloqué tant que l'acompte","avant enlèvement n'est pas payé"], False),
 ("olines", 300, 1320, 300, "sales_order_lines", ["line_state : requested,","reserved, sent_to_warehouse,","partially_shipped, shipped,","backordered, cancelled","gratuité (free_rule_id)","réserve des lots -> stock_reservations"], False),
 ("ship", 640, 1090, 280, "shipments + shipment_lines", ["envois partiels","ligne x lot réellement parti","crée les stock_movements (shipment)"], False),
 ("inv", 960, 1090, 300, "invoices + invoice_lines", ["status : draft, issued,","paid, cancelled","FA- numéroté sans trou","+ invoice_installments"], False),
 ("cn", 960, 1330, 300, "credit_notes + lines", ["avoirs AV-","retour en stock optionnel","(plafond par rôle à venir)"], False),
 ("pay", 1300, 1090, 340, "payments + payment_allocations", ["encaissements","lettrés sur factures / avoirs","invoice_balances (vue) = reste dû"], False),

 ("po", 1720, 1090, 520, "production_orders + lines  (OF)", ["status : draft, sent, done, cancelled","façonnier, nomenclature, lot produit","clôture : consommation des composants","+ entrée du produit fini, même transaction","(stock_movements consumption / production_in)"], False),
 ("im", 1720, 1430, 520, "integration_messages", ["chaque message brut, entrant / sortant","status : received, processed, discrepancy,","error, queued, sent","responsable de l'alerte","-> alimentera logistics_orders (à ajouter)"], False),

 ("pur", 20, 1770, 420, "purchase_orders / receipts", ["commandes fournisseurs,","réceptions (chez nous ou au façonnier)"], True),
 ("logi", 470, 1770, 560, "logistics_orders / reports / stock_snapshots", ["ordre de préparation -> compte rendu (qtés, lots)","rapprochement ligne à ligne, écart bloquant","état de stock quotidien du logisticien"], True),
 ("adapt", 1060, 1770, 360, "partner_adapters", ["traducteur par logisticien","(CSV générique, Le Roy...)"], True),
 ("arch", 1450, 1770, 380, "archived_at  (toutes les fiches)", ["vieux / inactifs archivés,","cachés des saisies, réactivables"], True),
 ("cats2", 1860, 1770, 380, "sous-canaux, IBAN chiffrés", ["DI, PARF, INSTITUT, SPA...","double validation IBAN"], True),
]
REL = [
 ("brands","memberships"),("users","memberships"),("brands","perms"),
 ("parties","products"),("products","boms"),("cats","products"),("supp","products"),("products","cprice"),("boms","bomcost"),
 ("locs","lots"),("lots","mov"),("mov","levels"),("resa","levels"),
 ("quotes","orders"),("orders","olines"),("orders","ship"),("ship","inv"),("inv","cn"),("inv","pay"),
 ("adapt","logi"),
]
