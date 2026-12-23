// Prépare les notifications Teams en mode test, sans envoi réel.

const crypto = require('node:crypto');

function logNotif(champs) {
  return {
    id: crypto.randomUUID(),
    date: new Date().toISOString(),
    mode: 'test',
    envoi: 'non_envoye',
    ...champs
  };
}

function ligneEvenement(e) {
  if (e.type === 'carte_deplacee') return `Déplacée de « ${e.ancienStatut} » à « ${e.nouveauStatut} »`;
  if (e.type === 'carte_attribuee') return `Attribuée à ${e.personne}`;
  if (e.type === 'carte_desattribuee') return `N'est plus attribuée à ${e.personne}`;
  if (e.type === 'carte_nouvelle') return `Créée dans « ${e.nouveauStatut} »`;
  if (e.type === 'carte_retiree') return `Retirée de « ${e.ancienStatut} »`;
  if (e.type === 'carte_renommee') return `Renommée de « ${e.ancienTitre} » en « ${e.titre} »`;
  if (e.type === 'conversation_message') return `${e.auteur || 'Quelqu’un'} a écrit : ${e.message}`;
  return e.titre;
}

function messageCarte(events, carte) {
  const titre = carte?.titre || events[0]?.titre || 'Carte';
  const lignes = events.map(ligneEvenement);
  if (lignes.length === 1) return `${titre} : ${lignes[0].charAt(0).toLowerCase()}${lignes[0].slice(1)}`;
  return `${titre}\n- ${lignes.join('\n- ')}`;
}

function destinatairesCarte(events, carte) {
  const ids = new Set(carte?.assigneeIds || []);
  for (const e of events) {
    if (e.personneId) ids.add(e.personneId);
    for (const id of e.personnesIds || []) ids.add(id);
  }
  return [...ids];
}

function notifsCarte(events, carte, noms = {}, emails = {}) {
  if (!events.length) return [];
  const raisons = [...new Set(events.map((e) => e.type))];
  const message = messageCarte(events, carte);
  const destinataires = destinatairesCarte(events, carte);
  const base = {
    raison: raisons.length === 1 ? raisons[0] : 'carte_modifiee',
    raisons,
    carteId: carte?.id || events[0].carteId,
    titre: carte?.titre || events[0].titre,
    message,
    createurId: carte?.createurId || null,
    createur: carte?.createurNom || events.find((e) => e.createur)?.createur || null
  };
  if (!destinataires.length) {
    return [logNotif({ ...base, statut: 'aucun_destinataire', destinataire: null })];
  }
  return destinataires.map((id) => logNotif({
    ...base,
    statut: 'a_notifier',
    destinataireId: id,
    destinataire: noms[id] || id,
    destinataireEmail: emails[id] || null
  }));
}

function notifsDeplacement(event, carte, noms = {}, emails = {}) {
  return notifsCarte([event], carte, noms, emails);
}

function texteBrut(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function mentionsDans(texte, noms = {}) {
  const brut = String(texte || '');
  const trouves = [];
  for (const [id, nom] of Object.entries(noms)) {
    const escaped = nom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`@${escaped}\\b`, 'i').test(brut)) trouves.push({ id, nom });
  }
  return trouves;
}

function notifsMentions({ carte, post, mentions }) {
  return mentions.map((m) => logNotif({
    raison: 'mention_conversation',
    statut: 'a_notifier',
    carteId: carte.id,
    titre: carte.titre,
    message: post.texte,
    auteur: post.auteur || null,
    destinataireId: m.id,
    destinataire: m.nom,
    createurId: carte.createurId || null,
    createur: carte.createurNom || null
  }));
}

function notifReponseTeams({ carteId, titre, auteur, texte }) {
  return logNotif({
    raison: 'reponse_teams',
    statut: 'a_ajouter_conversation',
    carteId,
    titre: titre || carteId,
    message: texte,
    auteur,
    destinataire: null
  });
}

module.exports = { notifsDeplacement, notifsCarte, messageCarte, texteBrut, mentionsDans, notifsMentions, notifReponseTeams };
