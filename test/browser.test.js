import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { OttoBrowser, readSnapshot } from '../server/otto.js';
import { assertSnapshot } from '../server/domain.js';
import { fixtureStore, seed } from './helpers.js';

// Structural fixtures transcribed from the supplied HTML. No customer/session data.
function cart(extra=false){return `<h1 data-qa="basketHeader">Warenkorb</h1><div data-qa="basketItemWrapper"><input name="variationId" value="1861967682"><oc-dropdown-v1 data-qa="changeQuantity" value="1"></oc-dropdown-v1><ofc-pricing-item-v1 data-qa="pricingItem" retail-price="67499"></ofc-pricing-item-v1></div>${extra?'<div data-qa="basketItemWrapper"><input name="variationId" value="OTHER"></div>':''}<div data-serviceid="insurance" data-preselected="true"><input data-qa="or_itemService__serviceCheckbox" type="checkbox" checked onchange="this.parentElement.setAttribute('data-preselected',this.checked)"></div><span data-qa="grandTotalAmount">679,94 €</span><button data-qa="checkoutButtonTop" onclick="location.href='/order/checkout'">Zur Kasse</button>`;}
function checkout(){return `<div class="or_checkoutItem" data-variation="1861967682" data-quantity="1"><div data-qa="priceLarge">674,99</div></div><span data-qa="grandTotalAmount">679,94 €</span><div data-qa="paymentText">PayPal</div><button data-qa="checkoutNow" onclick="location.href='https://www.paypal.com/checkoutnow?token=FIXTURE'">Jetzt kaufen</button>`;}
test('HTML price extraction uses cents and catches services, foreign goods and excess totals',async()=>{
 const browser=await chromium.launch();const page=await browser.newPage();
 try{
  await page.setContent(cart());let s=await page.evaluate(readSnapshot,false);assert.equal(s.items[0].price,67499);assert.equal(s.items[0].quantity,1);assert.equal(s.services,true);
  const r={variant_id:'1861967682',max_price:67499,max_shipping:495};assert.throws(()=>assertSnapshot(s,r));
  await page.locator('input[type=checkbox]').uncheck();s=await page.evaluate(readSnapshot,false);assertSnapshot(s,r);
  await page.setContent(cart(true));const foreign=await page.evaluate(readSnapshot,false);assert.equal(foreign.items.length,2);assert.throws(()=>assertSnapshot(foreign,r));
  await page.setContent(checkout());assertSnapshot(await page.evaluate(readSnapshot,true),r,true);
 }finally{await browser.close();}
});
test('browser workflow removes insurance, stops in dry-run, captures PayPal after one submit',async()=>{
 const f=fixtureStore();seed(f.store);const otto=new OttoBrowser(f.store);let inCart=false,clicks=0;
 const account=f.store.one("SELECT * FROM accounts WHERE id='a1'");const rule=f.store.one("SELECT * FROM rules WHERE id='r1'");
 try{
  const entry=await otto.get(account);
  // Install a controlled OTTO simulator; no real network or real purchases.
  await entry.context.unroute('**/*');
  await entry.context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.hostname.endsWith('paypal.com')){clicks++;return route.fulfill({contentType:'text/html',body:'PayPal simulator'});}
   let body;
   if(url.pathname==='/order/basket')body=inCart?cart():'<h1 data-qa="basketHeader">Dein Warenkorb ist leer</h1>';
   else if(url.pathname==='/wishlist-view/')body=`<span data-qa="fti-fly-icon-logged-in-badge"></span><div class="wl_wishlistItem" data-variation-id="1861967682" data-retail-price="67499"><button data-qa="wl_wishlistItem__basketButton" onclick="fetch('/fixture/add');this.remove();document.getElementById('go').hidden=false">In den Warenkorb</button><button id="go" hidden data-qa="wl_wishlistItem__goToBasketButton">Zum Warenkorb</button></div>`;
   else if(url.pathname==='/fixture/add'){inCart=true;body='ok';}
   else if(url.pathname==='/order/checkout')body=checkout();
   else throw new Error('Unexpected fixture URL '+url.pathname);
   return route.fulfill({contentType:'text/html',body});
  });
  let fence=0,paypal=null;
  const options={live:false,beforeSubmit(){fence++;},async onPaypal(url){paypal=url;}};
  const dry=await otto.checkout(account,rule,options);assert.equal(dry.status,'dry_run');assert.equal(fence,0);assert.equal(clicks,0);
  inCart=false;const real=await otto.checkout(account,rule,{...options,live:true});assert.equal(real.status,'awaiting_payment');assert.equal(fence,1);assert.equal(clicks,1);assert.equal(paypal,'https://www.paypal.com/checkoutnow?token=FIXTURE');
  inCart=true;await assert.rejects(otto.checkout(account,rule,options),/nicht leer/);
 }finally{await otto.close();f.cleanup();}
});
test('wishlist POST uses the chosen session, changes only variationId and confirms the result',async()=>{
 const f=fixtureStore();seed(f.store);const otto=new OttoBrowser(f.store);
 const account=f.store.one("SELECT * FROM accounts WHERE id='a1'");
 const requests=[];const entries=new Set();let status=200,reflect=true,loggedIn=true;
 try{
  const entry=await otto.get(account);entry.page.setDefaultTimeout(250);
  await entry.context.addCookies([{name:'otto-fixture-session',value:'account-a1',domain:'www.otto.de',path:'/',secure:true}]);
  await entry.context.unroute('**/*');
  await entry.context.route('**/*',async route=>{
   const request=route.request();const url=new URL(request.url());
   if(url.pathname==='/wishlist-view/item'){
    const body=request.postDataJSON();requests.push({body,headers:request.headers()});
    if(status===200&&reflect)entries.add(body.item.variationId);
    return route.fulfill({status,contentType:'application/json',body:'{}'});
   }
   assert.equal(url.pathname,'/wishlist-view/');
   return route.fulfill({contentType:'text/html',body:(loggedIn?'<span data-qa="fti-fly-icon-logged-in-badge"></span>':'')+[...entries].map(id=>`<div class="wl_wishlistItem" data-variation-id="${id}">Product</div>`).join('')});
  });
  const added=await otto.addWishlist(account,'2032487973');assert.deepEqual(added,{variantId:'2032487973',alreadyPresent:false,confirmed:true});assert.equal(requests.length,1);
  assert.deepEqual(requests[0].body,{item:{variationId:'2032487973',qualified:true},client:'ProductDetailPage',sourceUrl:'/p/playstation-5-playstation-vr2-sensetm-controller-ladestation-C1737533741/',operation:'ADD',eventMergeId:'wXKECIbVh0'});
  assert.match(requests[0].headers.cookie,/otto-fixture-session=account-a1/);assert.equal(requests[0].headers['content-type'],'application/json');assert.equal(requests[0].headers.referer,'https://www.otto.de/p/playstation-5-playstation-vr2-sensetm-controller-ladestation-C1737533741/');
  assert.equal((await otto.addWishlist(account,'2032487973')).alreadyPresent,true);assert.equal(requests.length,1);
  await assert.rejects(otto.addWishlist(account,'";alert(1)'),/gültige/);assert.equal(requests.length,1);
  status=403;await assert.rejects(otto.addWishlist(account,'1861967682'),/HTTP 403/);assert.equal(f.store.one("SELECT status FROM accounts WHERE id='a1'").status,'login_required');
  status=200;reflect=false;await assert.rejects(otto.addWishlist(account,'1861967682'),/noch nicht bestätigt/);
  loggedIn=false;const count=requests.length;await assert.rejects(otto.addWishlist(account,'1861967682'),/zuerst/);assert.equal(requests.length,count);
 }finally{await otto.close();f.cleanup();}
});
