import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
function extract(start, end) {
  const a=source.indexOf(start), b=source.indexOf(end,a+start.length);
  assert.ok(a>=0 && b>a,start);
  return source.slice(a,b);
}
const resolveStart = source.indexOf('async function resolveSelectedConnectionProfileFresh()');
const resolveEnd = source.indexOf('\n}',resolveStart)+2;
assert.ok(resolveStart>=0 && resolveEnd>resolveStart);
const create = new Function('deps', `
const {ctx,getSettings,getConnectionManagerRequestService,$,Option,uiText,uiError,setStatus}=deps;
let lifecycleEnabled=true, cleanInProgress=false, lifecycleEpoch=0, profileRefreshSequence=0, profileLastAppliedSequence=0;
` + extract('function normalizeConnectionProfile(', 'async function getConnectionManagerRequestService()') +
extract('function normalizeCmProfile(', 'function resolveConnectionProfileName(') +
source.slice(source.indexOf('function applyConnectionProfileSnapshot('), resolveEnd) +
'\n' + extract('async function refreshProfiles(options = {}) {','function addDebugLog(') +
extract('function renderProfileOptions(options = {}) {','function readPanelSettingsUI()') +
'\nreturn {refreshProfiles,refreshProfileOptionsOnAccess,resolveSelectedConnectionProfileFresh,applyConnectionProfileSnapshot};');
function harness() {
  let replacements=0;
  const select={options:[],value:'',replaceChildren(...options){this.options=options;this.value=options[0]?.value??'';replacements++;}};
  const settings={selectedProfile:'a',cachedProfiles:[{id:'a',name:'Old cached'}]};
  const manager={profiles:[{id:'a',name:'Alpha'}]};
  const service={getSupportedProfiles:()=>manager.profiles};
  const context={extensionSettings:{connectionManager:manager},ConnectionManagerRequestService:service};
  const controls=create({ctx:()=>context,getSettings:()=>settings,getConnectionManagerRequestService:async()=>service,
    $:()=>({length:1,each(fn){fn.call(select);}}),Option:function(text,value){this.text=text;this.value=value;this.disabled=false;},
    uiText:(k,v)=>v?k+': '+v:k,uiError:(k,v)=>Error(k+': '+v),setStatus:()=>{}});
  return {select,settings,manager,service,controls,replacements:()=>replacements};
}
test('local profile access refreshes supported choices and skips identical DOM updates',()=>{
  const h=harness();
  h.controls.refreshProfileOptionsOnAccess();
  assert.equal(h.select.value,'a');
  h.controls.refreshProfileOptionsOnAccess();
  assert.equal(h.replacements(),1);
  h.manager.profiles=[{id:'a',name:'Renamed'},{id:'b',name:'<new>'}];
  h.controls.refreshProfileOptionsOnAccess();
  assert.deepEqual(h.select.options.map(o=>[o.value,o.text]),[['','settings.mainApi'],['a','Renamed'],['b','<new>']]);
  assert.equal(h.settings.selectedProfile,'a');
  assert.equal(h.select.value,'a');
});
test('deleting all profiles clears stale cache, preserves selected ID and fails closed',async()=>{
  const h=harness();
  h.controls.refreshProfileOptionsOnAccess();
  h.manager.profiles=[];
  h.controls.refreshProfileOptionsOnAccess();
  assert.deepEqual(h.settings.cachedProfiles,[]);
  assert.equal(h.select.value,'a');
  assert.equal(h.settings.selectedProfile,'a');
  assert.match(h.select.options[1].text,/missingProfile/);
  await assert.rejects(h.controls.resolveSelectedConnectionProfileFresh(),/profileResolutionFailed/);
  assert.equal(h.controls.applyConnectionProfileSnapshot([{id:'a',name:'stale'}],1),false);
  assert.deepEqual(h.settings.cachedProfiles,[]);
  h.manager.profiles=[{id:'a',name:'Restored'}];
  assert.equal((await h.controls.resolveSelectedConnectionProfileFresh()).name,'Restored');
  assert.equal(h.select.value,'a');
});
test('unavailable host data is not a confirmed empty list or a valid request fallback',async()=>{
  const h=harness();
  h.controls.refreshProfileOptionsOnAccess();
  h.manager.profiles=undefined;
  h.controls.refreshProfileOptionsOnAccess();
  assert.equal(h.settings.cachedProfiles.length,1);
  await assert.rejects(h.controls.resolveSelectedConnectionProfileFresh(),/profileResolutionFailed/);
  assert.equal(h.select.value,'a');
});
test('local refresh uses no observer, polling, settings save or API request',()=>{
  assert.ok(source.includes(".on('pointerdown focus', refreshProfileOptionsOnAccess)"));
  assert.ok(source.includes(".on('click', refreshProfileOptionsOnAccess)"));
  assert.doesNotMatch(extract('function applyConnectionProfileSnapshot(', 'async function resolveSelectedConnectionProfileFresh()'),/MutationObserver|setInterval|setTimeout|saveSettings|sendRequest/);
});
