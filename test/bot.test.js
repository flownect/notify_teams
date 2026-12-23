const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPair, SignJWT } = require('jose');
const { createApp } = require('../app');
const { memoryStore } = require('../store');

const SERVICE = 'https://smba.trafficmanager.net/fr/';
const ENV = { BOT_ID: 'bot', BOT_SECRET: 's', TENANT_ID: 'tenant', CLE_OUTIL: 'cle', CLE_BOT: 'cle-bot', OUTIL_URL: 'https://outil.test' };

async function demarrer(t, env = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const etat = { appels: [], outil: 201, teams: 200 };
  const faux = async (url, o = {}) => {
    url = String(url);
    const rep = (s, b) => new Response(JSON.stringify(b), { status: s });
    if (url.includes('login.microsoftonline.com')) return rep(200, { access_token: 'x', expires_in: 3600 });
    if (url.includes('/members/')) return rep(200, { email: 'Maxime@e-novate.fr' });
    etat.appels.push({ url, method: o.method, headers: o.headers, corps: JSON.parse(o.body) });
    return url.startsWith('https://outil.test') ? rep(etat.outil, {}) : rep(etat.teams, { id: 'm1' });
  };
  const app = createApp({ env: { ...ENV, ...env }, store: memoryStore(), fetch: faux, jwks: async () => publicKey });
  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}`;
  const post = (chemin, corps, auth) => fetch(url + chemin, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: `Bearer ${auth}` }) }, body: JSON.stringify(corps)
  });
  const jwt = (aud = 'bot', serviceurl = SERVICE) => new SignJWT({ serviceurl }).setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://api.botframework.com').setAudience(aud).setExpirationTime('5m').sign(privateKey);
  const activite = (plus) => ({
    serviceUrl: SERVICE, from: { id: '29:max' }, conversation: { id: 'conv;1', conversationType: 'personal' },
    channelData: { tenant: { id: 'tenant' } }, ...plus
  });
  const installer = async () => post('/api/messages', activite({ type: 'installationUpdate', action: 'add' }), await jwt());
  return { etat, url, post, jwt, activite, installer };
}

const notif = (plus) => ({
  evenementId: 'e1', type: 'carte_deplacee', carte: { id: '12/3', titre: 'Campagne X', url: 'https://outil.test/cartes/123' },
  ancienStatut: 'En cours', nouveauStatut: 'À valider', auteur: 'paul@e-novate.fr', destinataires: ['maxime@e-novate.fr'], ...plus
});
const reponse = {
  type: 'message', id: 'rep1', replyToId: 'm1',
  value: { action: 'commenter', carteId: '12/3', carteUrl: 'https://outil.test/cartes/123', resume: 'R', commentaire: ' OK ' }
};

test('parcours complet : installation, notification, réponse', async (t) => {
  const b = await demarrer(t);
  assert.equal((await b.installer()).status, 200);
  b.etat.appels.length = 0;

  const r = await b.post('/api/notifications', notif(), 'cle');
  assert.deepEqual((await r.json()).resultats, { 'maxime@e-novate.fr': 'envoye' });
  assert.match(b.etat.appels[0].corps.summary, /En cours.*À valider/);

  assert.equal((await b.post('/api/messages', b.activite(reponse), await b.jwt())).status, 200);
  const [, outil, maj] = b.etat.appels;
  assert.equal(outil.url, 'https://outil.test/api/cartes/12%2F3/commentaires');
  assert.equal(outil.headers.Authorization, 'Bearer cle-bot');
  assert.deepEqual(outil.corps, { reponseId: 'rep1', auteur: 'maxime@e-novate.fr', texte: 'OK', source: 'teams' });
  assert.equal(maj.method, 'PUT');
  assert.match(JSON.stringify(maj.corps), /Commentaire ajouté/);
});

test('doublon ignoré, auteur ignoré, app non installée signalée', async (t) => {
  const b = await demarrer(t);
  await b.installer();
  const n = notif({ destinataires: ['maxime@e-novate.fr', 'paul@e-novate.fr', 'lea@e-novate.fr'] });
  const un = (await (await b.post('/api/notifications', n, 'cle')).json()).resultats;
  assert.deepEqual(un, { 'maxime@e-novate.fr': 'envoye', 'paul@e-novate.fr': 'ignore_auteur', 'lea@e-novate.fr': 'app_non_installee' });
  const deux = (await (await b.post('/api/notifications', n, 'cle')).json()).resultats;
  assert.equal(deux['maxime@e-novate.fr'], 'deja_envoye');
});

test('un envoi en erreur peut être relancé', async (t) => {
  const b = await demarrer(t);
  await b.installer();
  b.etat.teams = 500;
  assert.equal((await b.post('/api/notifications', notif(), 'cle')).status, 502);
  b.etat.teams = 200;
  const r = await (await b.post('/api/notifications', notif(), 'cle')).json();
  assert.equal(r.resultats['maxime@e-novate.fr'], 'envoye');
});

test('outil en panne : la personne est avertie, la carte reste modifiable', async (t) => {
  const b = await demarrer(t);
  b.etat.outil = 500;
  await b.post('/api/messages', b.activite(reponse), await b.jwt());
  assert.match(b.etat.appels.at(-1).corps.text, /non enregistré/);
  assert.ok(!b.etat.appels.some((a) => a.method === 'PUT'));
});

test('sans OUTIL_URL : mode test annoncé', async (t) => {
  const b = await demarrer(t, { OUTIL_URL: '' });
  await b.post('/api/messages', b.activite(reponse), await b.jwt());
  assert.match(JSON.stringify(b.etat.appels.at(-1).corps), /mode test/);
  assert.equal((await fetch(b.url + '/test')).status, 200);
  assert.equal((await fetch(b.url + '/api/test/commentaires')).status, 401);
  const lus = await (await fetch(b.url + '/api/test/commentaires', { headers: { Authorization: 'Bearer cle' } })).json();
  assert.equal(lus[0].texte, 'OK');
  assert.equal(lus[0].auteur, 'maxime@e-novate.fr');
});

test('appels non autorisés refusés', async (t) => {
  const b = await demarrer(t);
  const a = b.activite(reponse);
  assert.equal((await b.post('/api/messages', a)).status, 401);
  assert.equal((await b.post('/api/messages', a, await b.jwt('autre'))).status, 401);
  assert.equal((await b.post('/api/messages', a, await b.jwt('bot', 'https://pirate.test'))).status, 401);
  assert.equal((await b.post('/api/messages', { ...a, channelData: { tenant: { id: 'autre' } } }, await b.jwt())).status, 401);
  assert.equal((await b.post('/api/notifications', notif(), 'mauvaise')).status, 401);
  assert.equal((await b.post('/api/notifications', notif({ carte: { id: '1', titre: 'x', url: 'javascript:1' } }), 'cle')).status, 400);
  assert.equal(b.etat.appels.length, 0);
});

test('outil relié : dashboard de test fermé', async (t) => {
  const b = await demarrer(t);
  assert.equal((await fetch(b.url + '/test')).status, 404);
  assert.equal((await fetch(b.url + '/api/test/commentaires')).status, 404);
});

test('désinstallation : plus aucun envoi', async (t) => {
  const b = await demarrer(t);
  await b.installer();
  await b.post('/api/messages', b.activite({ type: 'installationUpdate', action: 'remove' }), await b.jwt());
  const r = await (await b.post('/api/notifications', notif(), 'cle')).json();
  assert.equal(r.resultats['maxime@e-novate.fr'], 'app_non_installee');
});

test('la page de contrôle liste les variables manquantes', async (t) => {
  const b = await demarrer(t, { BOT_SECRET: '' });
  const r = await (await fetch(b.url + '/health')).json();
  assert.deepEqual(r.variablesManquantes, ['BOT_SECRET']);
});
