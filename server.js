const { createApp } = require('./app');
const { memoryStore, pgStore } = require('./store');
const { createPlanner, manquantes } = require('./planner');
const { createWatch } = require('./watch');
const { createAnnuaire } = require('./personnes');

async function main() {
  const env = process.env;
  const store = env.DATABASE_URL ? pgStore(env.DATABASE_URL) : memoryStore();
  if (!env.DATABASE_URL) {
    console.warn('DATABASE_URL absente : conversations Teams et événements Planner seront perdus à chaque redémarrage.');
  }
  await store.init();
  const annuaire = createAnnuaire({ store, env });
  await annuaire.init();

  let watch = null;
  if (!manquantes(env).length) {
    watch = createWatch({ planner: createPlanner({ env, annuaire }), store, env, annuaire });
    watch.start();
  } else {
    console.warn('Planner non configuré :', manquantes(env).join(', '));
  }

  const port = env.PORT || 3000;
  createApp({ env, store, watch, annuaire }).listen(port, () => console.log(`Bot démarré sur le port ${port}`));
}

main().catch((e) => { console.error('Démarrage impossible :', e.message); process.exit(1); });
