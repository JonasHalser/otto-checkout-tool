import { chromium } from 'playwright';
import { AppError, assertSnapshot, paypalUrl } from './domain.js';

const OTTO = 'https://www.otto.de';
const wish = '/wishlist-view/';
export function isOtto(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && (u.hostname === 'otto.de' || u.hostname.endsWith('.otto.de')); } catch { return false; }
}
// Runs inside the browser; only reads product, price and payment fields.
export function readSnapshot(checkout) {
  const q = (el, selector) => el.querySelector(selector);
  const money = text => {
    const m = String(text).match(/(?:^|[^\d.,])(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/);
    return m ? Number(m[1].replaceAll('.', '').replace(',', '.')) * 100 : NaN;
  };
  const roots = [...document.querySelectorAll(checkout ? '.or_checkoutItem[data-variation]' : '[data-qa="basketItemWrapper"]')];
  const items = roots.map(el => ({
    variantId: checkout ? el.getAttribute('data-variation') : q(el, 'input[name="variationId"]')?.value,
    quantity: Number(checkout ? el.getAttribute('data-quantity') : q(el, '[data-qa="changeQuantity"]')?.getAttribute('value')),
    price: Math.round(checkout ? money(q(el, '[data-qa="priceLarge"]')?.textContent) : Number(q(el, '[data-qa="pricingItem"]')?.getAttribute('retail-price'))),
    title: (q(el, '[data-qa="itemTextLink"], [data-qa="articleNameLink"]')?.getAttribute('aria-label') || q(el, '[data-qa="articleName"]')?.textContent || '').trim()
  }));
  const selectedServices = [...document.querySelectorAll('[data-qa="or_itemService__serviceCheckbox"]')].some(el => el.checked);
  const preselected = [...document.querySelectorAll('[data-serviceid][data-preselected="true"]')].some(el => !q(el, 'input[type="checkbox"]') || q(el, 'input[type="checkbox"]').checked);
  const paymentBreak = document.querySelector('[data-qa="or_paymentBreak__checkbox"]');
  return {
    items, services: selectedServices || preselected || !!(paymentBreak && (paymentBreak.hasAttribute('checked') || paymentBreak.checked)),
    total: Math.round(money(document.querySelector('[data-qa="grandTotalAmount"]')?.textContent)),
    payment: document.querySelector('[data-qa="paymentText"]')?.textContent?.trim() || ''
  };
}

export class OttoBrowser {
  constructor(store, options = {}) { this.store = store; this.options = options; this.contexts = new Map(); this.locks = new Set(); }
  async locked(accountId, fn) {
    if (this.locks.has(accountId)) throw new AppError('Dieser Account wird gerade bearbeitet.', 409);
    this.locks.add(accountId);
    try { return await fn(); } finally { this.locks.delete(accountId); }
  }
  async get(account) {
    if (this.closing) throw new AppError('Browser wird heruntergefahren.', 503);
    let entry = this.contexts.get(account.id);
    if (entry && !entry.page.isClosed()) return entry;
    if (this.contexts.size >= (this.options.maxAccounts || 10)) throw new AppError('Browser-Limit erreicht. Nicht benötigte Sitzung schließen.', 409);
    if (!this.browser?.isConnected()) this.browser = await chromium.launch({ headless: true, chromiumSandbox: process.platform === 'linux' && process.env.CHROMIUM_SANDBOX !== 'false' });
    const context = await this.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'de-DE', storageState: account.state ? this.store.open(account.state) : undefined, acceptDownloads: false });
    await context.route('**/*', route => {
      const request = route.request();
      // Browser control cannot turn into a proxy to arbitrary destinations.
      if (request.isNavigationRequest() && request.frame() === request.frame().page().mainFrame() && !isOtto(request.url()) && !paypalUrl(request.url())) return route.abort();
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    entry = { context, page };
    this.contexts.set(account.id, entry);
    context.on('close', () => this.contexts.delete(account.id));
    return entry;
  }
  async save(account, entry, status = 'ready', message = null) {
    this.store.run('UPDATE accounts SET state=?,status=?,message=?,checked=CURRENT_TIMESTAMP WHERE id=?', this.store.seal(await entry.context.storageState()), status, message, account.id);
  }
  async loggedIn(page) {
    return isOtto(page.url()) && await page.locator('[data-qa="fti-fly-icon-logged-in-badge"], [data-qa="fti-fly-logout-button"]').count() > 0;
  }
  async start(account) {
    return this.locked(account.id, async () => {
      const entry = await this.get(account);
      await entry.page.goto(OTTO + wish, { waitUntil: 'domcontentloaded' });
      if (await this.loggedIn(entry.page)) { await this.save(account, entry); return; }
      // Login markup was not supplied: auto-fill only unambiguous visible fields.
      const email = entry.page.locator('input[type="email"]:visible');
      if (await email.count() === 1) await email.fill(account.email);
      const password = entry.page.locator('input[type="password"]:visible');
      if (account.secret && await password.count() === 1) await password.fill(this.store.open(account.secret));
      this.store.run("UPDATE accounts SET status='login_required',message='Login in der Browseransicht abschließen.' WHERE id=?", account.id);
    });
  }
  async sync(account) {
    return this.locked(account.id, async () => {
      const entry = await this.get(account);
      await entry.page.goto(OTTO + wish, { waitUntil: 'domcontentloaded' });
      await entry.page.locator('.wl_wishlistItem[data-variation-id], [data-qa="fti-fly-logout-button"]').first().waitFor().catch(() => {});
      if (!await this.loggedIn(entry.page)) {
        await this.save(account, entry, 'login_required', 'OTTO-Login erforderlich.');
        throw new AppError('Sitzung abgelaufen. Bitte in der Browseransicht anmelden.');
      }
      const products = await entry.page.locator('.wl_wishlistItem[data-variation-id]').evaluateAll(elements => elements.map(el => ({
        variantId: el.getAttribute('data-variation-id'),
        title: [el.querySelector('.wl_wishlistItem__brand')?.textContent?.trim(), el.querySelector('[data-qa="wl_wishlistItem__name"]')?.textContent?.trim()].filter(Boolean).join(' '),
        url: el.querySelector('a[href*="/p/"]')?.href,
        price: Number(el.getAttribute('data-retail-price')),
        available: el.getAttribute('data-status') !== 'soldout'
      })));
      await this.save(account, entry);
      return products;
    });
  }
  async addWishlist(account, variantId) {
    if (typeof variantId !== 'string' || !/^[A-Za-z0-9]{5,24}$/.test(variantId)) throw new AppError('Bitte eine gültige Varianten-ID (SKU) angeben.');
    return this.locked(account.id, async () => {
      const entry = await this.get(account);
      const page = entry.page;
      await page.goto(OTTO + wish, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-qa="fti-fly-icon-logged-in-badge"], [data-qa="fti-fly-logout-button"]').first().waitFor().catch(() => {});
      if (!await this.loggedIn(page) || new URL(page.url()).origin !== OTTO) {
        await this.save(account, entry, 'login_required', 'Zum Hinzufügen bitte zuerst bei OTTO anmelden.');
        throw new AppError('Bitte zuerst die OTTO-Sitzung öffnen und anmelden.');
      }
      const item = page.locator(`.wl_wishlistItem[data-variation-id="${variantId}"]`);
      const alreadyPresent = await item.count() > 0;
      if (!alreadyPresent) {
        const result = await page.evaluate(async variationId => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 15000);
          try {
            // User-provided request: only item.variationId is substituted.
            const response = await fetch('https://www.otto.de/wishlist-view/item', {
              headers: {
                accept: '*/*',
                'accept-language': 'de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7,nl;q=0.6',
                'content-type': 'application/json',
                priority: 'u=1, i'
              },
              referrer: 'https://www.otto.de/p/playstation-5-playstation-vr2-sensetm-controller-ladestation-C1737533741/',
              body: JSON.stringify({ item: { variationId, qualified: true }, client: 'ProductDetailPage', sourceUrl: '/p/playstation-5-playstation-vr2-sensetm-controller-ladestation-C1737533741/', operation: 'ADD', eventMergeId: 'wXKECIbVh0' }),
              method: 'POST', mode: 'cors', credentials: 'include', signal: controller.signal
            });
            return { ok: response.ok, status: response.status, redirected: response.redirected };
          } catch { return { ok: false, status: 0 }; }
          finally { clearTimeout(timer); }
        }, variantId);
        if (!result.ok || result.redirected) {
          if ([401, 403].includes(result.status)) {
            await this.save(account, entry, 'login_required', 'OTTO hat die Merklisten-Anfrage abgelehnt. Bitte Sitzung prüfen.');
          }
          throw new AppError(result.status ? `OTTO hat das Hinzufügen nicht bestätigt (HTTP ${result.status}). Bitte Sitzung und Varianten-ID prüfen.` : 'OTTO-Anfrage fehlgeschlagen oder Zeitlimit erreicht. Bitte Merkliste vor erneutem Versuch prüfen.', 502);
        }
        await page.reload({ waitUntil: 'domcontentloaded' });
        try { await item.waitFor({ state: 'attached' }); }
        catch { throw new AppError('OTTO hat die Anfrage angenommen, die Variante wurde auf der Merkliste aber noch nicht bestätigt. Bitte Merkliste prüfen.', 502); }
      }
      await this.save(account, entry);
      return { variantId, alreadyPresent, confirmed: true };
    });
  }
  async removeServices(page) {
    for (const checkbox of await page.locator('[data-qa="or_itemService__serviceCheckbox"]:visible').all()) {
      if (await checkbox.isChecked()) await checkbox.uncheck();
    }
    const pause = page.locator('[data-qa="or_paymentBreak__checkbox"]:visible');
    if (await pause.count() && await pause.evaluate(el => el.hasAttribute('checked') || el.checked)) await pause.click();
  }
  async snapshot(page, checkout) {
    await page.locator('[data-qa="grandTotalAmount"]').first().waitFor();
    return page.evaluate(readSnapshot, checkout);
  }
  async checkout(account, rule, { live, beforeSubmit, onPaypal }) {
    return this.locked(account.id, async () => {
      const e = await this.get(account); const page = e.page;
      await page.goto(OTTO + '/order/basket', { waitUntil: 'domcontentloaded' });
      // Existing goods are never silently removed or included.
      if (await page.locator('[data-qa="basketItemWrapper"]').count()) throw new AppError('Warenkorb ist nicht leer. Bitte zuerst manuell prüfen und leeren.');
      await page.goto(OTTO + wish, { waitUntil: 'domcontentloaded' });
      if (!await this.loggedIn(page)) throw new AppError('OTTO-Sitzung ist nicht angemeldet.');
      const item = page.locator(`.wl_wishlistItem[data-variation-id="${rule.variant_id}"]`);
      if (await item.count() !== 1) throw new AppError('Variante fehlt auf der Merkliste.');
      const price = Number(await item.getAttribute('data-retail-price'));
      if (!Number.isSafeInteger(price) || price <= 0 || price > rule.max_price) throw new AppError('Merklistenpreis überschreitet den Preisdeckel.');
      const add = item.locator('[data-qa="wl_wishlistItem__basketButton"]');
      if (!await add.isVisible()) throw new AppError('Produkt aktuell nicht bestellbar.');
      await add.click();
      await item.locator('[data-qa="wl_wishlistItem__goToBasketButton"]:visible').waitFor();
      await page.goto(OTTO + '/order/basket', { waitUntil: 'domcontentloaded' });
      await this.removeServices(page);
      assertSnapshot(await this.snapshot(page, false), rule);
      await page.locator('[data-qa="checkoutButtonTop"]:visible').first().click();
      await page.locator('[data-qa="checkoutNow"]:visible').first().waitFor();
      if (account.payment !== 'default') {
        await page.locator('[data-qa="changePayment"]:visible').first().click();
        await page.locator(account.payment === 'paypal' ? '#pay_method-PayPal' : '#pay_method-Prepayment').check();
        await page.locator('[data-qa="saveButton"]:visible').first().click();
        await page.locator('[data-qa="checkoutNow"]:visible').first().waitFor();
      }
      await this.removeServices(page);
      const snapshot = await this.snapshot(page, true);
      const finalItem = assertSnapshot(snapshot, rule, true);
      const isPaypal = /paypal/i.test(snapshot.payment);
      if (account.payment === 'paypal' && !isPaypal || account.payment === 'prepaid' && !/vorkasse/i.test(snapshot.payment)) throw new AppError('Gewählte Zahlungsart wurde nicht übernommen.');
      if (!live) { await this.save(account, e); return { status: 'dry_run', price: finalItem.price, total: snapshot.total, payment: snapshot.payment, message: 'Testlauf erfolgreich. Kein Kauf ausgelöst; Produkt liegt im Warenkorb.' }; }
      // Re-read after all asynchronous setup, then durably mark before clicking.
      assertSnapshot(await this.snapshot(page, true), rule, true);
      beforeSubmit({ price: finalItem.price, total: snapshot.total, payment: snapshot.payment, title: finalItem.title || rule.title });
      let captured = null;
      const capture = request => { if (request.isNavigationRequest() && request.frame() === request.frame().page().mainFrame() && paypalUrl(request.url())) captured ||= request.url(); };
      e.context.on('request', capture);
      try {
        await page.locator('[data-qa="checkoutNow"]:visible').first().click({ noWaitAfter: true });
        const until = Date.now() + 45000;
        while (Date.now() < until) {
          if (captured) { await onPaypal(captured); return { status: 'awaiting_payment', price: finalItem.price, total: snapshot.total, payment: snapshot.payment, message: 'PayPal-Link bereit. Zahlung selbst abschließen.' }; }
          if (await this.confirmed(e)) return { status: 'success', price: finalItem.price, total: snapshot.total, payment: snapshot.payment, message: 'Bestätigung auf OTTO erkannt.' };
          await new Promise(r => setTimeout(r, 500));
        }
        throw new AppError(isPaypal ? 'Keine PayPal-Weiterleitung erkannt. Bestellung vor erneutem Versuch prüfen.' : 'Keine eindeutige Bestellbestätigung erkannt. Bestellung bei OTTO prüfen.');
      } finally { e.context.off('request', capture); }
    });
  }
  async confirmed(entry) {
    for (const page of entry.context.pages()) {
      if (!isOtto(page.url()) || !/\/order\/.*(?:confirmation|thank|success)/i.test(new URL(page.url()).pathname)) continue;
      if (await page.getByRole('heading', { name: /^(?:Vielen Dank für (?:deine|Ihre) Bestellung|Deine Bestellung ist (?:bei uns )?eingegangen)[.!]?$/i }).count()) return true;
    }
    return false;
  }
  async screenshot(account) {
    return this.locked(account.id, async () => {
      const e = await this.get(account);
      if (!isOtto(e.page.url())) throw new AppError('Browseransicht erst über „Sitzung starten“ öffnen.');
      return e.page.screenshot({ type: 'jpeg', quality: 75 });
    });
  }
  async action(account, action) {
    return this.locked(account.id, async () => {
      const e = await this.get(account);
      if (!isOtto(e.page.url())) throw new AppError('Browsersteuerung ist nur auf OTTO verfügbar.');
      if (action.type === 'click' && Number.isFinite(action.x) && Number.isFinite(action.y) && action.x >= 0 && action.x <= 1280 && action.y >= 0 && action.y <= 900) await e.page.mouse.click(action.x, action.y);
      else if (action.type === 'text' && typeof action.text === 'string' && action.text.length <= 1000) await e.page.keyboard.insertText(action.text);
      else if (action.type === 'key' && ['Tab', 'Enter', 'Backspace', 'Escape', 'ControlOrMeta+A'].includes(action.key)) await e.page.keyboard.press(action.key);
      else if (action.type === 'scroll' && [-600, 600].includes(action.y)) await e.page.mouse.wheel(0, action.y);
      else throw new AppError('Ungültige Browseraktion.');
      await this.save(account, e, await this.loggedIn(e.page) ? 'ready' : 'login_required');
    });
  }
  async closeAccount(accountId) { const e = this.contexts.get(accountId); if (e) await e.context.close(); }
  async close() { this.closing = true; if (this.browser) await this.browser.close(); }
}
