import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from '../server/worker.js';
import { createStore } from '../server/store.js';
import { fixtureStore, seed, sampleSignal } from './helpers.js';
const tick=()=>new Promise(r=>setTimeout(r,20));
test('duplicate messages and crashes never submit twice; test events cannot buy',async()=>{
 const f=fixtureStore();seed(f.store);let clicks=0,liveSeen=[];
 const otto={locks:new Set(),contexts:new Map(),async checkout(_a,_r,o){liveSeen.push(o.live);if(o.live){o.beforeSubmit({price:67499,total:67994,payment:'Rechnung'});clicks++;throw new Error('crash');}return {status:'dry_run',message:'test',price:67499,total:67994,payment:'Rechnung'};}};
 const worker=new Worker(f.store,otto,{live:true});
 try{
  assert.equal(await worker.signal('test:example',sampleSignal),1);await tick();
  assert.deepEqual(liveSeen,[false]);assert.equal(clicks,0);
  assert.equal(await worker.signal('discord:1',sampleSignal),1);await tick();
  assert.equal(clicks,1);assert.equal(f.store.one("SELECT enabled FROM rules WHERE id='r1'").enabled,0);
  assert.equal(f.store.one("SELECT status FROM jobs WHERE event_id='discord:1'").status,'uncertain');
  assert.equal(await worker.signal('discord:1',sampleSignal),0);
  f.store.run("UPDATE rules SET enabled=1 WHERE id='r1'");
  assert.equal(await worker.signal('discord:2',sampleSignal),0);assert.equal(clicks,1);
 }finally{f.cleanup();}
});
test('encrypted data is authenticated and restart fences submitted purchases',()=>{
 const f=fixtureStore();seed(f.store);
 try{
  const encrypted=f.store.seal({password:'sensitive',cookies:['secret']});assert(!encrypted.includes('sensitive'));assert.deepEqual(f.store.open(encrypted),{password:'sensitive',cookies:['secret']});
  const b=Buffer.from(encrypted,'base64');b[b.length-1]^=1;assert.throws(()=>f.store.open(b.toString('base64')));
  f.store.run("INSERT INTO jobs(id,user_id,account_id,rule_id,variant_id,title,status) VALUES('j1','u1','a1','r1','1861967682','Test','submitting')");
  const reopened=createStore(f.dir,f.key);
  assert.equal(reopened.one("SELECT status FROM jobs WHERE id='j1'").status,'uncertain');assert.equal(reopened.one("SELECT enabled FROM rules WHERE id='r1'").enabled,0);reopened.db.close();
 }finally{f.cleanup();}
});
test('pausing an account during checks cancels the buy fence',async()=>{
 const f=fixtureStore();seed(f.store);let clicks=0;
 const otto={locks:new Set(),contexts:new Map(),async checkout(_a,_r,o){f.store.run("UPDATE accounts SET enabled=0 WHERE id='a1'");o.beforeSubmit({price:67499,total:67994,payment:'Rechnung'});clicks++;return {status:'success'};}};
 const worker=new Worker(f.store,otto,{live:true});
 try{await worker.signal('discord:pause',sampleSignal);await tick();assert.equal(clicks,0);assert.equal(f.store.one("SELECT status FROM jobs WHERE event_id='discord:pause'").status,'failed');}finally{f.cleanup();}
});
