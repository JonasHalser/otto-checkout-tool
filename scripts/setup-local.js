import { existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import webpush from 'web-push';

if (existsSync('.env')) {
  console.log('Vorhandene .env bleibt erhalten. Für lokale Einstellungen siehe README.');
} else {
  const vapid = webpush.generateVAPIDKeys();
  const setupToken = 'local-' + randomBytes(12).toString('hex');
  const values = {
    NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '3000', APP_ORIGIN: 'http://localhost:3000',
    DATA_DIR: './data', ENCRYPTION_KEY: randomBytes(32).toString('base64'), SETUP_TOKEN: setupToken,
    VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:local@example.invalid',
    ALLOW_LIVE_CHECKOUT: 'false', TRUST_PROXY: '0', MAX_BROWSER_ACCOUNTS: '10',
    ...(existsSync(resolve('.cache/playwright')) ? { PLAYWRIGHT_BROWSERS_PATH: './.cache/playwright' } : {})
  };
  writeFileSync('.env', Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Lokale .env erstellt. Echtkäufe sind deaktiviert.');
  console.log(`Registrierungs-Setup-Token: ${setupToken}`);
  console.log('Start: npm run dev – http://localhost:3000');
}
