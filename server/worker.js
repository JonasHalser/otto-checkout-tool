import { Client, GatewayIntentBits, Events } from 'discord.js';
import webpush from 'web-push';
import { id } from './store.js';
import { parseSignals } from './domain.js';
import { AppError } from './domain.js';

export class Worker {
  constructor(store, otto, options = {}) {
    this.store = store; this.otto = otto; this.options = options;
    this.status = { discord: 'unconfigured', lastSignal: null, lastError: null };
    this.busy = new Set(); this.running = new Set(); this.timers = []; this.stopped = false;
    this.pushEnabled = !!(options.vapidPublic && options.vapidPrivate && options.vapidSubject);
    if (this.pushEnabled) webpush.setVapidDetails(options.vapidSubject, options.vapidPublic, options.vapidPrivate);
  }
  async notify(userId, jobId) {
    if (!this.pushEnabled) return;
    for (const s of this.store.all('SELECT * FROM subscriptions WHERE user_id=?', userId)) {
      try { await webpush.sendNotification(this.store.open(s.payload), JSON.stringify({ title: 'PayPal bereit', body: 'Dein privater Checkout-Link ist verfügbar.', url: `/checkouts/${jobId}` }), { TTL: 300, timeout: 10000 }); }
      catch (e) { if ([404, 410].includes(e.statusCode)) this.store.run('DELETE FROM subscriptions WHERE id=?', s.id); else this.status.lastError = 'Push-Zustellung fehlgeschlagen.'; }
    }
  }
  async signal(eventId, text) {
    const signals = parseSignals(text);
    if (!signals.length || this.stopped) return 0;
    const inserted = this.store.run('INSERT OR IGNORE INTO events(id) VALUES(?)', eventId);
    if (!inserted.changes) return 0;
    this.status.lastSignal = new Date().toISOString();
    let count = 0;
    for (const rule of this.store.all('SELECT r.* FROM rules r JOIN accounts a ON a.id=r.account_id WHERE r.enabled=1 AND a.enabled=1')) {
      if (!signals.some(s => s.variantId ? s.variantId === rule.variant_id : s.productId === rule.product_id)) continue;
      if (this.store.one("SELECT id FROM jobs WHERE account_id=? AND variant_id=? AND status IN ('queued','running','submitting','awaiting_payment','uncertain','success')", rule.account_id, rule.variant_id)) continue;
      const jobId = id();
      this.store.run("INSERT INTO jobs(id,user_id,account_id,rule_id,event_id,variant_id,title,status) VALUES(?,?,?,?,?,?,?,'queued')", jobId, rule.user_id, rule.account_id, rule.id, eventId, rule.variant_id, rule.title);
      count++;
    }
    void this.drain(); return count;
  }
  async drain() {
    if (this.stopped) return;
    for (const job of this.store.all("SELECT * FROM jobs WHERE status='queued' ORDER BY created")) {
      if (this.busy.has(job.account_id) || this.otto.locks.has(job.account_id)) continue;
      if (this.store.one("SELECT id FROM jobs WHERE account_id=? AND status IN ('awaiting_payment','uncertain')", job.account_id)) continue;
      this.busy.add(job.account_id);
      const task = this.run(job).finally(() => { this.busy.delete(job.account_id); this.running.delete(task); });
      this.running.add(task);
      void task.catch(() => { this.status.lastError = 'Checkout-Verarbeitung fehlgeschlagen.'; });
    }
  }
  async run(job) {
    const a = this.store.one('SELECT * FROM accounts WHERE id=?', job.account_id);
    const r = this.store.one('SELECT * FROM rules WHERE id=?', job.rule_id);
    if (!a?.enabled || !r?.enabled) { this.update(job.id, 'cancelled', 'Account oder Regel pausiert.'); return; }
    this.update(job.id, 'running', 'Produkt und Checkout werden geprüft.');
    try {
      const result = await this.otto.checkout(a, r, {
        live: this.options.live && !job.event_id.startsWith('test:'),
        beforeSubmit: values => {
          // Atomic purchase fence survives restarts and Discord redelivery.
          this.store.transaction(() => {
            if (!this.store.one('SELECT enabled FROM accounts WHERE id=?', a.id)?.enabled || !this.store.one('SELECT enabled FROM rules WHERE id=?', r.id)?.enabled) throw new AppError('Account oder Regel wurde vor dem Kauf pausiert.');
            this.store.run("UPDATE jobs SET status='submitting',price=?,total=?,payment=?,title=?,updated=CURRENT_TIMESTAMP WHERE id=?", values.price, values.total, values.payment, values.title || r.title, job.id);
            this.store.run('UPDATE rules SET enabled=0 WHERE id=?', r.id);
          });
        },
        onPaypal: async url => {
          this.store.run("UPDATE jobs SET paypal=?,status='awaiting_payment',updated=CURRENT_TIMESTAMP WHERE id=?", this.store.seal(url), job.id);
          await this.notify(job.user_id, job.id);
        }
      });
      this.store.run('UPDATE jobs SET status=?,message=?,price=?,total=?,payment=?,updated=CURRENT_TIMESTAMP WHERE id=?', result.status, result.message, result.price, result.total, result.payment, job.id);
    } catch (error) {
      const current = this.store.one('SELECT status FROM jobs WHERE id=?', job.id);
      // Never include arbitrary Playwright errors; they may contain session URLs.
      const message = error.status ? error.message : 'Browseraktion fehlgeschlagen. Sitzung und OTTO-Seite prüfen.';
      this.update(job.id, ['submitting','awaiting_payment'].includes(current.status) ? 'uncertain' : 'failed', message);
    }
  }
  update(jobId, status, message) { this.store.run('UPDATE jobs SET status=?,message=?,updated=CURRENT_TIMESTAMP WHERE id=?', status, message, jobId); }
  async maintenance() {
    for (const a of this.store.all('SELECT * FROM accounts WHERE enabled=1')) {
      if (this.stopped) break;
      if (this.busy.has(a.id) || this.otto.locks.has(a.id)) continue;
      if (this.store.one("SELECT id FROM jobs WHERE account_id=? AND status IN ('running','submitting','uncertain','awaiting_payment')", a.id)) continue;
      try { await this.otto.sync(a); } catch { this.store.run("UPDATE accounts SET status='login_required',message='Sitzung konnte nicht erneuert werden. Bitte prüfen.' WHERE id=?", a.id); }
    }
  }
  async checkPayment(job) {
    const entry = this.otto.contexts.get(job.account_id);
    if (entry && !this.otto.locks.has(job.account_id) && await this.otto.confirmed(entry)) this.update(job.id, 'success', 'Bestätigung auf OTTO erkannt.');
  }
  async start() {
    this.timers.push(setInterval(() => { void this.drain(); }, 2000));
    const maintain = () => {
      if (this.maintenanceTask || this.stopped) return;
      this.maintenanceTask = this.maintenance().catch(() => { this.status.lastError = 'Sitzungsprüfung fehlgeschlagen.'; }).finally(() => { this.maintenanceTask = null; });
    };
    this.timers.push(setInterval(maintain, 3600000));
    this.timers.push(setInterval(() => {
      for (const j of this.store.all("SELECT * FROM jobs WHERE status='awaiting_payment'")) void this.checkPayment(j).catch(() => {});
    }, 15000));
    maintain();
    if (!this.options.discordToken || !this.options.channel) return;
    this.status.discord = 'connecting';
    this.client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
    this.client.once(Events.ClientReady, () => { this.status.discord = 'connected'; this.status.lastError = null; });
    this.client.on(Events.Error, () => { this.status.lastError = 'Discord-Verbindung gestört.'; });
    this.client.on(Events.ShardDisconnect, () => { this.status.discord = 'disconnected'; });
    this.client.on(Events.ShardResume, () => { this.status.discord = 'connected'; });
    this.client.on(Events.MessageCreate, message => {
      if (message.channelId !== this.options.channel) return;
      const parts = [message.content];
      for (const embed of message.embeds) {
        parts.push(embed.url || '', embed.title || '', embed.description || '');
        for (const field of embed.fields || []) parts.push(`${field.name}: ${field.value}`);
      }
      // No send/edit/react API is used anywhere in this listener.
      void this.signal(`discord:${message.id}`, parts.join('\n')).catch(() => { this.status.lastError = 'Discord-Signal konnte nicht verarbeitet werden.'; });
    });
    try { await this.client.login(this.options.discordToken); }
    catch { this.status.discord = 'error'; this.status.lastError = 'Discord-Token, Kanalzugriff und Message Content Intent prüfen.'; }
  }
  async stop() { this.stopped = true; this.timers.forEach(clearInterval); this.client?.destroy(); await this.otto.close(); await Promise.allSettled([...this.running, this.maintenanceTask]); }
}
