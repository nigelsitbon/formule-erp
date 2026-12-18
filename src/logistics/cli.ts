// Passage planifié des connecteurs logisticiens (toutes marques).
//
//   node dist/logistics/cli.js
//
// Sur Scalingo : tâche planifiée déclarée dans cron.json (toutes les 10 minutes, le minimum chez Scalingo). Chaque connecteur ne passe
// que si son intervalle (every_minutes) est écoulé depuis son dernier passage.
import { closePool } from '../db/pool.js';
import { runDueConnectors } from './engine.js';

async function main() {
  const runs = await runDueConnectors();
  for (const r of runs) {
    const line = `${r.location_id} : ${r.sent.length} envoyé(s), ${r.received.length} reçu(s)${r.errors.length ? `, erreurs : ${r.errors.join(' | ')}` : ''}`;
    (r.errors.length ? console.error : console.log)(line);
  }
  if (!runs.length) console.log('Aucun connecteur à lancer');
}

main().then(() => closePool()).catch(async (e) => {
  console.error(e);
  await closePool();
  process.exit(1);
});
