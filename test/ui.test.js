import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { createApp } from '../server/app.js';
import { Worker } from '../server/worker.js';
import { fixtureStore } from './helpers.js';
test('desktop and mobile UI: registration, accounts, exact rules, private deep link and navigation',async()=>{
 const f=fixtureStore();const wishlistCalls=[];const otto={locks:new Set(),contexts:new Map(),addWishlist:async(a,variantId)=>{wishlistCalls.push({accountId:a.id,variantId});return {variantId,confirmed:true,alreadyPresent:false};},sync:async()=>[{variantId:'2032487973',title:'PlayStation 5 Pro',price:99999,url:'https://www.otto.de/p/playstation-2032487972/?variationId=2032487973',available:false}]};const worker=new Worker(f.store,otto,{});
 const config={origin:'',setupToken:'ui-test-setup',production:false,live:false};
 const server=createApp(f.store,otto,worker,config).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${server.address().port}`;config.origin=base;
 const browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1440,height:1000}});const page=await context.newPage();const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  mkdirSync('.cache/screenshots',{recursive:true});
  await page.goto(base);await page.getByRole('heading',{name:'Zugang erstellen'}).waitFor();await page.screenshot({path:'.cache/screenshots/login.png',fullPage:true});
  await page.locator('#username').fill('draft-user');await page.getByRole('button',{name:'Dunkelmodus aktivieren'}).click();assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');assert.equal(await page.locator('#username').inputValue(),'draft-user');
  await page.reload();await page.getByRole('heading',{name:'Zugang erstellen'}).waitFor();assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await page.screenshot({path:'.cache/screenshots/login-dark.png',fullPage:true});
  assert.equal(await page.locator('#password').getAttribute('minlength'),null);assert.equal(await page.locator('#password').getAttribute('maxlength'),null);
  await page.locator('#username').fill('ui-tester');await page.locator('#password').fill('1');await page.locator('#invite').fill(config.setupToken);await page.locator('#auth-form').getByRole('button',{name:'Zugang erstellen'}).click();
  await page.getByRole('heading',{name:'Alles im Blick.'}).waitFor();
  await page.getByRole('button',{name:'Account hinzufügen',exact:true}).click();await page.locator('#account-label').fill('Hauptaccount');await page.locator('#account-email').fill('otto@example.test');await page.getByRole('button',{name:'Account speichern'}).click();await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('nav').getByRole('link',{name:'Produkte'}).click();await page.getByRole('button',{name:'Produkt hinzufügen',exact:true}).first().click();
  await page.locator('#rule-title').fill('SONY PlayStation®5 Slim');await page.locator('#rule-url').fill('https://www.otto.de/p/playstation-C1861967623/?variationId=1861967682');assert.equal(await page.locator('#rule-variant').inputValue(),'1861967682');await page.locator('#max-price').fill('674,99');await page.getByRole('button',{name:'Regel speichern'}).click();await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(await page.locator('tbody').innerText().then(t=>t.includes('674,99')),true);await page.locator('[data-change="rule-enabled"]').check();
  await page.locator('nav').getByRole('link',{name:'Übersicht'}).click();await page.getByRole('heading',{name:'Alles im Blick.'}).waitFor();await page.screenshot({path:'.cache/screenshots/dashboard-desktop.png',fullPage:true});
  const owner=f.store.one('SELECT id FROM users');const aid=f.store.one('SELECT id FROM accounts');const job='abcdef0123456789abcdef0123456789';
  await page.locator('nav').getByRole('link',{name:'Produkte'}).click();await page.getByRole('button',{name:'Per ID merken',exact:true}).click();await page.locator('#wishlist-variant').fill('2032487973');await page.getByRole('button',{name:'Auf Merkliste setzen'}).click();await page.getByRole('heading',{name:'Produkte auf deiner Merkliste'}).waitFor();assert.deepEqual(wishlistCalls,[{accountId:aid.id,variantId:'2032487973'}]);await page.getByRole('button',{name:'Schließen',exact:true}).click();
  f.store.run("INSERT INTO jobs(id,user_id,account_id,variant_id,title,status,price,total,payment,paypal,message) VALUES(?,?,?,'1861967682','SONY PlayStation®5 Slim','awaiting_payment',67499,67994,'PayPal',?,'PayPal-Link bereit.')",job,owner.id,aid.id,f.store.seal('https://www.paypal.com/checkoutnow?token=UI-FIXTURE'));
  await page.goto(base+'/checkouts/'+job);await page.getByRole('heading',{name:'Checkout-Details'}).waitFor();assert.equal(await page.locator('#paypal-link').inputValue(),'https://www.paypal.com/checkoutnow?token=UI-FIXTURE');
  await page.screenshot({path:'.cache/screenshots/checkout-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:'.cache/screenshots/checkout-mobile.png',fullPage:true});
  await page.locator('nav').getByRole('link',{name:'Übersicht'}).click();await page.getByRole('heading',{name:'Alles im Blick.'}).waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:'.cache/screenshots/dashboard-mobile.png',fullPage:true});
  await page.locator('nav').getByRole('link',{name:'Einstellungen'}).click();await page.getByRole('heading',{name:'Systemstatus'}).waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#theme-preference').selectOption('light');assert.equal(await page.locator('html').getAttribute('data-theme'),'light');await page.emulateMedia({colorScheme:'dark'});assert.equal(await page.locator('html').getAttribute('data-theme'),'light');await page.locator('#theme-preference').selectOption('system');assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');await page.locator('#theme-preference').selectOption('dark');await page.screenshot({path:'.cache/screenshots/settings-dark-mobile.png',fullPage:true});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await new Promise(r=>server.close(r));f.cleanup();}
});
