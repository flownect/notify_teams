// Compare deux lectures Planner et produit les événements de déplacement / attribution.

const crypto = require('node:crypto');
const { notifsCarte, ticketCommentaire, texteBrut, mentionsDans, notifsMentions, notifReponseTeams } = require('./notify');

function memeListe(a = [], b = []) {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function evenement(type, carte, extra) {
  return {
    id: crypto.randomUUID(),
    type,
    date: new Date().toISOString(),
    carteId: carte.id,
    titre: carte.titre,
    ...extra
  };
}

function diffCartes(avant, apres, noms = {}) {
  const events = [];
  const nom = (id) => noms[id] || id;

  for (const carte of Object.values(apres)) {
    const prec = avant[carte.id];
    if (!prec) {
      events.push(evenement('carte_nouvelle', carte, {
        nouveauStatut: carte.bucketName,
        personnes: carte.assigneeNames,
        personnesIds: carte.assigneeIds,
        createur: carte.createurNom
      }));
      for (const id of carte.assigneeIds) {
        events.push(evenement('carte_attribuee', carte, {
          nouveauStatut: carte.bucketName,
          personneId: id,
          personne: nom(id)
        }));
      }
      continue;
    }
    if (prec.bucketId !== carte.bucketId) {
      events.push(evenement('carte_deplacee', carte, {
        ancienStatut: prec.bucketName,
        nouveauStatut: carte.bucketName,
        personnes: carte.assigneeNames,
        personnesIds: carte.assigneeIds,
        createur: carte.createurNom
      }));
    }
    const avantIds = new Set(prec.assigneeIds || []);
    const apresIds = new Set(carte.assigneeIds || []);
    for (const id of carte.assigneeIds) {
      if (!avantIds.has(id)) {
        events.push(evenement('carte_attribuee', carte, {
          nouveauStatut: carte.bucketName,
          personneId: id,
          personne: nom(id)
        }));
      }
    }
    for (const id of prec.assigneeIds || []) {
      if (!apresIds.has(id)) {
        events.push(evenement('carte_desattribuee', carte, {
          nouveauStatut: carte.bucketName,
          personneId: id,
          personne: nom(id)
        }));
      }
    }
    if (prec.titre !== carte.titre && prec.bucketId === carte.bucketId && memeListe(prec.assigneeIds, carte.assigneeIds)) {
      events.push(evenement('carte_renommee', carte, {
        ancienTitre: prec.titre,
        nouveauStatut: carte.bucketName
      }));
    }
  }

  for (const prec of Object.values(avant)) {
    if (!apres[prec.id]) {
      events.push(evenement('carte_retiree', prec, {
        ancienStatut: prec.bucketName,
        personnes: prec.assigneeNames,
        personnesIds: prec.assigneeIds
      }));
    }
  }

  return events;
}

const FUSEAU = 'Europe/Paris';
const HEURE_DEBUT = 9;
const HEURE_FIN = 18;

function partiesParis(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: FUSEAU,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return {
    heure: Number(parts.hour),
    minute: Number(parts.minute),
    seconde: Number(parts.second)
  };
}

function dansFenetre(date = new Date()) {
  const { heure } = partiesParis(date);
  return heure >= HEURE_DEBUT && heure <= HEURE_FIN;
}

function prochainPassage(now = new Date()) {
  for (let i = 1; i <= 24 * 60; i += 1) {
    const candidat = new Date(now.getTime() + i * 60 * 1000);
    const p = partiesParis(candidat);
    if (p.minute === 0 && p.heure >= HEURE_DEBUT && p.heure <= HEURE_FIN) {
      return new Date(candidat.getTime() - p.seconde * 1000);
    }
  }
  return new Date(now.getTime() + 60 * 60 * 1000);
}

function createWatch({ planner, store, env, log = console, annuaire = null }) {
  let dernier = {
    ok: false, at: null, erreur: null, cartes: 0, premier: true,
    conversations: 'inconnu',
    conversationErreur: null,
    chats: 'inconnu',
    prochaineLecture: null,
    fenetre: '9h-18h'
  };
  let enCours = null;
  let dernieresCartes = {};

  async function journaliserConversation(carte, post) {
    const texte = post.texte || texteBrut(post.html);
    const event = evenement('conversation_message', carte, {
      auteur: post.auteur || null,
      message: texte,
      postId: post.id || null,
      nouveauStatut: carte.bucketName
    });
    await store.ajouterEvenement(event);
    await store.ajouterNotif(ticketCommentaire({ carte, post: { ...post, texte } }));
    log.log(`Planner conversation_message : ${carte.titre}`);
    const noms = typeof planner.noms === 'function' ? await planner.noms() : {};
    const mentions = mentionsDans(texte, noms);
    for (const n of notifsMentions({ carte, post: { ...post, texte }, mentions })) {
      await store.ajouterNotif(n);
      log.log(`Notif test mention → ${n.destinataire} : ${carte.titre}`);
    }
  }

  async function suivreConversations(cartes, snapshotAvant, premier) {
    const journaliserNouveauxFils = async () => {
      if (premier || !snapshotAvant) return;
      for (const carte of Object.values(cartes)) {
        const prec = snapshotAvant[carte.id];
        if (carte.conversationThreadId && carte.conversationThreadId !== prec?.conversationThreadId) {
          await journaliserConversation(carte, {
            auteur: null,
            texte: 'Conversation de tâche démarrée'
          });
        }
      }
    };
    if (!planner.lirePosts) {
      await journaliserNouveauxFils();
      return 'indisponible';
    }
    const avant = await store.lireFils();
    const fils = { ...(avant || {}) };
    const ignorerHistorique = premier && !avant;
    let lues = 0;
    let derniereErreur = null;
    for (const carte of Object.values(cartes)) {
      if (!carte.conversationThreadId) continue;
      try {
        const posts = await planner.lirePosts(carte.conversationThreadId);
        const ids = posts.map((p) => p.id);
        fils[carte.conversationThreadId] = ids;
        lues += 1;
        if (ignorerHistorique) continue;
        const connus = new Set(avant?.[carte.conversationThreadId] || []);
        for (const post of posts) {
          if (connus.has(post.id)) continue;
          await journaliserConversation(carte, post);
        }
      } catch (e) {
        if (e.status === 403) {
          await journaliserNouveauxFils();
          dernier.conversationErreur = e.message;
          log.log('Conversations de tâche inaccessibles : Group-Conversation.Read.All manquant');
          return 'interdit';
        }
        derniereErreur = e.message;
        log.error('Conversations Planner :', e.message);
      }
    }
    if (lues) await store.ecrireFils(fils);
    dernier.conversationErreur = derniereErreur;
    if (lues) return derniereErreur ? 'partiel' : 'ok';
    return derniereErreur ? 'erreur' : 'ok';
  }

  async function suivreChats(cartes, premier) {
    if (!planner.lireMessages) return 'indisponible';
    const avant = await store.lireFils();
    const fils = { ...(avant || {}) };
    const noms = typeof planner.noms === 'function' ? await planner.noms() : {};
    let lues = 0;
    try {
      for (const carte of Object.values(cartes)) {
        let messages;
        try {
          messages = await planner.lireMessages(carte.id);
        } catch (e) {
          if (e.status === 404) continue;
          throw e;
        }
        const cle = `chat:${carte.id}`;
        const connus = new Set(avant?.[cle] || []);
        fils[cle] = messages.map((m) => m.id);
        lues += 1;
        for (const message of messages) {
          if (connus.has(message.id)) continue;
          await journaliserConversation(carte, {
            ...message,
            auteur: noms[message.auteurId] || message.auteur,
            texte: texteBrut(message.html)
          });
        }
      }
      if (lues) await store.ecrireFils(fils);
      return 'ok';
    } catch (e) {
      if (e.status === 403 || e.status === 401) {
        dernier.conversationErreur = e.message;
        log.log('Chat de tâche inaccessible avec les droits application');
        return 'interdit';
      }
      dernier.conversationErreur = e.message;
      log.error('Chat Planner :', e.message);
      return 'erreur';
    }
  }

  async function sync() {
    if (enCours) return enCours;
    enCours = (async () => {
      try {
        const cartes = await planner.lirePlan();
        dernieresCartes = cartes;
        if (annuaire) await annuaire.decouvrir(cartes);
        const noms = typeof planner.noms === 'function' ? await planner.noms() : {};
        const emails = annuaire ? await annuaire.emails() : {};
        const avant = await store.lireSnapshot();
        const premier = !avant;
        const events = premier ? [] : diffCartes(avant, cartes, noms);
        const lot = new Date().toISOString();
        const parCarte = new Map();
        for (const e of events) {
          e.lot = lot;
          await store.ajouterEvenement(e);
          log.log(`Planner ${e.type} : ${e.titre}`);
          if (!parCarte.has(e.carteId)) parCarte.set(e.carteId, []);
          parCarte.get(e.carteId).push(e);
        }
        for (const [carteId, evs] of parCarte) {
          const carte = cartes[carteId] || avant?.[carteId] || { id: carteId, titre: evs[0].titre, assigneeIds: [] };
          for (const n of notifsCarte(evs, carte, noms, emails)) {
            await store.ajouterNotif(n);
            log.log(`Notif test → ${n.destinataire || 'aucun'} : ${n.message}`);
          }
        }
        const conversations = await suivreConversations(cartes, avant, premier);
        const chats = await suivreChats(cartes, premier);
        await store.ecrireSnapshot(cartes);
        dernier = {
          ok: true,
          at: new Date().toISOString(),
          erreur: null,
          cartes: Object.keys(cartes).length,
          premier,
          nouveaux: events.length,
          conversations,
          chats,
          conversationErreur: dernier.conversationErreur || null
        };
        if (premier) log.log(`Planner : premier instantané, ${dernier.cartes} cartes, aucun événement.`);
        return dernier;
      } catch (e) {
        dernier = { ...dernier, ok: false, at: new Date().toISOString(), erreur: e.message };
        log.error('Planner sync :', e.message);
        return dernier;
      } finally {
        enCours = null;
      }
    })();
    return enCours;
  }

  async function journaliserReponseTeams({ carteId, auteur, texte }) {
    const carte = dernieresCartes[carteId] || (await store.lireSnapshot() || {})[carteId] || { id: carteId, titre: carteId };
    const n = notifReponseTeams({ carteId, titre: carte.titre, auteur, texte });
    await store.ajouterNotif(n);
    log.log(`Notif test réponse Teams → conversation Planner : ${carte.titre}`);
    return n;
  }

  function start() {
    let timer = null;
    const programmer = () => {
      const prochain = prochainPassage();
      dernier = { ...dernier, prochaineLecture: prochain.toISOString() };
      const delai = Math.max(1000, prochain.getTime() - Date.now());
      timer = setTimeout(async () => {
        if (dansFenetre()) await sync();
        programmer();
      }, delai);
      if (timer.unref) timer.unref();
    };
    if (dansFenetre()) sync();
    else log.log('Planner : hors fenêtre 9h-18h, prochaine lecture à 9h.');
    programmer();
    log.log('Planner : lecture toutes les heures de 9h à 18h (Europe/Paris)');
    return () => clearTimeout(timer);
  }

  return { sync, start, etat: () => dernier, journaliserReponseTeams };
}

module.exports = { diffCartes, createWatch, dansFenetre, prochainPassage };
