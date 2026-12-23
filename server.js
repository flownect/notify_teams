const { createApp } = require('./app');
const { memoryStore, pgStore } = require('./store');

async function main() {
  const env = process.env;
  const store = env.DATABASE_URL ? pgStore(env.DATABASE_URL) : memoryStore();
  if (!env.DATABASE_URL) {
    console.warn('DATABASE_URL absente : les conversations Teams seront perdues à chaque redémarrage.');
  }
  await store.init();
  const port = env.PORT || 3000;
  createApp({ env, store }).listen(port, () => console.log(`Bot démarré sur le port ${port}`));
}

main().catch((e) => { console.error('Démarrage impossible :', e.message); process.exit(1); });
