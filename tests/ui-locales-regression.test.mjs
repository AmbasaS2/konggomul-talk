import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source=fs.readFileSync(new URL('../index.js',import.meta.url),'utf8');
const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.json',import.meta.url),'utf8'));
const en=JSON.parse(source.match(/const UI_ENGLISH = Object\.freeze\((\{[\s\S]*?\n\})\);/)[1]);
const dictionaries=Object.fromEntries(Object.entries(manifest.i18n).map(([locale,file])=>
  [locale,JSON.parse(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'))]));
const locales=['en-us',...Object.keys(dictionaries),'fr-fr'];
const placeholders=text=>(text.match(/\{\d+\}/g)||[]).sort();
const start=source.indexOf('const UI_ENGLISH = Object.freeze(');
const end=source.indexOf('const MODES = {',start);
assert.ok(start>=0&&end>start);
const create=new Function('ctx','console',source.slice(start,end)+'\nreturn {uiText,uiError,uiErrorDetail};');

test('all supported UI locales have exact key and placeholder parity',()=>{
  for(const [locale,dict] of Object.entries(dictionaries)){
    assert.deepEqual(Object.keys(dict).sort(),Object.keys(en).map(k=>'konggomul.'+k).sort(),locale);
    for(const [key,english] of Object.entries(en)){
      const translated=dict['konggomul.'+key];
      assert.ok(typeof translated==='string'&&translated.trim(),locale+' '+key);
      assert.deepEqual(placeholders(translated),placeholders(english),locale+' '+key);
    }
  }
});

function harness(locale){
  let active=locale;
  const warnings=[];
  const ui=create(()=>({translate:(fallback,key)=>dictionaries[active]?.[key]||fallback}),
    {warn:(...args)=>warnings.push(args)});
  return {...ui,warnings,setLocale:locale=>{active=locale;}};
}
test('known errors keep their translated reason and arguments; UI language is read at display time',()=>{
  for(const locale of locales){
    const h=harness(locale);
    const error=h.uiError('dialog.profileResolutionFailed','My profile');
    assert.equal(h.uiErrorDetail(error),h.uiText('dialog.profileResolutionFailed','My profile'),locale);
    assert.equal(h.uiErrorDetail(new Error('wrapped',{cause:error})),h.uiText('dialog.profileResolutionFailed','My profile'),locale);
    h.setLocale('ko-kr');
    assert.equal(h.uiErrorDetail(error),h.uiText('dialog.profileResolutionFailed','My profile'),locale);
    assert.equal(h.warnings.length,0,locale);
  }
});
test('unexpected, HTTP, invalid-data and safety-critical storage errors use localized UI copy and retain raw diagnostics',()=>{
  for(const locale of locales){
    const h=harness(locale);
    const cases=[
      [new Error('RAW PROVIDER ERROR'),'error.unexpected'],
      [Object.assign(new Error('raw auth failure'),{status:401}),'error.http',401],
      [new Error('Room file request failed (503, /private-path)'),'error.http',503],
      [new SyntaxError('RAW PARSE FAILURE'),'error.invalidData'],
      [new Error('Room data changed on another device. Changes were not overwritten: owner'),'error.storageConflict'],
      [new Error('Room storage index is missing after a completed migration; data was not reset'),'error.storageInvalid'],
      [new Error('An earlier deletion is pending; reload SillyTavern'),'dialog.cleanupPending'],
    ];
    for(const [error,key,...values] of cases){
      assert.equal(h.uiErrorDetail(error),h.uiText(key,...values),locale+' '+key);
      assert.equal(h.warnings.at(-1)[1],error);
    }
    assert.equal(h.warnings.length,cases.length);
  }
});
test('visible error sinks never concatenate raw exception messages',()=>{
  const leaks=source.split('\n').filter(line=>/alert\([^;]*(?:error|err|e)\??\.message|(?:msg|message)\.content = uiText\([^;]*(?:error|err|e)\??\.message|alert\(String\(/.test(line));
  assert.deepEqual(leaks,[]);
  for(const key of ['group.operationFailed','group.exportFailed','group.importFailed','dialog.regenerateFailed','dialog.storageWriteFailed']){
    assert.ok(source.includes("alert(uiText('"+key+"', uiErrorDetail(error)))"),key);
  }
});
