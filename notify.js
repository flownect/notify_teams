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

function notifsDeplacement(event, carte, noms = {}, emails = {}) {
  const destinataires = carte.assigneeIds || [];
  if (!destinataires.length) {
    return [logNotif({
      raison: 'carte_deplacee',
      statut: 'aucun_destinataire',
      carteId: carte.id,
      titre: carte.titre,
      message: `${carte.titre} est passée de « ${event.ancienStatut} » à « ${event.nouveauStatut} »`,
      createurId: carte.createurId || null,
      createur: carte.createurNom || null,
      destinataire: null
    })];
  }
  return destinataires.map((id) => logNotif({
    raison: 'carte_deplacee',
    statut: 'a_notifier',
    carteId: carte.id,
    titre: carte.titre,
    message: `${carte.titre} est passée de « ${event.ancienStatut} » à « ${event.nouveauStatut} »`,
    createurId: carte.createurId || null,
    createur: carte.createurNom || null,
    destinataireId: id,
    destinataire: noms[id] || carte.assigneeNames?.[destinataires.indexOf(id)] || id,
    destinataireEmail: emails[id] || null
  }));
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

module.exports = { notifsDeplacement, texteBrut, mentionsDans, notifsMentions, notifReponseTeams };
