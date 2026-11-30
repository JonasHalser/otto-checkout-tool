(() => {
  const storageKey = 'checkout-desk-theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = 'system';
  try { const saved = localStorage.getItem(storageKey); if (['light', 'dark', 'system'].includes(saved)) preference = saved; } catch {}
  const current = () => preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
  const apply = () => {
    document.documentElement.dataset.theme = current();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', current() === 'dark' ? '#151326' : '#f6f7fb');
    window.dispatchEvent(new Event('checkout-theme-change'));
  };
  window.CheckoutTheme = {
    get: () => preference,
    current,
    set(value) {
      if (!['light', 'dark', 'system'].includes(value)) return;
      preference = value;
      try { localStorage.setItem(storageKey, value); } catch {}
      apply();
    },
    toggle() { this.set(current() === 'dark' ? 'light' : 'dark'); }
  };
  system.addEventListener('change', () => { if (preference === 'system') apply(); });
  window.addEventListener('storage', event => {
    if (event.key !== storageKey) return;
    preference = ['light', 'dark', 'system'].includes(event.newValue) ? event.newValue : 'system';
    apply();
  });
  apply();
})();
