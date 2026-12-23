// Table des conversations Teams (e-mail <-> conversation) et anti-doublons.

function memoryStore() {
  const contacts = new Map();
  const envois = new Set();
  return {
    type: 'memoire',
    async init() {},
    async enregistrer(c) { contacts.set(c.email, c); },
    async trouver(email) { return contacts.get(email) || null; },
    async supprimer(conversationId) {
      for (const [email, c] of contacts) if (c.conversationId === conversationId) contacts.delete(email);
    },
    // true si cet envoi n'a jamais été fait
    async reserver(evenementId, email) {
      const cle = JSON.stringify([evenementId, email]);
      if (envois.has(cle)) return false;
      envois.add(cle);
      return true;
    },
    async liberer(evenementId, email) { envois.delete(JSON.stringify([evenementId, email])); }
  };
}

function pgStore(connectionString) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString });
  pool.on('error', (e) => console.error('PostgreSQL :', e.message));
  return {
    type: 'postgresql',
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS teams_contacts (
          email TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          service_url TEXT NOT NULL,
          maj TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS teams_envois (
          evenement_id TEXT NOT NULL,
          email TEXT NOT NULL,
          cree TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (evenement_id, email)
        );`);
    },
    async enregistrer({ email, conversationId, serviceUrl }) {
      await pool.query(
        `INSERT INTO teams_contacts (email, conversation_id, service_url) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO UPDATE SET conversation_id = $2, service_url = $3, maj = now()`,
        [email, conversationId, serviceUrl]);
    },
    async trouver(email) {
      const { rows } = await pool.query(
        `SELECT email, conversation_id AS "conversationId", service_url AS "serviceUrl"
         FROM teams_contacts WHERE email = $1`, [email]);
      return rows[0] || null;
    },
    async supprimer(conversationId) {
      await pool.query('DELETE FROM teams_contacts WHERE conversation_id = $1', [conversationId]);
    },
    async reserver(evenementId, email) {
      const { rowCount } = await pool.query(
        'INSERT INTO teams_envois (evenement_id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [evenementId, email]);
      return rowCount === 1;
    },
    async liberer(evenementId, email) {
      await pool.query('DELETE FROM teams_envois WHERE evenement_id = $1 AND email = $2', [evenementId, email]);
    }
  };
}

module.exports = { memoryStore, pgStore };
