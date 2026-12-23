// Session dashboard : identifiant + mot de passe Railway, cookie httpOnly.

const crypto = require('node:crypto');

const DUREE_MS = 7 * 24 * 60 * 60 * 1000;

function lireCookie(req, nom) {
  const brut = String(req.headers.cookie || '');
  for (const part of brut.split(';')) {
    const [cle, ...reste] = part.trim().split('=');
    if (cle === nom) return decodeURIComponent(reste.join('='));
  }
  return '';
}

function memeSecret(a, b) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

function createAuth(env = {}) {
  const sessions = new Map();
  const pret = Boolean(env.DASHBOARD_USER && env.DASHBOARD_PASS);

  function sessionValide(req) {
    const token = lireCookie(req, 'session');
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (Date.now() > session.expire) {
      sessions.delete(token);
      return null;
    }
    return session;
  }

  function optionsCookie(req) {
    const https = Boolean(req.secure || req.get('x-forwarded-proto') === 'https');
    return { httpOnly: true, sameSite: 'lax', secure: https, maxAge: DUREE_MS, path: '/' };
  }

  function exigerPage(req, res, next) {
    if (sessionValide(req)) return next();
    return res.redirect('/login');
  }

  function exigerApi(req, res, next) {
    if (sessionValide(req)) return next();
    return res.status(401).json({ erreur: 'Connexion requise' });
  }

  function connecter(username, password) {
    if (!pret) return false;
    const nomOk = memeSecret(String(username || '').trim(), env.DASHBOARD_USER);
    const passOk = memeSecret(String(password || ''), env.DASHBOARD_PASS);
    return nomOk && passOk;
  }

  function ouvrir(req, res) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { expire: Date.now() + DUREE_MS });
    res.cookie('session', token, optionsCookie(req));
  }

  function fermer(req, res) {
    const token = lireCookie(req, 'session');
    if (token) sessions.delete(token);
    res.clearCookie('session', { path: '/' });
  }

  return { pret, sessionValide, exigerPage, exigerApi, connecter, ouvrir, fermer };
}

module.exports = { createAuth };
