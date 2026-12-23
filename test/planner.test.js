const test = require('node:test');
const assert = require('node:assert/strict');
const { diffCartes, createWatch, dansFenetre, prochainPassage } = require('../watch');
const { memoryStore } = require('../store');
const { createApp } = require('../app');
const { nomsAssignes } = require('../planner');
const { notifsDeplacement, notifsCarte, mentionsDans, texteBrut } = require('../notify');

const carte = (plus) => ({
  id: 't1', titre: 'Campagne X', bucketId: 'b1', bucketName: 'En cours',
  assigneeIds: [], assigneeNames: [], ...plus
});

test('la table des noms Studio est chargée', () => {
  const noms = nomsAssignes({});
  assert.equal(noms['0c474f6d-85f1-4515-866b-0fc436b4794b'], 'Sacha');
  assert.equal(noms['e63f7529-472a-4581-a56b-311a01d2fa2e'], 'Sami');
  assert.equal(noms['ff004c97-e3e3-4d47-8f8d-d19e7ce1a9ff'], 'Eliot');
  assert.equal(noms['0d840937-9549-4f8f-8c7e-432345cb1001'], 'Nelly');
  assert.equal(noms['a80a3ea6-48a8-4807-943f-c613f33dd0f0'], 'Charles');
});

test('un déplacement prépare une notif test par assigné', () => {
  const carteAssignee = carte({
    assigneeIds: ['u1', 'u2'],
    assigneeNames: ['Sami', 'Nelly'],
    createurId: 'u3',
    createurNom: 'Charles'
  });
  const event = { type: 'carte_deplacee', ancienStatut: 'En cours', nouveauStatut: 'À valider', titre: 'Campagne X' };
  const logs = notifsDeplacement(event, carteAssignee, { u1: 'Sami', u2: 'Nelly' });
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].destinataires.map((d) => d.nom).sort(), ['Nelly', 'Sami']);
  assert.equal(logs[0].createur, 'Charles');
  assert.equal(logs[0].envoi, 'non_envoye');
});

test('plusieurs changements d\'une carte tiennent dans un seul message', () => {
  const carteAssignee = carte({
    assigneeIds: ['u1', 'u2'],
    assigneeNames: ['Sami', 'Nelly'],
    createurNom: 'Charles'
  });
  const events = [
    { type: 'carte_deplacee', titre: 'Campagne X', ancienStatut: 'En cours', nouveauStatut: 'À valider' },
    { type: 'carte_attribuee', titre: 'Campagne X', personne: 'Nelly', personneId: 'u2' }
  ];
  const logs = notifsCarte(events, carteAssignee, { u1: 'Sami', u2: 'Nelly' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].raison, 'carte_modifiee');
  assert.equal(logs[0].titre, 'Campagne X');
  assert.deepEqual(logs[0].actions, [
    'Déplacée de « En cours » à « À valider »',
    'Attribuée à Nelly'
  ]);
});

test('détecte une mention dans une conversation', () => {
  const texte = texteBrut('<p>Hello <at>Sami</at> tu peux regarder ?</p>');
  const mentions = mentionsDans('@Sami tu peux regarder ?', { u1: 'Sami', u2: 'Nelly' });
  assert.equal(texte.includes('Sami'), true);
  assert.deepEqual(mentions, [{ id: 'u1', nom: 'Sami' }]);
  assert.equal(
    texteBrut('BON COURAGE Répondre dans le Planificateur Microsoft Vous pouvez également répondre à ce courrier.'),
    'BON COURAGE'
  );
});

test('un message du chat de tâche est journalisé', async () => {
  const store = memoryStore();
  await store.init();
  const lecture = { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Sami'] }) };
  const watch = createWatch({
    planner: {
      lirePlan: async () => lecture,
      lireMessages: async () => [{ id: 'm1', auteurId: 'u2', auteur: 'u2', html: 'ok' }],
      noms: () => ({ u1: 'Sami', u2: 'Jérome' })
    },
    store,
    env: {},
    log: { log() {}, error() {} }
  });
  await watch.sync();
  const events = await store.listerEvenements();
  assert.equal(events[0].type, 'conversation_message');
  assert.equal(events[0].message, 'ok');
  assert.equal(events[0].auteur, 'Jérome');
});

test('détecte un déplacement de colonne', () => {
  const events = diffCartes(
    { t1: carte() },
    { t1: carte({ bucketId: 'b2', bucketName: 'À valider' }) }
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'carte_deplacee');
  assert.equal(events[0].ancienStatut, 'En cours');
  assert.equal(events[0].nouveauStatut, 'À valider');
});

test('détecte une attribution et un retrait', () => {
  const noms = { u1: 'Megane' };
  const ajout = diffCartes(
    { t1: carte() },
    { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Megane'] }) },
    noms
  );
  assert.equal(ajout[0].type, 'carte_attribuee');
  assert.equal(ajout[0].personne, 'Megane');

  const retrait = diffCartes(
    { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Megane'] }) },
    { t1: carte() },
    noms
  );
  assert.equal(retrait[0].type, 'carte_desattribuee');
  assert.equal(retrait[0].personne, 'Megane');
});

test('le premier instantané n\'émet aucun événement', async () => {
  const store = memoryStore();
  await store.init();
  let lecture = { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Sami'] }) };
  const watch = createWatch({
    planner: { lirePlan: async () => lecture, noms: () => ({ u1: 'Sami' }) },
    store,
    env: {},
    log: { log() {}, error() {} }
  });
  await watch.sync();
  assert.deepEqual(await store.listerEvenements(), []);
  lecture = { t1: carte({ bucketId: 'b2', bucketName: 'Terminé', assigneeIds: ['u1'], assigneeNames: ['Sami'] }) };
  await watch.sync();
  const events = await store.listerEvenements();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'carte_deplacee');
  const notifs = await store.listerNotifs();
  assert.equal(notifs.length, 1);
  assert.equal(notifs[0].destinataire, 'Sami');
});

test('un déplacement et une attribution produisent une notif compilée', async () => {
  const store = memoryStore();
  await store.init();
  let lecture = { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Sami'] }) };
  const watch = createWatch({
    planner: { lirePlan: async () => lecture, noms: () => ({ u1: 'Sami', u2: 'Nelly' }) },
    store,
    env: {},
    log: { log() {}, error() {} }
  });
  await watch.sync();
  lecture = { t1: carte({ bucketId: 'b2', bucketName: 'Terminé', assigneeIds: ['u1', 'u2'], assigneeNames: ['Sami', 'Nelly'] }) };
  await watch.sync();
  const events = await store.listerEvenements();
  assert.equal(events.length, 2);
  const notifs = await store.listerNotifs();
  assert.equal(notifs.length, 1);
  assert.equal(notifs[0].raison, 'carte_modifiee');
  assert.equal(notifs[0].titre, 'Campagne X');
  assert.match(notifs[0].actions.join(' '), /Déplacée/);
  assert.match(notifs[0].actions.join(' '), /Attribuée à Nelly/);
});

test('une conversation de tâche est journalisée même sans lecture des posts', async () => {
  const store = memoryStore();
  await store.init();
  let lecture = { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Sami'] }) };
  const watch = createWatch({
    planner: {
      lirePlan: async () => lecture,
      lirePosts: async () => {
        const err = new Error('Denied');
        err.status = 403;
        throw err;
      },
      noms: () => ({ u1: 'Sami' })
    },
    store,
    env: {},
    log: { log() {}, error() {} }
  });
  await watch.sync();
  lecture = { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Sami'], conversationThreadId: 'fil-1' }) };
  await watch.sync();
  const events = await store.listerEvenements();
  assert.equal(events[0].type, 'conversation_message');
  const notifs = await store.listerNotifs();
  assert.equal(notifs[0].raison, 'conversation_message');
  assert.equal(notifs[0].titre, 'Campagne X');
  assert.equal(notifs[0].commentaire.message, 'Conversation de tâche démarrée');
});

test('quand les commentaires deviennent lisibles, les messages existants sont journalisés', async () => {
  const store = memoryStore();
  await store.init();
  let lecture = { t1: carte({ assigneeIds: ['u1'], assigneeNames: ['Sami'], conversationThreadId: 'fil-1' }) };
  let autorise = false;
  const watch = createWatch({
    planner: {
      lirePlan: async () => lecture,
      lirePosts: async () => {
        if (!autorise) {
          const err = new Error('Denied');
          err.status = 403;
          throw err;
        }
        return [{ id: 'p1', auteur: 'Sacha', html: 'On valide la campagne' }];
      },
      noms: () => ({ u1: 'Sami' })
    },
    store,
    env: {},
    log: { log() {}, error() {} }
  });
  await watch.sync();
  autorise = true;
  await watch.sync();
  const events = await store.listerEvenements();
  assert.equal(events[0].type, 'conversation_message');
  assert.equal(events[0].auteur, 'Sacha');
  assert.equal(events[0].message, 'On valide la campagne');
  const notifs = await store.listerNotifs();
  assert.equal(notifs[0].commentaire.auteur, 'Sacha');
  assert.equal(notifs[0].commentaire.message, 'On valide la campagne');
});

test('un fil de conversation en erreur n\'empêche pas de lire les autres', async () => {
  const store = memoryStore();
  await store.init();
  const lecture = {
    t1: carte({ id: 't1', titre: 'Carte A', conversationThreadId: 'fil-ko' }),
    t2: carte({ id: 't2', titre: 'Carte B', conversationThreadId: 'fil-ok' })
  };
  let postsOk = [];
  const watch = createWatch({
    planner: {
      lirePlan: async () => lecture,
      lirePosts: async (threadId) => {
        if (threadId === 'fil-ko') {
          const err = new Error('Not found');
          err.status = 404;
          throw err;
        }
        return postsOk;
      },
      noms: () => ({})
    },
    store,
    env: {},
    log: { log() {}, error() {} }
  });
  await watch.sync();
  postsOk = [{ id: 'p2', auteur: 'Nelly', html: 'Commentaire visible' }];
  const etat = await watch.sync();
  assert.equal(etat.conversations, 'partiel');
  const events = await store.listerEvenements();
  assert.equal(events[0].message, 'Commentaire visible');
});

test('la lecture Planner suit la fenêtre 9h-18h', () => {
  assert.equal(dansFenetre(new Date('2026-12-23T07:30:00.000Z')), false);
  assert.equal(dansFenetre(new Date('2026-12-23T08:00:00.000Z')), true);
  assert.equal(dansFenetre(new Date('2026-12-23T17:00:00.000Z')), true);
  assert.equal(dansFenetre(new Date('2026-12-23T18:00:00.000Z')), false);
  const suivant = prochainPassage(new Date('2026-12-23T14:36:00.000Z'));
  assert.equal(suivant.toISOString(), '2026-12-23T15:00:00.000Z');
  const matin = prochainPassage(new Date('2026-12-23T07:10:00.000Z'));
  assert.equal(matin.toISOString(), '2026-12-23T08:00:00.000Z');
  const soir = prochainPassage(new Date('2026-12-23T17:05:00.000Z'));
  assert.equal(soir.toISOString(), '2026-12-24T08:00:00.000Z');
});

test('un mauvais mot de passe refuse la connexion', async (t) => {
  const store = memoryStore();
  await store.init();
  const app = createApp({ env: { DASHBOARD_USER: 'studio', DASHBOARD_PASS: 'test-local' }, store });
  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}`;
  const login = await fetch(url + '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=studio&password=faux',
    redirect: 'manual'
  });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/login?error=1');
  assert.equal((await fetch(url + '/api/personnes')).status, 401);
});

test('la page d\'accueil expose la section Events', async (t) => {
  const store = memoryStore();
  await store.init();
  const app = createApp({ env: { CLE_OUTIL: 'cle', DASHBOARD_USER: 'studio', DASHBOARD_PASS: 'test-local' }, store });
  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}`;
  const sansSession = await fetch(url + '/', { redirect: 'manual' });
  assert.equal(sansSession.status, 302);
  assert.equal(sansSession.headers.get('location'), '/login');
  const login = await fetch(url + '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=studio&password=test-local',
    redirect: 'manual'
  });
  assert.equal(login.status, 302);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /session=/);
  const html = await (await fetch(url + '/', { headers: { cookie } })).text();
  assert.match(html, /Events/);
  assert.match(html, /Logs de test/);
  assert.match(html, /Correspondances/);
  assert.doesNotMatch(html, /E-mail/);
  assert.match(html, /Rafraîchir/);
  assert.match(html, /role="tablist"/);
  const personnes = await (await fetch(url + '/api/personnes', { headers: { cookie } })).json();
  const sacha = personnes.find((p) => p.plannerId === '0c474f6d-85f1-4515-866b-0fc436b4794b');
  assert.equal(sacha.prenom, 'Sacha');
  assert.equal(sacha.email, '');
  const maj = await fetch(url + '/api/personnes', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ plannerId: sacha.plannerId, prenom: 'Sacha', email: 'sacha@e-novate.fr' })
  });
  assert.equal((await maj.json()).email, 'sacha@e-novate.fr');
  await fetch(url + '/api/personnes', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ plannerId: sacha.plannerId, prenom: 'Sacha', email: '' })
  });
  const health = await (await fetch(url + '/health')).json();
  assert.equal(health.status, 'ok');
  assert.ok(health.plannerManquantes.includes('MS_TENANT_ID'));
  const liste = await (await fetch(url + '/api/events', { headers: { cookie } })).json();
  assert.deepEqual(liste.events, []);
  const refuse = await fetch(url + '/api/events');
  assert.equal(refuse.status, 401);
});
