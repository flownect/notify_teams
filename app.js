const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { jwtVerify, createRemoteJWKSet } = require('jose');
const { carteNotification, carteConfirmee } = require('./cards');
const { manquantes: plannerManquantes } = require('./planner');
const { createAnnuaire } = require('./personnes');
const { createAuth } = require('./auth');

const OBLIGATOIRES = ['BOT_ID', 'BOT_SECRET', 'TENANT_ID', 'CLE_OUTIL'];
const EMETTEUR = 'https://api.botframework.com';
const CLES_MICROSOFT = 'https://login.botframework.com/v1/.well-known/keys';

const sansSlash = (u) => String(u || '').replace(/\/+$/, '');
const normaliser = (e) => String(e || '').trim().toLowerCase();

function memeCle(recue, attendue) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(recue), h(attendue));
}

function urlHttps(u) {
  try { return new URL(u).protocol === 'https:'; } catch { return false; }
}

function createApp({ env, store, fetch: http = fetch, jwks = createRemoteJWKSet(new URL(CLES_MICROSOFT)), watch = null, annuaire = null }) {
  const app = express();
  const auth = createAuth(env);
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false }));

  const repertoire = annuaire || createAnnuaire({ store, env });
  let repertoirePret = Boolean(annuaire);
  async function repertoireOk() {
    if (!repertoirePret) {
      await repertoire.init();
      repertoirePret = true;
    }
    return repertoire;
  }

  // Mode test (sans OUTIL_URL) : derniers commentaires, gardés en mémoire seulement
  const commentairesTest = [];

  // ---------- Appels vers Teams ----------
  let jeton = null;
  async function getToken() {
    if (jeton && jeton.expire > Date.now()) return jeton.valeur;
    const res = await http(`https://login.microsoftonline.com/${env.TOKEN_TENANT || env.TENANT_ID}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: env.BOT_ID,
        client_secret: env.BOT_SECRET,
        scope: 'https://api.botframework.com/.default'
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Connexion Microsoft ${res.status} : ${data.error_description || data.error || ''}`);
    jeton = { valeur: data.access_token, expire: Date.now() + (data.expires_in - 300) * 1000 };
    return jeton.valeur;
  }

  async function teams(method, serviceUrl, chemin, corps) {
    const res = await http(`${sansSlash(serviceUrl)}/v3/conversations/${chemin}`, {
      method,
      headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
      body: corps && JSON.stringify(corps),
      signal: AbortSignal.timeout(10000)
    });
    const texte = await res.text();
    if (!res.ok) throw new Error(`Teams ${res.status} : ${texte.slice(0, 300)}`);
    return texte ? JSON.parse(texte) : {};
  }

  const envoyer = (c, message) =>
    teams('POST', c.serviceUrl, `${encodeURIComponent(c.conversationId)}/activities`, message);

  // ---------- Réception depuis Teams ----------
  async function verifierMicrosoft(req) {
    const token = /^Bearer (.+)$/i.exec(req.get('authorization') || '')?.[1];
    if (!token) throw new Error('jeton absent');
    const { payload } = await jwtVerify(token, jwks, {
      issuer: EMETTEUR, audience: env.BOT_ID, algorithms: ['RS256'], clockTolerance: 300
    });
    const a = req.body || {};
    if (!payload.serviceurl || sansSlash(payload.serviceurl) !== sansSlash(a.serviceUrl)) throw new Error('serviceUrl différent');
    const tenant = a.channelData?.tenant?.id || a.conversation?.tenantId;
    if (tenant !== env.TENANT_ID) throw new Error('organisation inconnue');
  }

  // Associe la personne à sa conversation. L'e-mail vient de Teams, jamais du texte saisi.
  async function enregistrer(a) {
    const conv = encodeURIComponent(a.conversation.id);
    const m = await teams('GET', a.serviceUrl, `${conv}/members/${encodeURIComponent(a.from.id)}`);
    const contact = { conversationId: a.conversation.id, serviceUrl: a.serviceUrl };
    const emails = new Set([m.email, m.userPrincipalName].map(normaliser).filter(Boolean));
    if (!emails.size) throw new Error('Teams ne renvoie pas d\'e-mail pour cette personne');
    for (const email of emails) await store.enregistrer({ ...contact, email });
    return normaliser(m.email || m.userPrincipalName);
  }

  async function transmettreCommentaire({ carteId, auteur, texte, reponseId }) {
    if (!env.OUTIL_URL) {
      console.log(`Mode test : commentaire reçu pour la carte ${carteId}`);
      if (!commentairesTest.some((c) => c.reponseId === reponseId)) {
        commentairesTest.push({ reponseId, carteId, auteur, texte, date: new Date().toISOString() });
        if (commentairesTest.length > 50) commentairesTest.shift();
      }
      if (watch?.journaliserReponseTeams) {
        await watch.journaliserReponseTeams({ carteId, auteur, texte });
      }
      return { modeTest: true };
    }
    const res = await http(`${sansSlash(env.OUTIL_URL)}/api/cartes/${encodeURIComponent(carteId)}/commentaires`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CLE_BOT || ''}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reponseId, auteur, texte, source: 'teams' }),
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) throw new Error(`Outil ${res.status}`);
    return { modeTest: false };
  }

  async function traiter(a) {
    if (a.conversation?.conversationType !== 'personal') return;

    if (a.type === 'installationUpdate') {
      if (String(a.action).startsWith('remove')) return store.supprimer(a.conversation.id);
      await enregistrer(a);
      return envoyer({ serviceUrl: a.serviceUrl, conversationId: a.conversation.id }, {
        type: 'message',
        text: 'Bonjour ! Vous recevrez ici les notifications de vos cartes, et vous pourrez y répondre.'
      });
    }
    if (a.type !== 'message') return;

    const contact = { serviceUrl: a.serviceUrl, conversationId: a.conversation.id };
    const auteur = await enregistrer(a);
    const v = a.value;
    if (v?.action !== 'commenter') {
      return envoyer(contact, {
        type: 'message',
        text: 'Pour commenter une carte, utilisez le champ « Votre commentaire » sous sa notification.'
      });
    }

    const commentaire = String(v.commentaire || '').trim().slice(0, 2000);
    if (!commentaire || !v.carteId) return;
    let resultat;
    try {
      resultat = await transmettreCommentaire({ carteId: v.carteId, auteur, texte: commentaire, reponseId: a.id });
    } catch (e) {
      console.error('Commentaire non transmis :', e.message);
      return envoyer(contact, { type: 'message', text: '✗ Commentaire non enregistré. Réessayez dans quelques minutes.' });
    }
    const confirmation = carteConfirmee({ resume: v.resume, carteUrl: v.carteUrl, commentaire, ...resultat });
    if (!a.replyToId) return envoyer(contact, confirmation);
    return teams('PUT', a.serviceUrl,
      `${encodeURIComponent(a.conversation.id)}/activities/${encodeURIComponent(a.replyToId)}`, confirmation);
  }

  app.post('/api/messages', async (req, res) => {
    try {
      await verifierMicrosoft(req);
    } catch (e) {
      console.warn('Appel refusé sur /api/messages :', e.message);
      return res.sendStatus(401);
    }
    try {
      await traiter(req.body);
      res.sendStatus(200);
    } catch (e) {
      console.error('Erreur Teams :', e.message);
      res.sendStatus(500);
    }
  });

  // ---------- Réception depuis votre outil ----------
  function exigerCle(req, res, next) {
    if (!env.CLE_OUTIL) return res.status(503).json({ erreur: 'CLE_OUTIL non configurée' });
    const cle = /^Bearer (.+)$/i.exec(req.get('authorization') || '')?.[1] || '';
    if (!memeCle(cle, env.CLE_OUTIL)) return res.status(401).json({ erreur: 'clé invalide' });
    next();
  }

  app.post('/api/notifications', exigerCle, async (req, res) => {
    const n = req.body || {};
    const erreurs = [];
    if (!n.evenementId) erreurs.push('evenementId manquant');
    if (!n.carte?.id || !n.carte?.titre) erreurs.push('carte.id et carte.titre obligatoires');
    if (!urlHttps(n.carte?.url)) erreurs.push('carte.url doit être une adresse https');
    if (n.type === 'carte_deplacee' && !n.nouveauStatut) erreurs.push('nouveauStatut manquant');
    if (!Array.isArray(n.destinataires) || !n.destinataires.length) erreurs.push('destinataires manquants');
    if (erreurs.length) return res.status(400).json({ erreurs });
    if (env.NOTIFS_ACTIVES === 'false') return res.json({ resultats: {}, info: 'notifications désactivées' });

    const resultats = {};
    const auteur = normaliser(n.auteur);
    await Promise.all([...new Set(n.destinataires.map(normaliser))].map(async (email) => {
      if (email === auteur) { resultats[email] = 'ignore_auteur'; return; }
      let reserve = false;
      try {
        const contact = await store.trouver(email);
        if (!contact) { resultats[email] = 'app_non_installee'; return; }
        reserve = await store.reserver(String(n.evenementId), email);
        if (!reserve) { resultats[email] = 'deja_envoye'; return; }
        await envoyer(contact, carteNotification(n));
        resultats[email] = 'envoye';
      } catch (e) {
        console.error('Envoi impossible :', e.message);
        if (reserve) await store.liberer(String(n.evenementId), email).catch(() => {});
        resultats[email] = 'erreur';
      }
    }));
    res.status(Object.values(resultats).includes('erreur') ? 502 : 200).json({ resultats });
  });

  // ---------- Dashboard de test, disponible tant que l'outil n'est pas relié ----------
  if (!env.OUTIL_URL) {
    app.get('/test', auth.exigerPage, (req, res) => res.sendFile(path.join(__dirname, 'test-dashboard.html')));
    app.get('/api/test/commentaires', exigerCle, (req, res) => res.json(commentairesTest));
  }

  function etatService() {
    const manquantes = OBLIGATOIRES.filter((k) => !env[k]);
    const planner = plannerManquantes(env);
    return {
      service: 'E-Novate Studio Notify',
      pret: manquantes.length === 0,
      variablesManquantes: manquantes,
      plannerManquantes: planner,
      plannerPret: planner.length === 0,
      stockage: store.type,
      modeTest: !env.OUTIL_URL,
      planner: watch ? watch.etat() : null
    };
  }

  app.get('/health', (req, res) => res.json({ status: 'ok', ...etatService() }));
  app.get('/login', (req, res) => {
    if (auth.sessionValide(req)) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'login.html'));
  });
  app.post('/login', (req, res) => {
    if (!auth.pret) return res.redirect('/login?config=1');
    if (!auth.connecter(req.body?.username, req.body?.password)) return res.redirect('/login?error=1');
    auth.ouvrir(req, res);
    res.redirect('/');
  });
  app.get('/logout', (req, res) => {
    auth.fermer(req, res);
    res.redirect('/login');
  });

  app.get('/api/status', auth.exigerApi, (req, res) => res.json(etatService()));
  app.get('/api/personnes', auth.exigerApi, async (req, res) => {
    res.json(await (await repertoireOk()).liste());
  });
  app.put('/api/personnes', auth.exigerApi, async (req, res) => {
    try {
      const personne = await (await repertoireOk()).enregistrer(req.body || {});
      res.json(personne);
    } catch (e) {
      res.status(e.status || 500).json({ erreur: e.message });
    }
  });
  app.delete('/api/personnes/:id', auth.exigerApi, async (req, res) => {
    await (await repertoireOk()).supprimer(req.params.id);
    res.sendStatus(204);
  });

  app.get('/api/events', auth.exigerApi, async (req, res) => {
    res.json({
      status: etatService(),
      events: await store.listerEvenements(),
      notifs: await store.listerNotifs()
    });
  });
  app.post('/api/planner/sync', auth.exigerApi, async (req, res) => {
    if (!watch) return res.status(503).json({ erreur: 'Planner non démarré' });
    res.json(await watch.sync());
  });

  app.get('/', auth.exigerPage, (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

  return app;
}

module.exports = { createApp };
