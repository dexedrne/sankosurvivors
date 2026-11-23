import test, {beforeEach} from 'node:test';
import {paymentBrowser,CLIENT,mockRankedFetch} from './helpers/payment-browser.mjs';
beforeEach(paymentBrowser);
import assert from 'node:assert/strict';
import {entryMessage} from '../src/ranked-entry-price.js';
import * as actualClient from '../src/ranked-client.js';
const client={...actualClient,payEntry:(...args)=>{args[6]=CLIENT;return actualClient.payEntry(...args);}};
const address = '0x' + '12'.repeat(20), token = '0x8b0e6f19ee57089f7649a455d89d7bc6314d04e8', collect = '0xa1e6e6ee71300c238935b7d59c8983b06e991be0', tx = '0x' + 'ab'.repeat(32);
const nonce = { nonce: 'signed', message: 'Sign é', week: 0, dmt: token, collect, amountWei: '500000000000000000', chainId: 42161 };
const response = (d, status = 200) => new Response(JSON.stringify(d), { status });
function storage() { const map = new Map(); return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) }; }

test('eligibility errors stop before signing or paying', async (t) => {
  assert.equal(typeof client.payEntry, 'function');
  mockRankedFetch(t,async () => response({ error: 'all 20 entries used' }, 400));
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  const methods = [];
  const wallet = { p: { request: async ({ method }) => { methods.push(method); return [address]; } } };
  await assert.rejects(client.payEntry(wallet, '/', () => {}), /all 20/);
  assert.deepEqual(methods, ['eth_requestAccounts']);
});

test('payment uses signed UTF-8, official chain add, exact transfer and durable tickets', async (t) => {
  assert.equal(typeof client.payEntry, 'function');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  const requests = [], progress = [];
  mockRankedFetch(t,async (url, opts) => {
    if (url.includes('nonce')) return response(nonce);
    assert.equal(opts.headers['Content-Type'], 'application/json');
    const b = JSON.parse(opts.body); assert.deepEqual(b, { tx, signature: 'sig', nonce: 'signed' });
    assert.deepEqual(JSON.parse(localStorage.getItem('sq-ranked-payment')), b);
    return response({ entry: 'ticket', id: 1, week: 0 });
  });
  const wallet = { p: { request: async (r) => {
    requests.push(r);
    if (r.method === 'eth_requestAccounts') return [address];
    if (r.method === 'personal_sign') { assert.deepEqual(r.params, ['0x5369676e20c3a9', address]); return 'sig'; }
    if (r.method === 'wallet_switchEthereumChain' && requests.filter((v) => v.method === r.method).length === 1) throw { code: 4902 };
    if (r.method === 'eth_chainId') return '0xa4b1';
    if (r.method === 'eth_sendTransaction') return tx;
    if (r.method === 'eth_getTransactionReceipt') return { status: '0x1' };
  } } };
  await client.payEntry(wallet, '/', (v) => progress.push(v));
  assert.ok(progress.length >= 6);
  const sent = requests.find((r) => r.method === 'eth_sendTransaction').params[0];
  assert.deepEqual(sent, { from: address, to: token, value: '0x0', chainId:'0xa4b1', data: '0xa9059cbb' + collect.slice(2).padStart(64, '0') + BigInt(nonce.amountWei).toString(16).padStart(64, '0') });
  const add = requests.find((r) => r.method === 'wallet_addEthereumChain').params[0];
  assert.equal(add.chainId, '0xa4b1'); assert.deepEqual(add.rpcUrls, ['https://arb1.arbitrum.io/rpc']);
  assert.deepEqual(JSON.parse(localStorage.getItem('sq-ranked-entries')), [{ entry: 'ticket', id: 1, week: 0, mode: 'normal' }]);
  assert.equal(localStorage.getItem('sq-ranked-payment'), null);
});

test('network failure retains payment; recovery never sends another transaction; refund is final', async (t) => {
  assert.equal(typeof client.recoverPayment, 'function');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  localStorage.setItem('sq-ranked-payment', JSON.stringify({ tx, signature: 'sig', nonce: 'signed' }));
  mockRankedFetch(t,async () => { throw new TypeError('offline'); });
  await assert.rejects(client.recoverPayment('/', () => {}), /offline/);
  assert.ok(localStorage.getItem('sq-ranked-payment'));
  globalThis.fetch = async () => response({ error: 'Your 0.5 DMT will be sent back.', refund: true }, 400);
  await assert.rejects(client.recoverPayment('/', () => {}), /sent back/);
  assert.equal(localStorage.getItem('sq-ranked-payment'), null);
});

test('a confirmed reverted payment recovered after reload releases entry controls', async (t) => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  localStorage.setItem('sq-ranked-payment', JSON.stringify({ tx, signature: 'sig', nonce: 'signed' }));
  mockRankedFetch(t,async () => response({ error: 'that payment failed on-chain' }, 400));
  await assert.rejects(client.recoverPayment('/', () => {}), /failed on-chain/);
  assert.equal(localStorage.getItem('sq-ranked-payment'), null);
});

test('inconsistent receipt retries retain the payment until the same transaction is registered', async t => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  const payment = { tx, signature: 'sig', nonce: 'signed' };
  for (const store of [localStorage, sessionStorage]) store.setItem('sq-ranked-payment', JSON.stringify(payment));
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => schedule(fn, ms === 3000 ? 0 : ms, ...args));
  let attempts = 0, consistent = false;
  mockRankedFetch(t,async (url, options) => {
    assert.equal(url, '/api/ranked-enter');
    assert.deepEqual(JSON.parse(options.body), payment); attempts++;
    return consistent ? response({ entry: 'ticket', id: 1, week: 0, mode: 'normal' }) : response({ error: 'could not verify that payment on Arbitrum yet', retry: true }, 503);
  });
  await assert.rejects(client.recoverPayment('/', () => {}), error => error.status === 503 && error.retry === true);
  assert.equal(attempts, 5, 'automatic retries are bounded');
  for (const store of [localStorage, sessionStorage]) assert.deepEqual(JSON.parse(store.getItem('sq-ranked-payment')), payment);
  consistent = true;
  await client.recoverPayment('/', () => {});
  assert.equal(attempts, 6);
  for (const store of [localStorage, sessionStorage]) assert.equal(store.getItem('sq-ranked-payment'), null);
  assert.equal(JSON.parse(localStorage.getItem('sq-ranked-entries'))[0].id, 1);
});

// a wallet stub that pays: records every request
function payingWallet(requests) {
  return { p: { request: async (r) => {
    requests.push(r);
    if (r.method === 'eth_requestAccounts') return [address];
    if (r.method === 'personal_sign') return 'sig';
    if (r.method === 'eth_chainId') return '0xa4b1';
    if (r.method === 'eth_sendTransaction') return tx;
    if (r.method === 'eth_getTransactionReceipt') return { status: '0x1' };
  } } };
}

test('each race pays its week price: legacy0.5 Normal, week1 Normal1/Hard2; any other amount is refused before paying', async (t) => {
  for (const [week, mode, wei, other] of [[0, 'normal', '500000000000000000', '1500000000000000000'], [1, 'normal', '1000000000000000000', '500000000000000000'], [1, 'hard', '2000000000000000000', '1500000000000000000']]) {
    for (const [amountWei, nonceMode, ok] of [[wei, mode, true], [other, mode, false], ['499999999999999999', mode, false], ['3000000000000000000', mode, false], [wei, mode === 'hard' ? 'normal' : 'hard', false]]) {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
      const requests = [], urls = [];
      mockRankedFetch(t,async (url) => {
        urls.push(url);
        if (url.includes('nonce')) return response({ ...nonce, week, amountWei, ...(nonceMode === 'normal' ? {} : { mode: nonceMode }) });
        return response({ entry: 'ticket', id: 7, week, mode });
      });
      const run = client.payEntry(payingWallet(requests), '/', () => {}, () => {}, mode);
      if (!ok) {
        await assert.rejects(run, /Invalid entry details/);
        assert.ok(!requests.some((r) => ['personal_sign', 'eth_sendTransaction'].includes(r.method)), `${mode} ${amountWei}: nothing signed or sent`);
        continue;
      }
      await run;
      assert.equal(urls[0].includes('&mode=hard'), mode === 'hard');
      const sent = requests.find((r) => r.method === 'eth_sendTransaction').params[0];
      assert.equal(BigInt('0x' + sent.data.slice(-64)).toString(), wei);
      assert.deepEqual(JSON.parse(localStorage.getItem('sq-ranked-entries')), [{ entry: 'ticket', id: 7, week, mode }]);
    }
  }
  await assert.rejects(client.payEntry(payingWallet([]), '/', () => {}, () => {}, 'nightmare'), /Pick a ranked race/);
});

test('displayed week1 refuses a stale week0 nonce before signing or paying',async t=>{
 const requests=[];mockRankedFetch(t,async()=>response(nonce));
 await assert.rejects(client.payEntry(payingWallet(requests),'/',()=>{},()=>{},'normal',1),/Invalid entry details/);
 assert.ok(!requests.some(r=>['personal_sign','eth_sendTransaction','wallet_switchEthereumChain'].includes(r.method)));
});


test('high wager sends exactly10DMT once and recovery keeps the same normal-race payment',async t=>{
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage()});
 const n={...nonce,nonce:'high-fixture',week:1,tier:'high',amountWei:'10000000000000000000',message:entryMessage('high-fixture',1,'normal',undefined,'high')},requests=[];
 mockRankedFetch(t,async(url,options)=>{
  if(url.includes('nonce')){assert.match(url,/tier=high/);return response(n);}
  const body=JSON.parse(options.body);assert.equal(body.nonce,n.nonce);return response({entry:'high-ticket',id:10,week:1,mode:'normal'});
 });
 const wallet={p:{request:async r=>{requests.push(r);if(r.method==='eth_requestAccounts')return[address];if(r.method==='eth_chainId')return'0xa4b1';if(r.method==='personal_sign')return'sig';if(r.method==='eth_sendTransaction')return tx;}}};
 await client.payEntry(wallet,'/',()=>{},()=>{},'normal',1,CLIENT,'high');
 const sends=requests.filter(r=>r.method==='eth_sendTransaction');assert.equal(sends.length,1);assert.equal(sends[0].params[0].data.slice(-64),BigInt(n.amountWei).toString(16).padStart(64,'0'));
 assert.deepEqual(JSON.parse(localStorage.getItem('sq-ranked-entries')),[{entry:'high-ticket',id:10,week:1,mode:'normal'}]);assert.equal(localStorage.getItem('sq-ranked-payment'),null);
});
for(const changed of [{amountWei:'1000000000000000000'},{tier:undefined},{message:'Sign for1DMT'},{week:0}])test('high wager refuses mismatched authorization before signing or broadcasting '+JSON.stringify(changed),async t=>{
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage()});
 const n={...nonce,nonce:'high-fixture',week:1,tier:'high',amountWei:'10000000000000000000',message:entryMessage('high-fixture',1,'normal',undefined,'high'),...changed},methods=[];
 mockRankedFetch(t,async()=>response(n));
 const wallet={p:{request:async({method})=>{methods.push(method);if(method==='eth_requestAccounts')return[address];throw Error('Wallet must not reach '+method);}}};
 await assert.rejects(client.payEntry(wallet,'/',()=>{},()=>{},'normal',1,CLIENT,'high'),/Invalid entry details/);
 assert.deepEqual(methods,['eth_requestAccounts']);
});

for (const [tier, dmt] of [['max',25n],['ultra',100n]]) test(`${tier} wager sends exactly ${dmt} DMT once and keeps the same normal-race payment`,async t=>{
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage()});
 const week=tier==='ultra'?2:1;
 const n={...nonce,nonce:'wager-fixture',week,tier,amountWei:String(dmt*10n**18n),message:entryMessage('wager-fixture',week,'normal',undefined,tier)},requests=[];
 mockRankedFetch(t,async(url,options)=>{
  if(url.includes('nonce')){assert.equal(new URL(url,'http://localhost').searchParams.get('tier'),tier);return response(n);}
  const body=JSON.parse(options.body);assert.equal(body.nonce,n.nonce);return response({entry:'max-ticket',id:10,week,mode:'normal'});
 });
 const wallet={p:{request:async r=>{requests.push(r);if(r.method==='eth_requestAccounts')return[address];if(r.method==='eth_chainId')return'0xa4b1';if(r.method==='personal_sign')return'sig';if(r.method==='eth_sendTransaction')return tx;}}};
 await client.payEntry(wallet,'/',()=>{},()=>{},'normal',week,CLIENT,tier);
 const sends=requests.filter(r=>r.method==='eth_sendTransaction');assert.equal(sends.length,1);assert.equal(sends[0].params[0].data.slice(-64),BigInt(n.amountWei).toString(16).padStart(64,'0'));
 assert.deepEqual(JSON.parse(localStorage.getItem('sq-ranked-entries')),[{entry:'max-ticket',id:10,week,mode:'normal'}]);assert.equal(localStorage.getItem('sq-ranked-payment'),null);
});
for(const changed of [{amountWei:'1000000000000000000'},{tier:undefined},{message:'Sign for1DMT'},{week:0}])test('max wager refuses mismatched authorization before signing or broadcasting '+JSON.stringify(changed),async t=>{
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage()});
 const n={...nonce,nonce:'max-fixture',week:1,tier:'max',amountWei:'25000000000000000000',message:entryMessage('max-fixture',1,'normal',undefined,'max'),...changed},methods=[];
 mockRankedFetch(t,async()=>response(n));
 const wallet={p:{request:async({method})=>{methods.push(method);if(method==='eth_requestAccounts')return[address];throw Error('Wallet must not reach '+method);}}};
 await assert.rejects(client.payEntry(wallet,'/',()=>{},()=>{},'normal',1,CLIENT,'max'),/Invalid entry details/);
 assert.deepEqual(methods,['eth_requestAccounts']);
});

test('a non-JSON Ranked gateway response retains its status and is safe to retry', async t => {
  mockRankedFetch(t, async () => new Response('<html>Gateway timeout</html>', { status: 504 }));
  await assert.rejects(actualClient.rankedApi('/', 'submit', {}), error => error.status === 504 && error.retry === true);
});

test('saved replay export preserves the log bytes and excludes the signed ticket and player identifiers', () => {
  const payload = { k: 'rrun', id: 157, w: 3, seed: 120, adv: 'swordsman', v: '9efac23815f5', a: 'private-wallet' };
  const log = { v: 1, picks: [2, 'm:6500:42:buy:0'], runs: [[7000, 1, 0]], uses: [] };
  const saved = { run: Buffer.from(JSON.stringify(payload)).toString('base64url') + '.private-signature', name: 'private-name', log };
  const diagnostic = actualClient.savedRankedReplay(saved);
  assert.deepEqual(diagnostic, { id: 157, week: 3, seed: 120, adv: 'swordsman', sim: '9efac23815f5', mode: 'normal', log });
  assert.equal(JSON.stringify(diagnostic.log), JSON.stringify(log));
  assert.doesNotMatch(JSON.stringify(diagnostic), /private-/);
  for (const badLog of [
    { ...log, ticket: saved.run },
    { ...log, runs: [[1, 0, 'private-name']] },
    { ...log, picks: ['private-signature'] },
    { ...log, uses: [['private-wallet', 1]] },
  ]) assert.equal(actualClient.savedRankedReplay({ ...saved, log: badLog }), null);
  assert.equal(actualClient.savedRankedReplay({ ...saved, run: 'lost ticket' }), null);
});
