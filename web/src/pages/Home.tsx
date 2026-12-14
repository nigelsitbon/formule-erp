import React from 'react';
import { DataList, PageHeader } from '../design-system/Formule.jsx';
import type { Me } from '../App';

const ROLE: Record<string, string> = {
  direction: 'Direction', commercial: 'Commercial', adv: 'ADV', compta: 'Comptabilité', marketing: 'Marketing',
  supply: 'Supply', appro: 'Approvisionnement', stock: 'Stock', ecommerce: 'E-commerce', reglementaire: 'Réglementaire',
};
export const roleLabel = (r: string) => ROLE[r] ?? r;

export function Home({ me }: { me: Me }) {
  return (
    <div className="app-page">
      <PageHeader title={`Bonjour ${me.user.name.split(' ')[0]}`} description={`Vous êtes connecté à ${me.brand.name}.`} />
      <DataList items={[
        { label: 'Vos rôles', value: me.roles.map(roleLabel).join(', ') },
        { label: 'Pages ouvertes', value: me.menus.filter((m) => m.key !== 'home').map((m) => m.label).join(', ') || 'Aucune' },
      ]} />
    </div>
  );
}
