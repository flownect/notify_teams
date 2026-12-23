// Table des conversations Teams (e-mail <-> conversation) et anti-doublons.

function memoryStore() {
  const contacts = new Map();
  const envois = new Set();
  let snapshot = null;
  const evenements = [];
  const notifs = [];
  let fils = null;
  const personnes = new Map();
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
    async liberer(evenementId, email) { envois.delete(JSON.stringify([evenementId, email])); },
    async lireSnapshot() { return snapshot; },
    async ecrireSnapshot(cartes) { snapshot = cartes; },
    async ajouterEvenement(e) {
      evenements.unshift(e);
      if (evenements.length > 300) evenements.length = 300;
    },
    async listerEvenements() { return evenements.slice(); },
    async ajouterNotif(n) {
      notifs.unshift(n);
      if (notifs.length > 300) notifs.length = 300;
    },
    async listerNotifs() { return notifs.slice(); },
    async lireFils() { return fils; },
    async ecrireFils(valeur) { fils = valeur; },
    async listerPersonnes() {
      return [...personnes.values()].sort((a, b) => String(a.prenom || a.plannerId).localeCompare(String(b.prenom || b.plannerId), 'fr'));
    },
    async enregistrerPersonne(p) { personnes.set(p.plannerId, { ...p, roles: [...(p.roles || [])] }); },
    async supprimerPersonne(plannerId) { personnes.delete(plannerId); }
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
        );
        CREATE TABLE IF NOT EXISTS planner_snapshot (
          task_id TEXT PRIMARY KEY,
          payload JSONB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS planner_events (
          id TEXT PRIMARY KEY,
          payload JSONB NOT NULL,
          cree TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS planner_notifs (
          id TEXT PRIMARY KEY,
          payload JSONB NOT NULL,
          cree TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS planner_fils (
          thread_id TEXT PRIMARY KEY,
          post_ids JSONB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS planner_personnes (
          planner_id TEXT PRIMARY KEY,
          prenom TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          roles JSONB NOT NULL DEFAULT '[]',
          maj TIMESTAMPTZ NOT NULL DEFAULT now()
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
    },
    async lireSnapshot() {
      const { rows } = await pool.query('SELECT payload FROM planner_snapshot');
      if (!rows.length) return null;
      const cartes = {};
      for (const row of rows) cartes[row.payload.id] = row.payload;
      return cartes;
    },
    async ecrireSnapshot(cartes) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM planner_snapshot');
        for (const carte of Object.values(cartes)) {
          await client.query('INSERT INTO planner_snapshot (task_id, payload) VALUES ($1, $2)', [carte.id, carte]);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    async ajouterEvenement(e) {
      await pool.query('INSERT INTO planner_events (id, payload) VALUES ($1, $2)', [e.id, e]);
      await pool.query(`
        DELETE FROM planner_events WHERE id IN (
          SELECT id FROM planner_events ORDER BY cree DESC OFFSET 300
        )`);
    },
    async listerEvenements() {
      const { rows } = await pool.query('SELECT payload FROM planner_events ORDER BY cree DESC LIMIT 300');
      return rows.map((r) => r.payload);
    },
    async ajouterNotif(n) {
      await pool.query('INSERT INTO planner_notifs (id, payload) VALUES ($1, $2)', [n.id, n]);
      await pool.query(`
        DELETE FROM planner_notifs WHERE id IN (
          SELECT id FROM planner_notifs ORDER BY cree DESC OFFSET 300
        )`);
    },
    async listerNotifs() {
      const { rows } = await pool.query('SELECT payload FROM planner_notifs ORDER BY cree DESC LIMIT 300');
      return rows.map((r) => r.payload);
    },
    async lireFils() {
      const { rows } = await pool.query('SELECT thread_id, post_ids FROM planner_fils');
      if (!rows.length) return null;
      const fils = {};
      for (const row of rows) fils[row.thread_id] = row.post_ids;
      return fils;
    },
    async ecrireFils(fils) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM planner_fils');
        for (const [threadId, postIds] of Object.entries(fils || {})) {
          await client.query('INSERT INTO planner_fils (thread_id, post_ids) VALUES ($1, $2)', [threadId, JSON.stringify(postIds)]);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    async listerPersonnes() {
      const { rows } = await pool.query(
        'SELECT planner_id AS "plannerId", prenom, email, roles FROM planner_personnes ORDER BY COALESCE(NULLIF(prenom, \'\'), planner_id)'
      );
      return rows.map((r) => ({ ...r, roles: r.roles || [] }));
    },
    async enregistrerPersonne(p) {
      await pool.query(
        `INSERT INTO planner_personnes (planner_id, prenom, email, roles, maj)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (planner_id) DO UPDATE SET prenom = $2, email = $3, roles = $4, maj = now()`,
        [p.plannerId, p.prenom || '', p.email || '', JSON.stringify(p.roles || [])]
      );
    },
    async supprimerPersonne(plannerId) {
      await pool.query('DELETE FROM planner_personnes WHERE planner_id = $1', [plannerId]);
    }
  };
}

module.exports = { memoryStore, pgStore };
