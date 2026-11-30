import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createStore } from '../server/store.js';
export function fixtureStore() {
  const root = resolve('test-output'); mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(resolve(root, 'test-'));
  const key = randomBytes(32).toString('base64');
  const store = createStore(dir, key);
  return { store, dir, key, cleanup() { store.db.close(); if (!dir.startsWith(root + '/'.replace('/', process.platform === 'win32' ? '\\' : '/'))) throw new Error('Invalid cleanup directory'); rmSync(dir, { recursive: true }); } };
}
export function seed(store) {
  store.run("INSERT INTO users(id,username,password,admin) VALUES('u1','noah','unused',1),('u2','other','unused',0)");
  store.run("INSERT INTO accounts(id,user_id,label,email,enabled) VALUES('a1','u1','Hauptaccount','otto@example.test',1),('a2','u2','Privater Account','other@example.test',1)");
  store.run("INSERT INTO rules(id,user_id,account_id,variant_id,product_id,title,url,max_price,max_shipping,enabled) VALUES('r1','u1','a1','1861967682','C1861967623','SONY PlayStation 5 Slim','https://www.otto.de/p/playstation-C1861967623/?variationId=1861967682',67499,495,1)");
}
export const sampleSignal = `674,99€ | otto.de | SONY PlayStation®5 Slim
[SONY PlayStation®5 Slim](https://www.otto.de/p/playstation-5-digital-edition-slim-inkl-zweitem-dualsense-wireless-controller-C1861967623/?variationId=1861967682)
🟢 Jetzt bestellbar
Preis
674,99€
Hersteller
SONY
SKU
1861967682`;
