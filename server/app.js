import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { resolve } from 'node:path';
import { AppError, cents, ottoUrl, paypalUrl, required } from './domain.js';
import { hash, id, passwordHash, passwordMatches } from './store.js';

function accountPassword(value, name = 'Passwort') {
  if (typeof value !== 'string' || value.length === 0) throw new AppError(`${name} fehlt.`);
  return value;
}

export function createApp(store, otto, worker, config) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'blob:', 'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"], upgradeInsecureRequests: config.production ? [] : null } }, strictTransportSecurity: config.production ? undefined : false }));
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== config.origin) return res.status(403).json({ error: 'Ungültiger Anfrage-Ursprung.' });
    const token = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith('desk_session='))?.slice(13);
    if (token && /^[a-f0-9]{64}$/.test(token)) req.user = store.one('SELECT u.id,u.username,u.admin FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?', hash(token), Date.now());
    next();
  });
  const apiLimit = rateLimit({ windowMs: 60000, limit: 240, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Zu viele Anfragen. Bitte kurz warten.' } });
  const authLimit = rateLimit({ windowMs: 15 * 60000, limit: 25, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Zu viele Anmeldeversuche. Bitte später erneut versuchen.' } });
  app.use('/api', apiLimit);
  function auth(req, res, next) { if (!req.user) return res.status(401).json({ error: 'Bitte anmelden.' }); next(); }
  function admin(req, res, next) { if (!req.user?.admin) return res.status(403).json({ error: 'Nur für Administratoren.' }); next(); }
  function session(res, userId) {
    const token = id() + id();
    store.run('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', hash(token), userId, Date.now() + 14 * 86400000);
    res.cookie('desk_session', token, { httpOnly: true, secure: config.production, sameSite: 'strict', path: '/', maxAge: 14 * 86400000 });
  }
  function account(req) {
    const row = store.one('SELECT * FROM accounts WHERE id=? AND user_id=?', req.params.id, req.user.id);
    if (!row) throw new AppError('Account nicht gefunden.', 404);
    return row;
  }
  function idle(a, { unresolved = true } = {}) {
    if (worker.busy.has(a.id) || otto.locks.has(a.id)) throw new AppError('Account wird gerade bearbeitet.', 409);
    if (unresolved && store.one("SELECT id FROM jobs WHERE account_id=? AND status IN ('submitting','awaiting_payment','uncertain')", a.id)) throw new AppError('Offenen Kaufversuch zuerst unter Checkouts prüfen.', 409);
  }
  function safeAccount(a) { const { secret, state, ...rest } = a; return { ...rest, hasPassword: !!secret, hasSession: !!state }; }
  function safeJob(j, detail = false) {
    const { paypal, event_id, ...rest } = j;
    return { ...rest, hasPaypal: !!paypal, ...(detail && paypal ? { paypalUrl: store.open(paypal) } : {}) };
  }
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/auth/status', (_req, res) => res.json({ setupRequired: !store.one('SELECT id FROM users LIMIT 1') }));
  app.get('/api/me', auth, (req, res) => res.json(req.user));
  app.post('/api/auth/register', authLimit, async (req, res) => {
    const username = required(req.body.username, 'Benutzername', 32);
    if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username)) throw new AppError('Benutzername: 3–32 Buchstaben, Zahlen, _ oder -.');
    const password = accountPassword(req.body.password);
    const invite = required(req.body.invite, 'Einladung oder Setup-Token', 128);
    const pw = await passwordHash(password); const userId = id();
    const isAdmin = store.transaction(() => {
      const first = !store.one('SELECT id FROM users LIMIT 1');
      if (first) {
        if (!config.setupToken || hash(invite) !== hash(config.setupToken)) throw new AppError('Setup-Token ist ungültig.', 403);
      } else {
        if (!store.one('SELECT token FROM invites WHERE token=? AND expires>? AND used=0', hash(invite), Date.now())) throw new AppError('Einladung ist ungültig oder abgelaufen.', 403);
        store.run('UPDATE invites SET used=1 WHERE token=?', hash(invite));
      }
      if (store.one('SELECT id FROM users WHERE username=?', username)) throw new AppError('Benutzername ist bereits vergeben.', 409);
      store.run('INSERT INTO users(id,username,password,admin) VALUES(?,?,?,?)', userId, username, pw, first ? 1 : 0);
      return first;
    });
    session(res, userId); res.status(201).json({ id: userId, username, admin: isAdmin ? 1 : 0 });
  });
  const dummyPassword = passwordHash('dummy-password-for-timing-only');
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const username = required(req.body.username, 'Benutzername', 32); const password = accountPassword(req.body.password);
    const user = store.one('SELECT * FROM users WHERE username=?', username);
    const match = await passwordMatches(password, user?.password || await dummyPassword);
    if (!user || !match) throw new AppError('Benutzername oder Passwort stimmt nicht.', 401);
    session(res, user.id); res.json({ id: user.id, username: user.username, admin: user.admin });
  });
  app.post('/api/auth/logout', auth, (req, res) => {
    const token = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith('desk_session='))?.slice(13);
    if (token) store.run('DELETE FROM sessions WHERE token=?', hash(token));
    res.clearCookie('desk_session', { path: '/' }); res.json({ ok: true });
  });
  app.post('/api/auth/password', auth, async (req, res) => {
    const current = accountPassword(req.body.current, 'Bisheriges Passwort');
    const next = accountPassword(req.body.password, 'Neues Passwort');
    if (!await passwordMatches(current, store.one('SELECT password FROM users WHERE id=?', req.user.id).password)) throw new AppError('Bisheriges Passwort stimmt nicht.', 403);
    store.run('UPDATE users SET password=? WHERE id=?', await passwordHash(next), req.user.id);
    store.run('DELETE FROM sessions WHERE user_id=?', req.user.id);
    session(res, req.user.id); res.json({ ok: true });
  });
  app.get('/api/status', auth, (req, res) => res.json({ ...worker.status, live: config.live, push: worker.pushEnabled, browserCount: store.all('SELECT id FROM accounts WHERE user_id=?', req.user.id).filter(a => otto.contexts.has(a.id)).length }));
  app.get('/api/history', auth, (_req, res) => res.json(store.all("SELECT u.username,j.title,j.price,j.updated AS created FROM jobs j JOIN users u ON u.id=j.user_id WHERE j.status='success' ORDER BY j.updated DESC LIMIT 100")));
  app.get('/api/accounts', auth, (req, res) => res.json(store.all('SELECT * FROM accounts WHERE user_id=? ORDER BY label', req.user.id).map(safeAccount)));
  app.post('/api/accounts', auth, (req, res) => {
    if (store.one('SELECT count(*) AS n FROM accounts WHERE user_id=?', req.user.id).n >= 20) throw new AppError('Höchstens 20 Accounts pro Benutzer.');
    const label = required(req.body.label, 'Bezeichnung', 80); const email = required(req.body.email, 'E-Mail-Adresse', 254);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('E-Mail-Adresse ist ungültig.');
    const password = req.body.password ? required(req.body.password, 'OTTO-Passwort', 200) : null;
    const accountId = id();
    store.run('INSERT INTO accounts(id,user_id,label,email,secret) VALUES(?,?,?,?,?)', accountId, req.user.id, label, email, password ? store.seal(password) : null);
    res.status(201).json(safeAccount(store.one('SELECT * FROM accounts WHERE id=?', accountId)));
  });
  app.patch('/api/accounts/:id', auth, async (req, res) => {
    const a = account(req);
    const pauseOnly = Object.keys(req.body).length === 1 && req.body.enabled === false;
    if (!pauseOnly) idle(a, { unresolved: false });
    const label = req.body.label === undefined ? a.label : required(req.body.label, 'Bezeichnung', 80);
    const payment = req.body.payment ?? a.payment;
    if (!['default', 'paypal', 'prepaid'].includes(payment)) throw new AppError('Ungültige Zahlungsart.');
    const enabled = req.body.enabled === undefined ? a.enabled : req.body.enabled === true ? 1 : 0;
    const secret = req.body.password === undefined ? a.secret : req.body.password ? store.seal(required(req.body.password, 'Passwort', 200)) : null;
    store.run('UPDATE accounts SET label=?,payment=?,enabled=?,secret=? WHERE id=?', label, payment, enabled, secret, a.id);
    res.json(safeAccount(store.one('SELECT * FROM accounts WHERE id=?', a.id)));
  });
  app.delete('/api/accounts/:id', auth, async (req, res) => {
    const a = account(req); idle(a); await otto.closeAccount(a.id);
    store.run('DELETE FROM accounts WHERE id=?', a.id); res.json({ ok: true });
  });
  app.post('/api/accounts/:id/session/start', auth, async (req, res) => { const a = account(req); idle(a); await otto.start(a); res.json({ ok: true }); });
  app.post('/api/accounts/:id/session/close', auth, async (req, res) => {
    const a = account(req); idle(a); store.run("UPDATE accounts SET enabled=0,status='offline' WHERE id=?", a.id);
    await otto.closeAccount(a.id); res.json({ ok: true });
  });
  app.get('/api/accounts/:id/session/screenshot', auth, async (req, res) => { const a = account(req); idle(a, { unresolved: false }); res.type('jpeg').send(await otto.screenshot(a)); });
  app.post('/api/accounts/:id/session/action', auth, async (req, res) => { const a = account(req); idle(a); await otto.action(a, req.body); res.json({ ok: true }); });
  app.post('/api/accounts/:id/wishlist', auth, async (req, res) => { const a = account(req); idle(a); res.json(await otto.sync(a)); });
  app.post('/api/accounts/:id/wishlist/items', auth, async (req, res) => {
    const a = account(req); idle(a);
    const variantId = required(req.body.variantId, 'Varianten-ID', 24);
    if (!/^[A-Za-z0-9]{5,24}$/.test(variantId)) throw new AppError('Bitte eine gültige Varianten-ID (SKU) angeben.');
    res.json(await otto.addWishlist(a, variantId));
  });
  app.get('/api/rules', auth, (req, res) => res.json(store.all('SELECT r.*, a.label AS account_label FROM rules r JOIN accounts a ON a.id=r.account_id WHERE r.user_id=? ORDER BY r.title', req.user.id)));
  app.post('/api/rules', auth, (req, res) => {
    const a = store.one('SELECT * FROM accounts WHERE id=? AND user_id=?', req.body.accountId, req.user.id);
    if (!a) throw new AppError('Account nicht gefunden.', 404);
    idle(a);
    const url = ottoUrl(required(req.body.url, 'Produktlink', 2000));
    if (!url.pathname.startsWith('/p/')) throw new AppError('OTTO-Produktlink erforderlich.');
    const variantId = required(req.body.variantId, 'Varianten-ID', 24);
    if (!/^[a-zA-Z0-9]{5,24}$/.test(variantId) || url.searchParams.get('variationId') !== variantId) throw new AppError('Varianten-ID muss mit variationId im Link übereinstimmen.');
    const maxPrice = cents(req.body.maxPrice); const maxShipping = cents(req.body.maxShipping ?? '0');
    if (maxPrice <= 0) throw new AppError('Preisdeckel muss größer als null sein.');
    const productId = url.pathname.match(/-([a-zA-Z0-9]{6,20})\/?$/)?.[1] || null;
    if (store.one('SELECT id FROM rules WHERE account_id=? AND variant_id=?', a.id, variantId)) throw new AppError('Für diese Variante existiert bereits eine Regel.', 409);
    const ruleId = id();
    store.run('INSERT INTO rules(id,user_id,account_id,variant_id,product_id,title,url,max_price,max_shipping) VALUES(?,?,?,?,?,?,?,?,?)', ruleId, req.user.id, a.id, variantId, productId, required(req.body.title, 'Produktname', 200), url.toString(), maxPrice, maxShipping);
    res.status(201).json({ id: ruleId });
  });
  app.patch('/api/rules/:id', auth, (req, res) => {
    const r = store.one('SELECT * FROM rules WHERE id=? AND user_id=?', req.params.id, req.user.id);
    if (!r) throw new AppError('Regel nicht gefunden.', 404);
    if (!(Object.keys(req.body).length === 1 && req.body.enabled === false)) idle({ id: r.account_id });
    const maxPrice = req.body.maxPrice === undefined ? r.max_price : cents(req.body.maxPrice);
    const shipping = req.body.maxShipping === undefined ? r.max_shipping : cents(req.body.maxShipping);
    if (maxPrice <= 0) throw new AppError('Preisdeckel muss größer als null sein.');
    const enabled = req.body.enabled === undefined ? r.enabled : req.body.enabled === true ? 1 : 0;
    if (enabled && store.one("SELECT id FROM jobs WHERE account_id=? AND variant_id=? AND status='success'", r.account_id, r.variant_id)) throw new AppError('Diese Variante wurde mit diesem Account bereits erfolgreich gekauft.');
    store.run('UPDATE rules SET max_price=?,max_shipping=?,enabled=? WHERE id=?', maxPrice, shipping, enabled, r.id); res.json({ ok: true });
  });
  app.delete('/api/rules/:id', auth, (req, res) => {
    const r = store.one('SELECT * FROM rules WHERE id=? AND user_id=?', req.params.id, req.user.id);
    if (!r) throw new AppError('Regel nicht gefunden.', 404);
    idle({ id: r.account_id }); store.run('DELETE FROM rules WHERE id=?', r.id); res.json({ ok: true });
  });
  app.get('/api/checkouts', auth, (req, res) => res.json(store.all('SELECT j.*,a.label AS account_label FROM jobs j LEFT JOIN accounts a ON a.id=j.account_id WHERE j.user_id=? ORDER BY j.created DESC LIMIT 200', req.user.id).map(j => safeJob(j))));
  function job(req) { const j = store.one('SELECT * FROM jobs WHERE id=? AND user_id=?', req.params.id, req.user.id); if (!j) throw new AppError('Checkout nicht gefunden.', 404); return j; }
  app.get('/api/checkouts/:id', auth, (req, res) => res.json(safeJob(job(req), true)));
  app.post('/api/checkouts/:id/check', auth, async (req, res) => { const j = job(req); await worker.checkPayment(j); res.json(safeJob(store.one('SELECT * FROM jobs WHERE id=?', j.id), true)); });
  app.post('/api/checkouts/:id/resolve', auth, (req, res) => {
    const j = job(req);
    if (!['uncertain', 'awaiting_payment'].includes(j.status)) throw new AppError('Checkout benötigt keine manuelle Prüfung.');
    if (worker.busy.has(j.account_id)) throw new AppError('Kaufversuch läuft noch.', 409);
    worker.update(j.id, 'reviewed', 'Vom Benutzer bei OTTO geprüft. Kein automatisch bestätigter Erfolg.');
    res.json({ ok: true });
  });
  app.get('/api/push/key', auth, (_req, res) => res.json({ publicKey: config.vapidPublic || null }));
  app.post('/api/push/subscribe', auth, (req, res) => {
    if (!worker.pushEnabled) throw new AppError('Web Push ist auf dem Server noch nicht eingerichtet.');
    const sub = req.body; let u;
    try { u = new URL(sub.endpoint); } catch { throw new AppError('Ungültiger Push-Endpunkt.'); }
    const hosts = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
    if (u.protocol !== 'https:' || u.port || u.username || u.password || !(hosts.includes(u.hostname) || u.hostname.endsWith('.notify.windows.com'))) throw new AppError('Push-Anbieter nicht unterstützt.');
    if (!/^[A-Za-z0-9_-]{80,100}={0,2}$/.test(sub.keys?.p256dh || '') || !/^[A-Za-z0-9_-]{20,30}={0,2}$/.test(sub.keys?.auth || '')) throw new AppError('Ungültige Push-Schlüssel.');
    store.run('DELETE FROM subscriptions WHERE endpoint_hash=?', hash(sub.endpoint));
    store.run('INSERT INTO subscriptions(id,user_id,endpoint_hash,payload) VALUES(?,?,?,?)', id(), req.user.id, hash(sub.endpoint), store.seal({ endpoint: sub.endpoint, keys: sub.keys }));
    res.json({ ok: true });
  });
  app.post('/api/push/unsubscribe', auth, (req, res) => {
    if (typeof req.body.endpoint !== 'string') throw new AppError('Push-Endpunkt fehlt.');
    store.run('DELETE FROM subscriptions WHERE user_id=? AND endpoint_hash=?', req.user.id, hash(req.body.endpoint)); res.json({ ok: true });
  });
  app.post('/api/admin/invites', auth, admin, (_req, res) => { const token = id() + id(); store.run('INSERT INTO invites(token,expires) VALUES(?,?)', hash(token), Date.now() + 48 * 3600000); res.json({ token, expiresInHours: 48 }); });
  app.post('/api/admin/test-signal', auth, admin, async (req, res) => { const text = required(req.body.text, 'Discord-Beispiel', 16000); res.json({ queued: await worker.signal(`test:${id()}`, text) }); });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpunkt nicht gefunden.' }));
  app.use(express.static(resolve('public'), { etag: true, maxAge: 0 }));
  app.get(['/','/accounts','/products','/checkouts','/checkouts/:id','/settings'], (_req, res) => res.sendFile(resolve('public/index.html')));
  app.use((error, _req, res, _next) => {
    if (error.status) return res.status(error.status).json({ error: error.message });
    res.status(500).json({ error: 'Aktion fehlgeschlagen. Einstellungen und Serverkonfiguration prüfen.' });
  });
  return app;
}
