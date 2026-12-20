// Données fictives pour voir le parcours commande → expédition → facture à chaque étape.
// Crée la marque « Maison Démo » (connexion : demo@formule.test / demo-formule-2027) et cinq commandes :
//   CD-000001 export, bloquée en attente d'acompte          CD-000002 export, acompte reçu, BL à préparer au dépôt
//   CD-000003 France, partie avec un écart, facturée          CD-000004 France, soldée et payée
//   CD-000005 devis à confirmer
// et trois commandes fournisseurs : CF-000001 reçue en partie chez le façonnier, CF-000002 en retard, CF-000003 brouillon.
// Usage : DATABASE_URL=... npm run demo   (base de démonstration ou locale, jamais celle d'une vraie marque)
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { databaseUrl } from '../src/config.js';

process.env.SIGNUP_OPEN = 'true';
const url = databaseUrl();
await migrate(url);
getPool(url);
const app = buildApp({ jwtSecret: process.env.JWT_SECRET ?? 'demo-secret-local-uniquement-123' });

const signup = await app.inject({ method: 'POST', url: '/signup', payload: {
  brandName: 'Maison Démo', slug: 'maison-demo', name: 'Camille Démo', email: 'demo@formule.test', password: 'demo-formule-2027' } });
if (signup.statusCode !== 201) {
  console.error(`La marque de démonstration existe déjà ou l'inscription a échoué : ${signup.body}`);
  await app.close(); await closePool(); process.exit(1);
}
const token = signup.json().token as string;
async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) {
  const r = await app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${token}` } });
  if (r.statusCode >= 300) throw new Error(`${method} ${path} : ${r.body}`);
  return r.body ? r.json() : null;
}

await call('PUT', '/settings/brand', { company: {
  legalName: 'Maison Démo SAS', legalForm: 'SAS au capital de 10 000 €', address: '12 rue des Lilas\n75011 Paris',
  siren: '000000000', rcs: 'RCS Paris 000 000 000', vatNumber: 'FR00000000000', iban: 'FR76 0000 0000 0000 0000 0000 000', bic: 'DEMOFRPP',
  email: 'compta@maison-demo.test', phone: '01 00 00 00 00' } });

await call('POST', '/parties', { code: 'OASIS', name: 'Oasis Distribution LLC', roles: ['distributor'], country: 'AE', channelCode: 'EXPORT',
  paymentTerm: 'AC30', billingAddress: 'PO Box 0000\nDubaï, Émirats arabes unis', shippingAddress: 'Entrepôt Jebel Ali, lot 00\nDubaï, Émirats arabes unis' });
await call('POST', '/parties', { code: 'NORDIC', name: 'Nordic Beauty AB', roles: ['distributor'], country: 'SE', channelCode: 'EXPORT',
  paymentTerm: 'AE100', vatNumber: 'SE000000000001', billingAddress: 'Storgatan 1\n111 00 Stockholm, Suède' });
await call('POST', '/parties', { code: 'SPA-LUMIERE', name: 'Spa Lumière', roles: ['customer'], country: 'FR', paymentTerm: '30J',
  billingAddress: '3 quai Rambaud\n69002 Lyon' });
await call('POST', '/parties', { code: 'INSTITUT-ROSE', name: 'Institut Rose', roles: ['customer'], country: 'FR', paymentTerm: '45FM',
  billingAddress: '8 place du Marché\n33000 Bordeaux', shippingAddress: 'Institut Rose — livraisons\n10 rue Neuve\n33000 Bordeaux' });

const products: [string, string, number, number][] = [
  ['PF-00001', 'Savon noir à l’eucalyptus 200 g', 13, 7.8],
  ['PF-00002', 'Rhassoul pur 250 g', 11.5, 6.9],
  ['PF-00003', 'Huile d’argan 30 ml', 19, 11.4],
  ['PF-00004', 'Crème légère rose 50 ml', 24, 14.4],
];
for (const [sku, name, fr, ex] of products) {
  await call('POST', '/products', { sku, name, kind: 'finished' });
  await call('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: sku, unitPrice: fr });
  await call('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: sku, unitPrice: ex });
  await call('POST', '/stock/adjustments', { sku, locationCode: 'DEPOT', qty: 300, lotCode: `${sku.slice(-2)}A26`, reason: 'stock de démonstration' });
  await call('POST', '/stock/adjustments', { sku, locationCode: 'DEPOT', qty: 120, lotCode: `${sku.slice(-2)}B26`, reason: 'stock de démonstration' });
}

// 1. Export bloquée : acompte de 30 % pas encore reçu.
await call('POST', '/orders', { customer: 'OASIS', externalRef: 'PO-2026-118', lines: [{ sku: 'PF-00001', qty: 240 }, { sku: 'PF-00003', qty: 120 }] });
await call('POST', '/orders/CD-000001/confirm');
// 2. Export payée d'avance : BL parti au dépôt, en attente de confirmation.
await call('POST', '/orders', { customer: 'NORDIC', externalRef: 'NB-4471', lines: [{ sku: 'PF-00002', qty: 96 }, { sku: 'PF-00004', qty: 48 }] });
await call('POST', '/orders/CD-000002/confirm');
const o2 = await call('GET', '/orders/CD-000002');
await call('POST', '/orders/CD-000002/deposits', { amount: o2.deposit.required, method: 'virement', bankRef: 'SEPA-NB-4471' });
await call('POST', '/orders/CD-000002/shipments', { carrier: 'DB Schenker' });
// 3. France : partie avec un carton abîmé, facturée, reliquat en attente.
await call('POST', '/orders', { customer: 'SPA-LUMIERE', lines: [{ sku: 'PF-00001', qty: 36 }, { sku: 'PF-00003', qty: 12 }, { sku: 'PF-00004', qty: 6 }] });
await call('POST', '/orders/CD-000003/confirm');
await call('POST', '/orders/CD-000003/shipments', { carrier: 'Colissimo' });
await call('POST', '/shipments/BL-000002/confirm', { tracking: '6A00000000000', lines: [
  { sku: 'PF-00001', qty: 36 }, { sku: 'PF-00003', qty: 10, reason: 'Deux flacons cassés au colisage' }, { sku: 'PF-00004', qty: 6 }] });
await call('POST', '/orders/CD-000003/invoice');
await call('POST', '/invoices/FA-000001/payments', { amount: 200, method: 'virement' });
// 4. France : partie entière, facturée, payée.
await call('POST', '/orders', { customer: 'INSTITUT-ROSE', externalRef: 'Bon 2207', lines: [{ sku: 'PF-00002', qty: 24 }, { sku: 'PF-00004', qty: 12 }] });
await call('POST', '/orders/CD-000004/confirm');
await call('POST', '/orders/CD-000004/ship', { carrier: 'Colissimo', tracking: '6A00000000001' });
const f2 = await call('POST', '/orders/CD-000004/invoice');
await call('POST', `/invoices/${f2.number}/payments`, { amount: f2.balance, method: 'virement' });
// 5. Devis.
await call('POST', '/orders', { customer: 'INSTITUT-ROSE', lines: [{ sku: 'PF-00001', qty: 12 }, { sku: 'PF-00002', qty: 6 }] });

// Achats : fournisseurs de composants, un façonnier qui reçoit directement, trois commandes à des étapes différentes.
await call('POST', '/parties', { code: 'VERRERIE', name: 'Verrerie Démo', roles: ['vendor'], country: 'FR', billingAddress: '1 route du Verre\n59000 Lille' });
await call('POST', '/parties', { code: 'COOP-ARGAN', name: 'Coopérative Démo', roles: ['vendor'], country: 'MA' });
await call('POST', '/parties', { code: 'FACONNIER', name: 'Façonnier Démo', roles: ['subcontractor'], country: 'FR' });
await call('POST', '/locations', { code: 'FAC-DEMO', name: 'Chez Façonnier Démo', kind: 'subcontractor', partyCode: 'FACONNIER' });
await call('POST', '/products', { sku: 'AC-00001', name: 'Pot verre 50 ml', kind: 'packaging' });
await call('POST', '/products', { sku: 'AC-00002', name: 'Couvercle bois 50 ml', kind: 'packaging' });
await call('POST', '/products', { sku: 'MP-00001', name: 'Huile d’argan vierge (kg)', kind: 'raw_material' });
await call('POST', '/products/AC-00001/suppliers', { vendorCode: 'VERRERIE', vendorRef: 'VD-50', unitPrice: 0.32, moq: 5000, breaks: [{ minQty: 10000, unitPrice: 0.27 }] });
await call('POST', '/products/AC-00002/suppliers', { vendorCode: 'VERRERIE', vendorRef: 'VD-CB50', unitPrice: 0.45, moq: 2000 });
await call('POST', '/products/MP-00001/suppliers', { vendorCode: 'COOP-ARGAN', vendorRef: 'ARG-V', unitPrice: 21 });
// Livrée en partie chez le façonnier, avec des pots refusés.
await call('POST', '/purchase-orders', { vendor: 'VERRERIE', location: 'FAC-DEMO', expectedOn: '2027-01-10', lines: [{ sku: 'AC-00001', qty: 12000 }, { sku: 'AC-00002', qty: 12000 }] });
await call('POST', '/purchase-orders/CF-000001/send', { vendorRef: 'CONF-8812' });
await call('POST', '/purchase-orders/CF-000001/receipts', { deliveryNote: 'BL-VD-301', lines: [
  { sku: 'AC-00001', qty: 7500, refused: 300, refusedReason: 'Pots rayés' }, { sku: 'AC-00002', qty: 12000 }] });
// Envoyée, en attente (en retard).
await call('POST', '/purchase-orders', { vendor: 'COOP-ARGAN', expectedOn: '2026-12-10', lines: [{ sku: 'MP-00001', qty: 80 }] });
await call('POST', '/purchase-orders/CF-000002/send');
// Brouillon.
await call('POST', '/purchase-orders', { vendor: 'VERRERIE', lines: [{ sku: 'AC-00001', qty: 6000 }] });
// 6. Facture d'acompte sur la commande export bloquée (le client en a besoin pour payer), et une condition de paiement maison.
await call('POST', '/orders/CD-000001/deposit-invoice', {});
await call('POST', '/payment-terms', { code: 'AC40', label: '40 % avant enlèvement, solde à 60 jours fin de mois', installments: [
  { percent: 40, beforeShipment: true }, { percent: 60, days: 60, basis: 'end_of_month' }] });

const SKUS = products.map((p) => p[0] as string);
// 7. Logisticien : le dépôt branché sur le traducteur Le Roy (fichiers déposés à la main), le dépôt choisit ses lots.
//    BL-000001 part au dépôt ; un compte rendu arrive avec une ligne pour un BL inconnu ; un état de stock montre deux écarts.
await call('PUT', '/logistics/connectors/DEPOT', { adapter: 'leroy', transport: 'manual', lotPolicy: 'depot' });
await call('PUT', '/logistics/connectors/DEPOT/item-codes', { codes: [{ sku: SKUS[0]!, code: 'LR-00117' }] });
await call('POST', '/logistics/connectors/DEPOT/push');
await call('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABPRP321.csv', content:
  'Commande;Ligne;Reference client;Ref Lot;Qte préparée;Date\nEX26099999;1-001;' + SKUS[1] + ';26.0175;12;20261215\n' });
const levels: { sku: string; location: string; lot: string | null; qty: string }[] = await call('GET', '/stock?location=DEPOT');
const snap = levels.map((l, i) => `2026-12-19;${l.sku};${l.lot ?? ''};${Number(l.qty) - (i === 0 ? 6 : i === 2 ? -2 : 0)}`);
await call('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABSTK20261219.csv', content: [...snap, '2026-12-19;AR009999;Z1;4'].join('\n') + '\n' });

console.log('Marque « Maison Démo » prête. Connexion : demo@formule.test / demo-formule-2027');
await app.close();
await closePool();
