export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function required(value, name, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new AppError(`${name} fehlt oder ist ungültig.`);
  return value.trim();
}
export function cents(value) {
  if (typeof value === 'number') value = String(value);
  if (typeof value !== 'string' || !/^\d{1,7}(?:[.,]\d{1,2})?$/.test(value.trim())) throw new AppError('Betrag bitte als Zahl mit höchstens zwei Nachkommastellen angeben.');
  const [euros, decimals = ''] = value.trim().replace(',', '.').split('.');
  return Number(euros) * 100 + Number(decimals.padEnd(2, '0'));
}
export function germanMoney(text) {
  const m = String(text).match(/(?:^|[^\d.,])(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})\s*(?:€|EUR)?/);
  if (!m) throw new AppError('Preis auf OTTO nicht eindeutig lesbar.');
  return cents(m[1].replaceAll('.', ''));
}
export function ottoUrl(value) {
  let u; try { u = new URL(value); } catch { throw new AppError('Ungültiger OTTO-Link.'); }
  if (u.protocol !== 'https:' || !['otto.de', 'www.otto.de'].includes(u.hostname) || u.username || u.password || u.port) throw new AppError('Nur direkte HTTPS-Links auf otto.de sind erlaubt.');
  return u;
}
export function paypalUrl(value) {
  try { const u = new URL(value); return u.protocol === 'https:' && (u.hostname === 'paypal.com' || u.hostname.endsWith('.paypal.com')) && !u.username && !u.password && !u.port; } catch { return false; }
}
export function parseSignals(text) {
  const signals = new Map();
  for (const raw of String(text).match(/https:\/\/(?:www\.)?otto\.de\/p\/[^\s<>"\]]+/gi) || []) {
    try {
      const u = ottoUrl(raw.replace(/[),;]+$/, ''));
      const variant = u.searchParams.get('variationId');
      const product = u.pathname.match(/-([A-Za-z0-9]{6,20})\/?$/)?.[1];
      if (variant && /^[A-Za-z0-9]{5,24}$/.test(variant)) signals.set(`v:${variant}`, { variantId: variant });
      else if (product) signals.set(`p:${product}`, { productId: product });
    } catch { /* foreign or malformed URLs are not signals */ }
  }
  if (/(?:https:\/\/)?(?:www\.)?otto\.de(?:[\s/]|$)/i.test(text)) {
    for (const m of String(text).matchAll(/(?:variation(?:Id|s?[\s-]*id)?|varianten?[\s-]*id|artikel(?:nummer|[\s-]*id)|product[\s-]*id|SKU)\s*[:=#]?\s*([A-Za-z0-9]{6,24})\b/gi)) {
      const variant = /^(?:vari|SKU)/i.test(m[0]);
      signals.set(`${variant ? 'v' : 'p'}:${m[1]}`, variant ? { variantId: m[1] } : { productId: m[1] });
    }
  }
  return [...signals.values()];
}
export function assertSnapshot(s, rule, checkout = false) {
  if (s.items.length !== 1 || s.items[0].variantId !== rule.variant_id || s.items[0].quantity !== 1) throw new AppError('Warenkorb muss ausschließlich die gewählte Variante in Menge 1 enthalten.');
  const item = s.items[0];
  if (!Number.isSafeInteger(item.price) || item.price <= 0 || item.price > rule.max_price) throw new AppError('Produktpreis liegt über dem Preisdeckel oder ist nicht lesbar.');
  if (s.services) throw new AppError('Zusatzleistungen sind noch ausgewählt.');
  if (!Number.isSafeInteger(s.total) || s.total < item.price || s.total > item.price + rule.max_shipping) throw new AppError('Gesamtpreis oder Versandkosten überschreiten das Limit.');
  if (checkout && !s.payment) throw new AppError('Zahlungsart nicht lesbar.');
  return item;
}
