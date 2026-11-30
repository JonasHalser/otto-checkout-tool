import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { Worker } from '../server/worker.js';
import { fixtureStore } from './helpers.js';
test('auth, invitations, CSRF and every private resource enforce ownership',async()=>{
 const f=fixtureStore();const wishlistCalls=[];const otto={locks:new Set(),contexts:new Map(),closeAccount:async()=>{},addWishlist:async(a,variantId)=>{wishlistCalls.push({accountId:a.id,variantId});return {variantId,confirmed:true,alreadyPresent:false};}};const worker=new Worker(f.store,otto,{});
 const config={origin:'http://localhost:3000',setupToken:'test-setup-token',production:false,live:false};
 const server=createApp(f.store,otto,worker,config).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}`;
 async function req(path,body,cookie,method){const r=await fetch(base+'/api'+path,{method:method||(body===undefined?'GET':'POST'),headers:{Origin:config.origin,...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0],headers:r.headers};}
 try{
  assert.equal((await req('/accounts')).status,401);
  assert.equal((await req('/auth/register',{username:'noah',password:'strong-password-123',invite:'wrong'})).status,403);
  const a=await req('/auth/register',{username:'noah',password:'1',invite:config.setupToken});assert.equal(a.status,201);assert(a.headers.get('set-cookie').includes('HttpOnly'));let c1=a.cookie;
  assert.equal((await req('/auth/login',{username:'noah',password:'1'})).status,200);
  const changed=await req('/auth/password',{current:'1',password:' a '},c1);assert.equal(changed.status,200);c1=changed.cookie;
  assert.equal((await req('/auth/login',{username:'noah',password:' a '})).status,200);
  assert.equal((await req('/auth/login',{username:'noah',password:'a'})).status,401);
  const invite=await req('/admin/invites',{},c1);
  const b=await req('/auth/register',{username:'second',password:'strong-password-456',invite:invite.body.token});assert.equal(b.status,201);const c2=b.cookie;
  assert.equal((await req('/auth/register',{username:'third',password:'strong-password-789',invite:invite.body.token})).status,403);
  assert.equal((await req('/admin/invites',{},c2)).status,403);
  const account=await req('/accounts',{label:'Private OTTO',email:'private@example.test',password:'private-otto-password'},c1);assert.equal(account.status,201);const aid=account.body.id;assert.equal('secret' in account.body,false);
  assert.equal((await req('/accounts',undefined,c2)).body.length,0);
  for(const [path,body,method] of [[`/accounts/${aid}`,{enabled:true},'PATCH'],[`/accounts/${aid}`,{},'DELETE'],[`/accounts/${aid}/wishlist`,{},'POST'],[`/accounts/${aid}/wishlist/items`,{variantId:'1861967682'},'POST'],[`/accounts/${aid}/session/start`,{},'POST'],[`/accounts/${aid}/session/screenshot`,undefined,'GET'],[`/accounts/${aid}/session/action`,{type:'key',key:'Enter'},'POST']])assert.equal((await req(path,body,c2,method)).status,404,path);
  assert.equal(wishlistCalls.length,0);
  assert.equal((await req(`/accounts/${aid}/wishlist/items`,{variantId:'bad-id;script'},c1)).status,400);
  const added=await req(`/accounts/${aid}/wishlist/items`,{variantId:'1861967682'},c1);assert.equal(added.status,200);assert.equal(added.body.confirmed,true);assert.deepEqual(wishlistCalls,[{accountId:aid,variantId:'1861967682'}]);
  otto.locks.add(aid);assert.equal((await req(`/accounts/${aid}/wishlist/items`,{variantId:'1861967682'},c1)).status,409);otto.locks.delete(aid);
  const rule=await req('/rules',{accountId:aid,title:'PS5',url:'https://www.otto.de/p/playstation-C1861967623/?variationId=1861967682',variantId:'1861967682',maxPrice:'674,99',maxShipping:'4,95'},c1);assert.equal(rule.status,201);
  assert.equal((await req('/rules',undefined,c2)).body.length,0);
  assert.equal((await req(`/rules/${rule.body.id}`,{enabled:true},c2,'PATCH')).status,404);
  const link='https://www.paypal.com/checkoutnow?token=PRIVATE-TEST-TOKEN';
  f.store.run("INSERT INTO jobs(id,user_id,account_id,variant_id,title,status,price,total,paypal) VALUES('privatejob',?,?,?,'PS5','awaiting_payment',67499,67994,?)",a.body.id,aid,'1861967682',f.store.seal(link));
  assert.equal((await req('/checkouts',undefined,c2)).body.length,0);
  for(const endpoint of ['','/check','/resolve'])assert.equal((await req('/checkouts/privatejob'+endpoint,endpoint?{}:undefined,c2)).status,404);
  const own=await req('/checkouts/privatejob',undefined,c1);assert.equal(own.body.paypalUrl,link);assert.equal(own.headers.get('cache-control'),'no-store');
  const list=await req('/checkouts',undefined,c1);assert.equal('paypalUrl' in list.body[0],false);assert.equal('paypal' in list.body[0],false);
  assert.equal((await req('/history',undefined,c2)).body.length,0);
  f.store.run("UPDATE jobs SET status='success' WHERE id='privatejob'");
  const hist=(await req('/history',undefined,c2)).body;assert.equal(hist.length,1);assert.deepEqual(Object.keys(hist[0]).sort(),['created','price','title','username']);assert(!JSON.stringify(hist).includes('PRIVATE-TEST-TOKEN'));
  const csrf=await fetch(base+'/api/accounts',{method:'POST',headers:{'Content-Type':'application/json',Cookie:c1,Origin:'https://evil.test'},body:'{}'});assert.equal(csrf.status,403);
  await req('/auth/logout',{},c1);assert.equal((await req('/accounts',undefined,c1)).status,401);
 }finally{await new Promise(r=>server.close(r));f.cleanup();}
});
