import { defineConfig } from 'vitest/config';

// Les fichiers de test partagent une base et la remettent à zéro : on les exécute l'un après l'autre.
// L'inscription libre est ouverte dans les tests (fermée par défaut en production).
export default defineConfig({ test: { fileParallelism: false, env: { SIGNUP_OPEN: 'true' } } });
