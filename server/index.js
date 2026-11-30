import { createStore } from './store.js';
import { OttoBrowser } from './otto.js';
import { Worker } from './worker.js';
import { createApp } from './app.js';

const origin = new URL(process.env.APP_ORIGIN || 'http://localhost:3000').origin;
const production = process.env.NODE_ENV === 'production';
if (production && !origin.startsWith('https://')) throw new Error('APP_ORIGIN muss in Produktion HTTPS verwenden.');
const config = {
  origin, production, live: process.env.ALLOW_LIVE_CHECKOUT === 'true', setupToken: process.env.SETUP_TOKEN,
  trustProxy: process.env.TRUST_PROXY === '1' ? 1 : false,
  discordToken: process.env.DISCORD_BOT_TOKEN, channel: process.env.DISCORD_CHANNEL_ID,
  vapidPublic: process.env.VAPID_PUBLIC_KEY, vapidPrivate: process.env.VAPID_PRIVATE_KEY, vapidSubject: process.env.VAPID_SUBJECT
};
const store = createStore(process.env.DATA_DIR || './data', process.env.ENCRYPTION_KEY);
const otto = new OttoBrowser(store, { maxAccounts: Number(process.env.MAX_BROWSER_ACCOUNTS || 10) });
const worker = new Worker(store, otto, config);
const app = createApp(store, otto, worker, config);
const server = app.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => {
  console.log(`Checkout Desk läuft auf ${origin} (${config.live ? 'Echtkauf aktiviert' : 'Testmodus'})`);
  void worker.start();
});
const cleanup = setInterval(() => {
  store.run('DELETE FROM sessions WHERE expires<?', Date.now());
  store.run('DELETE FROM invites WHERE expires<? OR used=1', Date.now());
  store.run("UPDATE jobs SET paypal=NULL WHERE paypal IS NOT NULL AND updated < datetime('now','-7 days')");
  store.run("DELETE FROM events WHERE created < datetime('now','-30 days')");
}, 3600000);
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true; clearInterval(cleanup);
  server.close(); await worker.stop(); store.db.close();
}
process.on('SIGTERM', () => { void stop(); });
process.on('SIGINT', () => { void stop(); });
