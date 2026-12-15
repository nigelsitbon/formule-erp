// Types d'article : libellé, rôle expliqué en une phrase, exemple, réglages par défaut.
export type Kind = 'finished' | 'kit' | 'bulk' | 'raw_material' | 'packaging' | 'marketing' | 'service';

export const KINDS: { id: Kind; label: string; plural: string; short: string; icon: string; what: string; example: string; unit: string; lot: boolean; bom: boolean }[] = [
  { id: 'finished', label: 'Produit fini', plural: 'Produits finis', short: 'PF', icon: 'package', unit: 'u', lot: true, bom: true,
    what: 'Ce que vous vendez à l\'unité. Il a une nomenclature : son vrac et ses articles de conditionnement.', example: 'Crème légère 100 ml' },
  { id: 'kit', label: 'Coffret', plural: 'Coffrets', short: 'CF', icon: 'layout-grid', unit: 'u', lot: true, bom: true,
    what: 'Un ensemble vendu comme un seul article, qui contient d\'autres produits finis. Son coût additionne le leur.', example: 'Coffret Noël rituel hammam' },
  { id: 'bulk', label: 'Vrac', plural: 'Vracs', short: 'VR', icon: 'droplet', unit: 'kg', lot: true, bom: true,
    what: 'La formule fabriquée en cuve, avant remplissage. Elle peut avoir sa propre nomenclature de matières premières.', example: 'Vrac crème légère (kg)' },
  { id: 'raw_material', label: 'Matière première', plural: 'Matières premières', short: 'MP', icon: 'leaf', unit: 'kg', lot: true, bom: false,
    what: 'Un ingrédient acheté pour entrer dans un vrac. Géré au poids, suivi par lot pour la traçabilité.', example: 'Beurre de karité bio' },
  { id: 'packaging', label: 'Conditionnement', plural: 'Conditionnement', short: 'AC', icon: 'shield-check', unit: 'u', lot: false, bom: false,
    what: 'Tout ce qui habille le produit : pot, capot, étui, étiquette, notice, cale. Acheté à l\'unité, souvent au mille.', example: 'Pot verre 50 ml' },
  { id: 'marketing', label: 'Objet marketing', plural: 'Objets marketing', short: 'OM', icon: 'file-text', unit: 'u', lot: false, bom: false,
    what: 'Ce qui accompagne la vente sans être un produit cosmétique : PLV, flyers, catalogues, accessoires offerts.', example: 'Présentoir comptoir' },
  { id: 'service', label: 'Service', plural: 'Services', short: 'SV', icon: 'clock', unit: 'u', lot: false, bom: false,
    what: 'Une prestation sans stock : façon, macération, transport facturé.', example: 'Macération EUCP' },
];
export const KIND_BY_ID = Object.fromEntries(KINDS.map((k) => [k.id, k])) as Record<Kind, (typeof KINDS)[number]>;
export const kindLabel = (k: string) => (KIND_BY_ID as Record<string, { label: string }>)[k]?.label ?? (k === 'component' ? 'Composant' : k);
export const kindTone = (k: string): 'accent' | 'positive' | 'warning' | 'neutral' => (k === 'finished' ? 'accent' : k === 'kit' ? 'positive' : k === 'bulk' ? 'warning' : 'neutral');
