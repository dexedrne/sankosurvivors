import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
const source = main.slice(main.indexOf('async function submitRanked()'),main.indexOf("$('rankedretry').onclick"));
function browser(error,{queueBlocked=false,archiveBlocked=false}={}) {
  const storage = new Map(), elements = new Map();
  const saved = {run:Buffer.from(JSON.stringify({id:77,w:0,seed:12,adv:'adventurer',v:'abcdefabcdef',s:1700000000000})).toString('base64url')+'.fixture-signature',log:{runs:[[30,0,0]],picks:[],uses:[]},name:'Tester'};
  storage.set('sq-ranked-live',JSON.stringify(saved));
  let blocked=queueBlocked,requests=0;
  const store = {getItem:k=>storage.get(k)??null,setItem:(k,v)=>{if((blocked&&k==='sq-ranked-submit')||(archiveBlocked&&k==='sq-ranked-rejected'))throw Error('fixture queue quota');storage.set(k,v);},removeItem:k=>storage.delete(k)};
  const $ = id => { if(!elements.has(id)) elements.set(id,{textContent:'',classList:{hidden:true,add(){this.hidden=true;},remove(){this.hidden=false;}}}); return elements.get(id); };
  const app = Function('localStorage','$','rankedApi',`
    const BASE='./'; let rankedBusy=false,rankedRun={},rankedRec={},lastRun=null;
    const renderRanked=()=>{},rankedMessage=()=>{},readRanked=k=>JSON.parse(localStorage.getItem(k)),rankedLive=()=>readRanked('sq-ranked-live'),writeRanked=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
    ${source}
    return {submitRanked,busy:()=>rankedBusy};
  `)(store,$,async()=>{requests++;throw error;});
  return {app,store,$,saved,allow:()=>blocked=false,requests:()=>requests};
}
test('failed ranked submission-queue write preserves the completed run and presents a working retry',async()=>{
 const b=browser(new TypeError('offline'),{queueBlocked:true});await b.app.submitRanked();assert.equal(b.requests(),0);assert.equal(b.app.busy(),false);assert.deepEqual(JSON.parse(b.store.getItem('sq-ranked-live')),b.saved);assert.equal(b.$('rankedretry').classList.hidden,false);assert.match(b.$('rankedresult').textContent,/Keep this page open/);b.allow();await b.app.submitRanked();assert.equal(b.requests(),1);assert.deepEqual(JSON.parse(b.store.getItem('sq-ranked-submit')),b.saved);assert.equal(b.$('rankedretry').classList.hidden,false);
});
for(const error of [Object.assign(new Error('checking'),{status:409,retry:true}),Object.assign(new Error('outage'),{status:500}),Object.assign(new Error('outage'),{status:503,retry:true}),Object.assign(new Error('slow down'),{status:429}),new TypeError('offline')]) {
  test(`ranked UI keeps the paid run and retry button after ${error.status??'network failure'}`,async()=>{
    const b=browser(error); await b.app.submitRanked();
    assert.deepEqual(JSON.parse(b.store.getItem('sq-ranked-submit')),b.saved);
    assert.ok(b.store.getItem('sq-ranked-live'));
    assert.equal(b.$('rankedretry').classList.hidden,false);
  });
}
test('ranked UI archives rejected gameplay before clearing active journals',async()=>{
  const b=browser(Object.assign(new Error('this run did not check out'),{status:400})); await b.app.submitRanked();
  assert.equal(b.store.getItem('sq-ranked-submit'),null);
  assert.equal(b.store.getItem('sq-ranked-live'),null);
});

test('terminal rejection retains gameplay evidence without the signed ticket or player name',async()=>{
 const b=browser(Object.assign(new Error('20-minute total pause allowance exceeded'),{status:400}));await b.app.submitRanked();
 const raw=b.store.getItem('sq-ranked-rejected');assert.ok(raw);assert.ok(!raw.includes('fixture-signature'));assert.ok(!raw.includes('Tester'));
 const saved=JSON.parse(raw);assert.deepEqual(saved.log,b.saved.log);assert.equal(saved.params.id,77);assert.equal(saved.params.sim,'abcdefabcdef');
});

test('failed rejection-archive write preserves active input evidence and a retry',async()=>{
 const b=browser(Object.assign(new Error('rejected'),{status:400}),{archiveBlocked:true});await b.app.submitRanked();
 assert.ok(b.store.getItem('sq-ranked-live'));assert.ok(b.store.getItem('sq-ranked-submit'));assert.equal(b.$('rankedretry').classList.hidden,false);assert.match(b.$('rankedresult').textContent,/diagnostic replay could not be saved/);
});

test('malformed terminal ticket still archives gameplay and releases an unusable active journal',async()=>{
 const b=browser(Object.assign(new Error('no run'),{status:400}));b.saved.run='malformed';b.store.setItem('sq-ranked-live',JSON.stringify(b.saved));await b.app.submitRanked();
 assert.equal(b.store.getItem('sq-ranked-live'),null);assert.deepEqual(JSON.parse(b.store.getItem('sq-ranked-rejected')).log,b.saved.log);
});

test('a gateway timeout explains that the same saved run can be retried', async () => {
  const b = browser(Object.assign(new Error('gateway timeout'), { status: 504, retry: true }));
  await b.app.submitRanked();
  assert.match(b.$('rankedresult').textContent, /Verification timed out.*Your run is saved.*Retry ranked submission/i);
  assert.deepEqual(JSON.parse(b.store.getItem('sq-ranked-submit')), b.saved);
  assert.equal(b.$('rankedretry').classList.hidden, false);
});

test('long-run verification explains the current processing limit', async () => {
  const b = browser(new TypeError('offline'));
  b.saved.log.runs[0][0] = 31 * 60 * 30;
  b.store.setItem('sq-ranked-live', JSON.stringify(b.saved));
  const verification = b.app.submitRanked();
  assert.match(b.$('rankedresult').textContent, /up to 30 minutes/);
  await verification;
});

test('a pending submission downloads its replay locally and keeps the same saved retry', async () => {
  const saved = { run: 'private-ticket', log: { v: 1, runs: [[30, 0, 0]], uses: [], picks: [] } };
  const replay = { id: 157, log: saved.log };
  const before = JSON.stringify(saved), buttons = [];
  let captured, file, revoked;
  const sourceStart = main.indexOf('function downloadRankedReplay(');
  const sourceEnd = main.indexOf('  const payment =', main.indexOf('function renderRanked()', sourceStart));
  const exportUI = Function('saved','savedRankedReplay','document','URL','setTimeout', `
    let rankedWeek = null, rankedBusy = false, ready = { replaceChildren(){}, appendChild(b){ buttons.push(b); } };
    const buttons=[], rankedLive=()=>null, readRanked=key=>key==='sq-ranked-submit'?saved:null, $=()=>ready;
    const rankedMessage=()=>{}, submitRanked=()=>{ throw Error('unexpected submission'); };
    ${main.slice(sourceStart, sourceEnd)}
    } renderRanked(); return buttons;
  `);
  const localControls = exportUI(saved, value => { assert.equal(value, saved); return replay; },
    { body: { appendChild(){} }, createElement(tag) { return tag === 'a'
      ? { click(){file=this.download;}, remove(){} }
      : { classList:{add(){}}, setAttribute(){} }; } },
    { createObjectURL(blob){captured=blob;return 'blob:replay';}, revokeObjectURL(id){revoked=id;} }, fn => fn());
  buttons.push(...localControls);
  assert.deepEqual(buttons.map(button => button.textContent), ['Retry ranked submission','Download saved replay']);
  buttons[1].onclick();
  assert.equal(file, 'ranked-replay-157.json');
  assert.equal(await captured.text(), JSON.stringify(replay));
  assert.equal(revoked, 'blob:replay');
  assert.equal(JSON.stringify(saved), before);
});
