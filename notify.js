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

function personnesNotif(ids, noms = {}, emails = {}) {
  return ids.map((id) => ({
    id,
    nom: noms[id] || id,
    email: emails[id] || null
  }));
}

function notifsCarte(events, carte, noms = {}, emails = {}) {
  if (!events.length) return [];
  const raisons = [...new Set(events.map((e) => e.type))];
  const actions = events.map(ligneEvenement);
  const ids = destinatairesCarte(events, carte);
  const destinataires = personnesNotif(ids, noms, emails);
  return [logNotif({
    raison: raisons.length === 1 ? raisons[0] : 'carte_modifiee',
    raisons,
    carteId: carte?.id || events[0].carteId,
    titre: carte?.titre || events[0].titre,
    actions,
    message: actions.join(' · '),
    createurId: carte?.createurId || null,
    createur: noms[carte?.createurId] || carte?.createurNom || events.find((e) => e.createur)?.createur || null,
    destinataires,
    destinataire: destinataires.map((d) => d.nom).join(', ') || null,
    statut: destinataires.length ? 'a_notifier' : 'aucun_destinataire'
  })];
}

function notifsDeplacement(event, carte, noms = {}, emails = {}) {
  return notifsCarte([{ ...event, type: event.type || 'carte_deplacee' }], carte, noms, emails);
}

function ticketCommentaire({ carte, post }) {
  return logNotif({
    raison: 'conversation_message',
    statut: 'a_notifier',
    carteId: carte.id,
    titre: carte.titre,
    actions: [],
    commentaire: {
      auteur: post.auteur || 'Quelqu’un',
      message: post.texte || ''
    },
    message: post.texte || '',
    auteur: post.auteur || null,
    createurId: carte.createurId || null,
    createur: carte.createurNom || null,
    destinataires: [],
    destinataire: null
  });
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
    .replace(/\s*Répondre dans le Planificateur Microsoft[\s\S]*$/i, '')
    .replace(/\s*Vous pouvez également répondre à ce courrier[\s\S]*$/i, '')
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

module.exports = { notifsDeplacement, notifsCarte, messageCarte, ticketCommentaire, texteBrut, mentionsDans, notifsMentions, notifReponseTeams };
