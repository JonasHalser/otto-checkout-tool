import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { hash } from '../server/store.js';

const dbPath = resolve(process.env.DATA_DIR || './data', 'checkout.sqlite');
if (!existsSync(dbPath)) throw new Error('Datenbank fehlt. Zuerst das Tool starten.');
const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA busy_timeout=5000;');
  const token = 'invite-' + randomBytes(16).toString('hex');
  const expires = Date.now() + 48 * 3600000;
  db.prepare('INSERT INTO invites(token,expires) VALUES(?,?)').run(hash(token), expires);
  console.log(`Einladungscode: ${token}`);
  console.log('Einmal verwendbar, 48 Stunden gültig.');
  if (!db.prepare('SELECT id FROM users LIMIT 1').get()) console.log('Zuerst den ersten Administrator mit dem ursprünglichen Setup-Token registrieren. Danach diesen Einladungscode nutzen.');
} finally { db.close(); }
