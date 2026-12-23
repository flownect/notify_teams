// Lecture Microsoft Planner via Graph, même principe qu'alerting_enovate.
// Env: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_PLANNER_PLAN_ID
// Optionnel: MS_PLANNER_ASSIGNEES JSON {"userId":"Nom"}
// Sinon: assignees.json (même table que le dashboard Studio).

const GRAPH = 'https://graph.microsoft.com/v1.0';
const GRAPH_BETA = 'https://graph.microsoft.com/beta';
const OBLIGATOIRES = ['MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'MS_PLANNER_PLAN_ID'];

function manquantes(env) {
  return OBLIGATOIRES.filter((k) => !env[k]);
}

function nomsAssignes(env) {
  const { depuisFichier, lireFichier } = require('./personnes');
  const noms = {};
  for (const p of lireFichier()) {
    if (p.prenom) noms[p.plannerId] = p.prenom;
  }
  try {
    if (env.MS_PLANNER_ASSIGNEES) {
      for (const p of depuisFichier(JSON.parse(env.MS_PLANNER_ASSIGNEES))) {
        if (p.prenom) noms[p.plannerId] = p.prenom;
      }
    }
  } catch { /* JSON invalide : on garde le fichier */ }
  return noms;
}

function nomPersonne(id, noms) {
  if (!id) return 'Non attribué';
  return noms[id] || id;
}

function identite(obj) {
  return obj?.user?.id || null;
}

function createPlanner({ env, fetch: http = fetch, annuaire = null }) {
  let jeton = null;
  let groupeId = null;

  async function nomsCourants() {
    if (annuaire) return annuaire.noms();
    return nomsAssignes(env);
  }

  async function getToken() {
    if (jeton && jeton.expire > Date.now()) return jeton.valeur;
    const res = await http(`https://login.microsoftonline.com/${env.MS_TENANT_ID}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: env.MS_CLIENT_ID,
        client_secret: env.MS_CLIENT_SECRET,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials'
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error_description || data.error || `Auth Microsoft ${res.status}`);
    jeton = { valeur: data.access_token, expire: Date.now() + ((Number(data.expires_in) || 3600) - 60) * 1000 };
    return jeton.valeur;
  }

  async function graphGet(chemin) {
    const url = chemin.startsWith('http') ? chemin : `${GRAPH}${chemin}`;
    const res = await http(url, {
      headers: { Authorization: `Bearer ${await getToken()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error?.message || `Graph ${res.status}`);
      err.status = res.status;
      err.retryAfter = Number(res.headers?.get?.('retry-after')) || 0;
      throw err;
    }
    return data;
  }

  async function graphGetAll(chemin) {
    const items = [];
    let next = chemin;
    while (next) {
      const data = await graphGet(next);
      items.push(...(data.value || []));
      next = data['@odata.nextLink'] || null;
    }
    return items;
  }

  async function lirePlan() {
    const planId = env.MS_PLANNER_PLAN_ID;
    const [plan, buckets, tasks] = await Promise.all([
      graphGet(`/planner/plans/${encodeURIComponent(planId)}`),
      graphGetAll(`/planner/plans/${encodeURIComponent(planId)}/buckets`),
      graphGetAll(`/planner/plans/${encodeURIComponent(planId)}/tasks`)
    ]);
    groupeId = plan.owner || plan.container?.containerId || null;
    const noms = await nomsCourants();
    const colonnes = new Map(buckets.map((b) => [b.id, b.name || 'Sans nom']));
    const cartes = {};
    for (const task of tasks) {
      const assigneeIds = Object.keys(task.assignments || {}).sort();
      const createurId = identite(task.createdBy);
      cartes[task.id] = {
        id: task.id,
        titre: task.title || '(sans titre)',
        bucketId: task.bucketId || '',
        bucketName: colonnes.get(task.bucketId) || '(sans colonne)',
        assigneeIds,
        assigneeNames: assigneeIds.map((id) => nomPersonne(id, noms)),
        createurId,
        createurNom: createurId ? nomPersonne(createurId, noms) : null,
        conversationThreadId: task.conversationThreadId || null
      };
    }
    return cartes;
  }

  async function lirePosts(threadId) {
    if (!groupeId) throw new Error('Groupe Planner introuvable');
    const chemin = `/groups/${encodeURIComponent(groupeId)}/threads/${encodeURIComponent(threadId)}/posts`;
    let posts;
    try {
      posts = await graphGetAll(chemin);
    } catch (e) {
      if (e.status === 429) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(e.retryAfter, 1), 10) * 1000));
        posts = await graphGetAll(chemin);
      } else if (e.status === 403) {
        jeton = null;
        posts = await graphGetAll(chemin);
      } else {
        throw e;
      }
    }
    return posts.map((p) => ({
      id: p.id,
      date: p.createdDateTime || p.receivedDateTime || null,
      auteur: p.from?.emailAddress?.name || p.sender?.emailAddress?.name || null,
      html: p.body?.content || ''
    }));
  }

  async function lireMessages(taskId) {
    const messages = await graphGetAll(`${GRAPH_BETA}/planner/tasks/${encodeURIComponent(taskId)}/messages`);
    return messages
      .filter((m) => !m.deletedTime)
      .map((m) => ({
        id: m.id,
        date: m.createdDateTime || null,
        auteurId: m.createdBy?.user?.id || null,
        auteur: m.createdBy?.user?.displayName || m.createdBy?.user?.id || null,
        html: m.content || ''
      }));
  }

  async function repondreConversation(threadId, texte) {
    if (!groupeId) throw new Error('Groupe Planner introuvable');
    const token = await getToken();
    const res = await http(
      `${GRAPH}/groups/${encodeURIComponent(groupeId)}/threads/${encodeURIComponent(threadId)}/reply`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ post: { body: { contentType: 'text', content: texte } } }),
        signal: AbortSignal.timeout(15000)
      }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error?.message || `Graph reply ${res.status}`);
    }
  }

  return { lirePlan, lirePosts, lireMessages, repondreConversation, noms: nomsCourants };
}

module.exports = { createPlanner, manquantes, nomsAssignes, nomPersonne, OBLIGATOIRES };
