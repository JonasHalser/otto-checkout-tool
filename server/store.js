import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, createHash, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCb);
export const hash = value => createHash('sha256').update(value).digest('hex');
export const id = () => randomBytes(16).toString('hex');
export async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}
export async function passwordMatches(password, stored) {
  const [salt, hex] = stored.split(':');
  return timingSafeEqual(await scrypt(password, salt, 64), Buffer.from(hex, 'hex'));
}
export function createStore(dir, keyValue) {
  const key = Buffer.from(keyValue || '', 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY muss ein Base64-kodierter Schlüssel mit 32 Bytes sein. npm run setup:keys ausführen.');
  mkdirSync(resolve(dir), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(resolve(dir, 'checkout.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, expires INTEGER);
    CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY, expires INTEGER, used INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, label TEXT NOT NULL, email TEXT NOT NULL, secret TEXT, state TEXT, payment TEXT DEFAULT 'default', enabled INTEGER DEFAULT 0, status TEXT DEFAULT 'offline', checked TEXT, message TEXT);
    CREATE TABLE IF NOT EXISTS rules(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, variant_id TEXT NOT NULL, product_id TEXT, title TEXT NOT NULL, url TEXT NOT NULL, max_price INTEGER NOT NULL, max_shipping INTEGER NOT NULL DEFAULT 0, enabled INTEGER DEFAULT 0, UNIQUE(account_id, variant_id));
    CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL, rule_id TEXT REFERENCES rules(id) ON DELETE SET NULL, event_id TEXT, variant_id TEXT NOT NULL, title TEXT NOT NULL, price INTEGER, total INTEGER, payment TEXT, status TEXT NOT NULL, message TEXT, paypal TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP, updated TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS subscriptions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, endpoint_hash TEXT UNIQUE NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(user_id,created);
    CREATE INDEX IF NOT EXISTS rules_owner ON rules(user_id);
  `);
  const store = {
    db,
    run: (sql, ...args) => db.prepare(sql).run(...args),
    one: (sql, ...args) => db.prepare(sql).get(...args),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    seal(value) {
      const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    open(value) {
      const b = Buffer.from(value, 'base64'); const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      decipher.setAuthTag(b.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)), decipher.final()]).toString());
    },
    transaction(fn) { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  };
  // A crash after the buy click must never cause an automatic second purchase.
  store.run("UPDATE rules SET enabled=0 WHERE id IN (SELECT rule_id FROM jobs WHERE status IN ('submitting','uncertain','awaiting_payment','success'))");
  store.run("UPDATE jobs SET status='uncertain', message='Serverneustart nach Kaufversuch. Bestellung bei OTTO prüfen.', updated=CURRENT_TIMESTAMP WHERE status='submitting'");
  store.run("UPDATE jobs SET status='interrupted', message='Vor dem Kauf unterbrochen.', updated=CURRENT_TIMESTAMP WHERE status IN ('queued','running')");
  store.run("UPDATE accounts SET status='offline'");
  return store;
}
