import test from 'node:test';
import assert from 'node:assert/strict';
import { cents, germanMoney, parseSignals, assertSnapshot, ottoUrl, paypalUrl } from '../server/domain.js';
import { sampleSignal } from './helpers.js';
test('Discord example matches variant once; no arbitrary numbers or foreign domains', () => {
  assert.deepEqual(parseSignals(sampleSignal), [{ variantId:'1861967682' }]);
  assert.deepEqual(parseSignals('otto.de SKU: 1861967682'), [{ variantId:'1861967682' }]);
  assert.deepEqual(parseSignals('otto.de 674,99€ 1861967682'), []);
  assert.deepEqual(parseSignals('https://www.otto.de.evil.test/p/x-1861967682/'), []);
  assert.deepEqual(parseSignals('https://www.otto.de/p/playstation-C1861967623/'), [{ productId:'C1861967623' }]);
});
test('price math is in cents and rejects ambiguous/negative values', () => {
  assert.equal(cents('674,99'),67499);assert.equal(cents('0.1'),10);assert.equal(germanMoney('1.249,95 €'),124995);
  for(const invalid of ['-1','1e3','0.009','Infinity','1,234.56'])assert.throws(()=>cents(invalid));
});
test('purchase guard checks exact variant, quantity, services, product and shipping limits', () => {
  const r={variant_id:'1861967682',max_price:67499,max_shipping:495};
  const s={items:[{variantId:r.variant_id,quantity:1,price:67499}],services:false,total:67994,payment:'PayPal'};
  assertSnapshot(s,r,true);
  for(const changed of [ {total:67995},{services:true},{payment:''},{items:[{...s.items[0],price:67500}]},{items:[{...s.items[0],quantity:2}]},{items:[...s.items,...s.items]},{items:[{...s.items[0],variantId:'OTHER'}]},{total:NaN}])assert.throws(()=>assertSnapshot({...s,...changed},r,true));
});
test('URL allowlists use domain boundaries and HTTPS', () => {
  assert.throws(()=>ottoUrl('https://otto.de.evil.test/'));
  assert.throws(()=>ottoUrl('https://user:pass@otto.de/'));
  assert.equal(paypalUrl('https://www.paypal.com/checkoutnow?token=test'),true);
  for(const url of ['http://paypal.com','https://paypal.com.evil.test','https://paypal.com@evil.test'])assert.equal(paypalUrl(url),false);
});
