// Annuaire Planner : ID → prénom + e-mail de notification.

const fs = require('node:fs');
const path = require('node:path');

const FICHIER = path.join(__dirname, 'assignees.json');

function normaliserEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function fusionRoles(a = [], b = []) {
  return [...new Set([...a, ...b].filter(Boolean))].sort();
}

function depuisFichier(brut) {
  if (Array.isArray(brut)) {
    return brut
      .filter((p) => p && p.plannerId)
      .map((p) => ({
        plannerId: String(p.plannerId).trim(),
        prenom: String(p.prenom || '').trim(),
        email: normaliserEmail(p.email),
        roles: Array.isArray(p.roles) ? p.roles : []
      }));
  }
  return Object.entries(brut || {})
    .filter(([id]) => !id.startsWith('_'))
    .map(([plannerId, prenom]) => ({
      plannerId,
      prenom: String(prenom || '').trim(),
      email: '',
      roles: []
    }));
}

function lireFichier() {
  try {
    return depuisFichier(JSON.parse(fs.readFileSync(FICHIER, 'utf8')));
  } catch {
    return [];
  }
}

function ecrireFichier(personnes) {
  const propre = [...personnes]
    .sort((a, b) => String(a.prenom || a.plannerId).localeCompare(String(b.prenom || b.plannerId), 'fr'))
    .map((p) => ({
      plannerId: p.plannerId,
      prenom: p.prenom || '',
      email: p.email || '',
      roles: p.roles || []
    }));
  fs.writeFileSync(FICHIER, `${JSON.stringify(propre, null, 2)}\n`, 'utf8');
}

function createAnnuaire({ store, env = {} }) {
  async function init() {
    const existants = await store.listerPersonnes();
    if (existants.length) return existants;
    const seed = lireFichier();
    if (env.MS_PLANNER_ASSIGNEES) {
      try {
        for (const p of depuisFichier(JSON.parse(env.MS_PLANNER_ASSIGNEES))) {
          const deja = seed.find((x) => x.plannerId === p.plannerId);
          if (deja) {
            if (p.prenom) deja.prenom = p.prenom;
            if (p.email) deja.email = p.email;
          } else seed.push(p);
        }
      } catch { /* JSON invalide */ }
    }
    for (const p of seed) await store.enregistrerPersonne(p);
    return store.listerPersonnes();
  }

  async function liste() {
    return store.listerPersonnes();
  }

  async function noms() {
    const map = {};
    for (const p of await liste()) {
      if (p.prenom) map[p.plannerId] = p.prenom;
    }
    return map;
  }

  async function emails() {
    const map = {};
    for (const p of await liste()) {
      if (p.email) map[p.plannerId] = p.email;
    }
    return map;
  }

  async function enregistrer(saisie) {
    const plannerId = String(saisie.plannerId || '').trim();
    if (!plannerId) {
      const err = new Error('ID Planner requis');
      err.status = 400;
      throw err;
    }
    const actuel = (await liste()).find((p) => p.plannerId === plannerId) || { plannerId, roles: [] };
    const personne = {
      plannerId,
      prenom: saisie.prenom != null ? String(saisie.prenom).trim() : (actuel.prenom || ''),
      email: saisie.email != null ? normaliserEmail(saisie.email) : (actuel.email || ''),
      roles: fusionRoles(actuel.roles, saisie.roles || [])
    };
    if (personne.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personne.email)) {
      const err = new Error('E-mail invalide');
      err.status = 400;
      throw err;
    }
    await store.enregistrerPersonne(personne);
    try { ecrireFichier(await liste()); } catch { /* Railway peut être en lecture seule */ }
    return personne;
  }

  async function decouvrir(cartes) {
    const connus = new Map((await liste()).map((p) => [p.plannerId, p]));
    for (const carte of Object.values(cartes || {})) {
      for (const id of carte.assigneeIds || []) {
        const actuel = connus.get(id) || { plannerId: id, prenom: '', email: '', roles: [] };
        actuel.roles = fusionRoles(actuel.roles, ['assigne']);
        connus.set(id, actuel);
      }
      if (carte.createurId) {
        const actuel = connus.get(carte.createurId) || { plannerId: carte.createurId, prenom: '', email: '', roles: [] };
        actuel.roles = fusionRoles(actuel.roles, ['createur']);
        connus.set(carte.createurId, actuel);
      }
    }
    const avant = JSON.stringify(await liste());
    for (const p of connus.values()) await store.enregistrerPersonne(p);
    const apres = await liste();
    if (JSON.stringify(apres) !== avant) {
      try { ecrireFichier(apres); } catch { /* ignore */ }
    }
  }

  async function supprimer(plannerId) {
    await store.supprimerPersonne(plannerId);
    try { ecrireFichier(await liste()); } catch { /* ignore */ }
  }

  return { init, liste, noms, emails, enregistrer, decouvrir, supprimer };
}

module.exports = { createAnnuaire, lireFichier, depuisFichier };
