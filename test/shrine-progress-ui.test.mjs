import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SHRINE,SHRINES} from '../src/sim.js';
import {SHRINE_PSALM_DISPLAY} from '../src/shrine-psalms.js';
const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
function fixture(){
 const start=main.indexOf('function updateShrineHud('),end=main.indexOf('function updateTumbleHud(',start);assert(start>=0&&end>start,'shrine progress HUD exists');
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{textContent:'',value:0,classList:{hidden:false,toggle(_,value){this.hidden=value;}}});return nodes.get(id);};
 return{update:Function('$','PLAYER','SHRINE','SHRINES','SHRINE_PSALM_DISPLAY',main.slice(start,end)+';return updateShrineHud;')($,'p1',SHRINE,SHRINES,SHRINE_PSALM_DISPLAY),$};
}
const view=(x,shrines,alive=1)=>({players:[{id:'p1',x,z:0,al:alive}],shrines});
test('nearby shrine shows actual charge percentage and explicit inside/outside guidance',()=>{
 const f=fixture(),s=[[1,'magic',0,0,.57,70]];
 f.update(view(0,s));assert.equal(f.$('shrinecharge').classList.hidden,false);assert.equal(f.$('shrinename').textContent,SHRINES.magic.name);assert.equal(f.$('shrineprogress').value,57);assert.equal(f.$('shrinepct').textContent,'57%');assert.equal(f.$('shrinestate').textContent,'Charging');
 f.update(view(SHRINE.r+.5,s));assert.equal(f.$('shrinestate').textContent,'Step into circle');assert.equal(f.$('shrineprogress').value,57);
});
test('nearest shrine wins; depleted, distant and absent shrines never leave stale charging UI',()=>{
 const f=fixture();f.update(view(0,[[1,'magic',2,0,.5],[2,'prayer',1,0,0]]));assert.equal(f.$('shrinename').textContent,SHRINES.prayer.name);assert.equal(f.$('shrineprogress').value,0);
 for(const v of[view(20,[[1,'magic',0,0,.4]]),view(0,[]),view(0,[[1,'magic',0,0,.4]],0)]){f.update(v);assert.equal(f.$('shrinecharge').classList.hidden,true);}
});
test('a nearby Gold node displays its mining progress through the existing charging HUD',()=>{
 const f=fixture(),nodes=[[1,'gold',0,0,.64,70]];
 f.update(view(0,nodes));assert.equal(f.$('shrinename').textContent,'Gold node');assert.equal(f.$('shrinestate').textContent,'Mining');assert.equal(f.$('shrineprogress').value,64);
 f.update(view(SHRINE.r+.5,nodes));assert.equal(f.$('shrinestate').textContent,'Step into circle');
});
test('a Prayer shrine advertises its Psalm while charging and while approaching',()=>{
 const f=fixture(),shrines=[[1,'prayer',0,0,.64,70,'mysticLore']];
 f.update(view(0,shrines));assert.equal(f.$('shrinename').textContent,'Kindled Sigil');assert.equal(f.$('shrinestate').textContent,'Charging · +10% magic damage');
 f.update(view(SHRINE.r+.5,shrines));assert.equal(f.$('shrinestate').textContent,'Step into circle · +10% magic damage');
});
