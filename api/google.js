'use strict';
// Вход через Google: проверяет ID-токен Google и открывает ту же сессию, что и вход по паролю.
// Без внешних библиотек: подпись RS256 проверяется встроенным crypto по публичным ключам Google.
const A = require('./_auth'), db = require('./_db'), crypto = require('crypto');
const CID = process.env.GOOGLE_CLIENT_ID || '559070983491-vpdciap3t7so036dljkhop4m7mprm24n.apps.googleusercontent.com';
const json = (res, c, o) => { res.statusCode = c; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 16384) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b)); } catch { r({}); } }); });
const get = async e => { try { return JSON.parse(await db.cmd('GET', 'u:' + e)); } catch { return null; } };
const b64u = s => Buffer.from(String(s), 'base64url');

let keys = null, keysAt = 0;
async function getKeys(force) {
  if (!force && keys && Date.now() - keysAt < 3600000) return keys;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!r.ok) throw new Error('certs');
  keys = (await r.json()).keys || []; keysAt = Date.now();
  return keys;
}

async function verify(token) {
  token = String(token || '');
  const p = token.split('.');
  if (p.length !== 3 || token.length > 4000) throw new Error('format');
  const head = JSON.parse(b64u(p[0]).toString()), pay = JSON.parse(b64u(p[1]).toString());
  if (head.alg !== 'RS256') throw new Error('alg');
  let jwk = (await getKeys()).find(k => k.kid === head.kid);
  if (!jwk) jwk = (await getKeys(true)).find(k => k.kid === head.kid);
  if (!jwk) throw new Error('kid');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(p[0] + '.' + p[1]), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64u(p[2]));
  if (!ok) throw new Error('signature');
  const now = Math.floor(Date.now() / 1000);
  if (pay.aud !== CID) throw new Error('aud');
  if (!/^(https:\/\/)?accounts\.google\.com$/.test(String(pay.iss))) throw new Error('iss');
  if (!(pay.exp > now - 30)) throw new Error('expired');
  if (!(pay.email_verified === true || pay.email_verified === 'true') || !pay.email || !pay.sub) throw new Error('email');
  return pay;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST' || !A.sameOrigin(req) || !/application\/json/.test(req.headers['content-type'] || '')) return json(res, 403, { error: 'forbidden' });
  if (!db.enabled()) return json(res, 503, { error: 'db' });
  const ip = A.ip(req);
  if (await A.limited('gip:' + ip, 20)) return json(res, 429, { error: 'many' });
  const b = await body(req);
  let p;
  try { p = await verify(b.credential); } catch (e) { await A.fail('gip:' + ip); return json(res, 401, { error: 'bad' }); }

  const email = String(p.email).trim().toLowerCase().slice(0, 254);
  let name = String(p.name || email.split('@')[0] || '').trim().slice(0, 40);
  if (name.length < 2) name = (name + ' User').trim();
  let rec = await get(email);
  if (!rec) {
    rec = { name, v: 1, t: Date.now(), g: p.sub };
    if ((await db.cmd('SET', 'u:' + email, JSON.stringify(rec), 'NX')) !== 'OK') rec = await get(email);
  } else if (!rec.g) {
    // аккаунт был создан по паролю: привязываем Google и завершаем все старые сессии
    rec.g = p.sub; rec.v = (rec.v || 1) + 1;
    await db.cmd('SET', 'u:' + email, JSON.stringify(rec));
  }
  if (!rec || rec.g !== p.sub) { await A.fail('gip:' + ip); return json(res, 401, { error: 'bad' }); }

  A.setUserSession(res, email, rec.v, true);
  return json(res, 200, { user: { email, name: rec.name } });
};
module.exports.verify = verify;
