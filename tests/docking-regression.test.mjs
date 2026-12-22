import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

function extract(name) {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end + 2);
}

test('legacy or invalid placement stays floating and dock height leaves space for RP', () => {
  const { normalizeDisplayPosition, getDockHeightLimits } = new Function(
    extract('normalizeDisplayPosition') + '\n' + extract('getDockHeightLimits') +
    '\nreturn {normalizeDisplayPosition,getDockHeightLimits};'
  )();
  assert.equal(normalizeDisplayPosition(undefined), 'floating');
  assert.equal(normalizeDisplayPosition('left'), 'floating');
  assert.equal(normalizeDisplayPosition('above'), 'above');
  assert.equal(normalizeDisplayPosition('below'), 'below');
  // Opening Quick Replies changes the RP input height, not the dock's default.
  assert.deepEqual(getDockHeightLimits(644, 60, false), { min:145, max:488, room:96, preferred:245 });
  assert.deepEqual(getDockHeightLimits(644, 120, false), { min:145, max:428, room:96, preferred:245 });
  assert.deepEqual(getDockHeightLimits(644, 120, true), { min:158, max:428, room:96, preferred:245 });
  assert.deepEqual(getDockHeightLimits(220, 90, true), { min:90, max:90, room:40, preferred:90 });
  assert.deepEqual(getDockHeightLimits(190, 87, true), { min:90, max:90, room:13, preferred:90 });
  assert.deepEqual(getDockHeightLimits(170, 87, true), { min:83, max:83, room:0, preferred:83 });
  assert.deepEqual(getDockHeightLimits(150, 112, true), { min:100, max:100, room:32, preferred:100, overflow:true });
});

test('dock context menus fit the visible keyboard viewport without changing floating menus', () => {
  const menu = { style: {}, classList: { add() {} }, getBoundingClientRect: () => ({ width: 150, height: 130 }) };
  const browser = { innerWidth: 375, innerHeight: 812 };
  const getViewportBounds = () => ({ left: 0, top: 180, width: 375, height: 220 });
  const makeMenu = new Function('window', 'dockHost', 'getViewportBounds',
    extract('showContextMenuAt') + '\nreturn showContextMenuAt;');
  makeMenu(browser, {}, getViewportBounds)(menu, 350, 395);
  assert.deepEqual(menu.style, { maxHeight:'212px', overflowY:'auto', left:'221px', top:'266px' });
  makeMenu(browser, null, getViewportBounds)(menu, 350, 395);
  assert.deepEqual(menu.style, { maxHeight:'', overflowY:'', left:'221px', top:'395px' });
});

test('an immovable keyboard-constrained grip preserves the saved dock height', () => {
  const saves = [];
  const limits = { min:100, max:100 };
  const { startDockResize, resizeDockFromKeyboard } = new Function('measureDockHeightLimits', 'setDockHeight', 'saveDockHeight',
    'const dockHost={}, dockResize=null, panelEl={offsetHeight:100,style:{getPropertyValue:()=>"100px"}}; const isDockHomeSizing=()=>false;\n' +
    extract('startDockResize') + '\n' + extract('resizeDockFromKeyboard') +
    '\nreturn {startDockResize, resizeDockFromKeyboard};'
  )(() => limits, value => Math.max(limits.min,Math.min(limits.max,value)), value => saves.push(value));
  let captures = 0;
  startDockResize({ button:0, currentTarget:{setPointerCapture() { captures++; }} });
  const arrow = { key:'ArrowUp', preventDefault() {}, stopPropagation() {} };
  resizeDockFromKeyboard(arrow);
  assert.equal(captures, 0);
  assert.deepEqual(saves, []);
  limits.max = 200;
  startDockResize({ button:0, target:{closest:()=>true}, currentTarget:{setPointerCapture() { captures++; }} });
  assert.equal(captures, 0, 'header buttons never start a resize');
  resizeDockFromKeyboard(arrow);
  assert.deepEqual(saves, [108]);
});

test('Kong Enter stays out of global RP shortcuts and preserves IME and Shift+Enter', () => {
  let sends = 0;
  let sendOnEnter = true;
  const handle = new Function('getSettings','closeSettingsPanel','closeRoomList','closeModePicker','sendCurrentInput',
    extract('handleComposerKeydown') + '\nreturn handleComposerKeydown;'
  )(() => ({ sendOnEnter }), () => {}, () => {}, () => {}, () => { sends++; });
  const enter = (properties = {}) => {
    const result = { stopped:false, prevented:false };
    handle({ key:'Enter', stopPropagation:() => { result.stopped = true; },
      preventDefault:() => { result.prevented = true; }, ...properties });
    return result;
  };
  for (const event of [{ shiftKey:true }, { isComposing:true }, { keyCode:229 }, { originalEvent:{ isComposing:true } }]) {
    assert.deepEqual(enter(event), { stopped:true, prevented:false });
  }
  assert.equal(sends, 0);
  assert.deepEqual(enter({ ctrlKey:true }), { stopped:true, prevented:true });
  assert.deepEqual(enter({ altKey:true }), { stopped:true, prevented:true });
  sendOnEnter = false;
  assert.deepEqual(enter(), { stopped:true, prevented:false });
  assert.equal(sends, 2);
});

test('a dedicated request accepts new turns in the same RP but never a different thread or persona', () => {
  const host = { characterId:1, chatId:'rp-a', chat:[] };
  const person = { key:'persona-a' };
  const { getCurrentRpSignature, isGenerationStorageContextCurrent } = new Function('host', 'person',
    'const ctx=()=>host, getCurrentGuestPersonaBinding=()=>person, getCharKey=()=> "owner", isSharedRoomStore=()=>false;\n' +
    'const lifecycleEnabled=true, cleanInProgress=false, lifecycleEpoch=2, persistenceEpoch=3, roomStateCharKey="owner", activeRoomId="room";\n' +
    extract('getCurrentRpSignature') + '\n' + extract('isGenerationStorageContextCurrent') +
    '\nreturn {getCurrentRpSignature,isGenerationStorageContextCurrent};'
  )(host, person);
  const task = { lifecycleEpoch:2, persistenceEpoch:3, requestCharKey:'owner', roomId:'room', personaKey:'persona-a' };
  const shared = { ...task, rpSignature:getCurrentRpSignature() };
  const dedicated = { ...task, rpSignature:getCurrentRpSignature(true), allowRpProgress:true };
  host.chat.push({ message:'New RP turn' });
  assert.equal(isGenerationStorageContextCurrent(shared), false);
  assert.equal(isGenerationStorageContextCurrent(dedicated), true);
  host.chatId = 'rp-b';
  assert.equal(isGenerationStorageContextCurrent(dedicated), false);
  host.chatId = 'rp-a';
  person.key = 'persona-b';
  assert.equal(isGenerationStorageContextCurrent(dedicated), false);
});


test('resizing compact Home starts from the visible height and saves an independent Home height', () => {
  const saves=[];
  const resize=new Function('measureDockHeightLimits','setDockHeight','saveDockHeight',
    'const dockHost={}, dockResize=null, panelEl={offsetHeight:84}; const isDockHomeSizing=()=>true;\n' +
    extract('resizeDockFromKeyboard') + '\nreturn resizeDockFromKeyboard;'
  )(home=>{assert.equal(home,true);return {min:80,max:400};},
    (value,limits,home)=>{assert.equal(home,true);return Math.max(limits.min,Math.min(limits.max,value));},
    (value,home)=>saves.push([value,home]));
  resize({key:'ArrowUp',preventDefault(){},stopPropagation(){}});
  assert.deepEqual(saves,[[92,true]]);
});

test('saving Home size leaves conversation size unchanged in either placement', () => {
  const settings={displayPosition:'above',dockHeights:{above:245,below:270},dockHomeHeights:{}};
  let saves=0;
  const save=new Function('getSettings','saveSettings',extract('saveDockHeight')+'\nreturn saveDockHeight;')(()=>settings,()=>saves++);
  save(124,true);
  settings.displayPosition='below'; save(144,true); save(285);
  assert.deepEqual(settings.dockHomeHeights,{above:124,below:144});
  assert.deepEqual(settings.dockHeights,{above:245,below:285});
  assert.equal(saves,3);
});


test('dock resize can reach the header-only minimum and reopen each view independently', () => {
  const values = new Map(), classes = new Set();
  const panel = {
    style: { getPropertyValue: k => values.get(k), setProperty: (k,v) => values.set(k,v) },
    classList: { contains: k => classes.has(k), toggle: (k,on) => on ? classes.add(k) : classes.delete(k) },
    querySelector: () => ({ setAttribute() {} }),
  };
  const set = new Function('panelEl', extract('isDockHomeSizing')+'\n'+extract('setDockHeight')+'\nreturn setDockHeight;')(panel);
  const limits={min:32,max:400};
  assert.equal(set(2,limits),32);
  assert.equal(classes.has('tua-dock-chat-bar-only'),true);
  assert.equal(set(140,limits),140);
  assert.equal(classes.has('tua-dock-chat-bar-only'),false);
  classes.add('tua-home-active');
  assert.equal(set(33,limits,true),32);
  assert.equal(classes.has('tua-dock-home-bar-only'),true);
  assert.equal(values.get('--tua-dock-height'),'140px');
  assert.equal(values.get('--tua-dock-home-height'),'32px');
  assert.equal(set(120,limits,true),120);
  assert.equal(classes.has('tua-dock-home-bar-only'),false);
});


test('normal mobile docking respects host height; only obstructed text editing temporarily caps it', () => {
  const styleValues = new Map(), classes = new Set(), writes = [];
  let viewport = { height: 844, offsetTop: 0, scale: 1 }, mobile = true;
  let active = null, naturalBottom = 886;
  const key = '--tua-dock-viewport', cap = () => styleValues.get(key);
  const editable = { isContentEditable:false, matches: selector => selector.includes('textarea:not([readonly])') };
  const button = { isContentEditable:false, matches: () => false };
  const outside = { isContentEditable:true, matches: () => true };
  const host = {
    style: { getPropertyValue: key => styleValues.get(key) || '',
      setProperty: (key,value) => { styleValues.set(key,value); writes.push([key,value]); },
      removeProperty: key => { styleValues.delete(key); writes.push([key,'']); } },
    classList: { toggle: (key,on) => on ? classes.add(key) : classes.delete(key),
      remove: (...keys) => keys.forEach(key => classes.delete(key)) },
    contains: node => node === editable || node === button,
    // Model the browser's computed rect returning to its natural size when the cap is cleared.
    getBoundingClientRect: () => ({ top:42, bottom:cap() ? Math.min(naturalBottom,42+parseInt(cap(),10)) : naturalBottom }),
  };
  const window = { get visualViewport() { return viewport; }, innerHeight:844,
    matchMedia: () => ({ matches:mobile }) };
  const document = { get activeElement() { return active; } };
  const { applyDockGeometry, clearDockHost } = new Function('window','document','host',
    'let dockHost=host, dockResize=null; const panelEl={style:{removeProperty(){}},classList:{remove(){}}};\n' +
    'const measureDockHeightLimits=()=>({room:96,preferred:245});\n' +
    'const getSettings=()=>({displayPosition:"above",dockHeights:{},dockHomeHeights:{}}); const setDockHeight=()=>{};\n' +
    extract('applyDockGeometry')+'\n'+extract('clearDockHost')+
    '\nreturn {applyDockGeometry,clearDockHost};'
  )(window,document,host);
  applyDockGeometry(); assert.equal(cap(),undefined,'normal dock never overrides user CSS');
  active = editable; applyDockGeometry(); assert.equal(cap(),undefined,'focus alone is not a keyboard');
  viewport.height = 500; active = null; applyDockGeometry(); assert.equal(cap(),undefined,'unfocused viewport change');
  active = button; applyDockGeometry(); assert.equal(cap(),undefined,'button focus');
  active = outside; applyDockGeometry(); assert.equal(cap(),undefined,'editing outside dock');
  active = editable; viewport.scale = 1.5; applyDockGeometry(); assert.equal(cap(),undefined,'pinch zoom');
  viewport.scale = 1; mobile = false; applyDockGeometry(); assert.equal(cap(),undefined,'desktop viewport');
  mobile = true; naturalBottom = 490; applyDockGeometry(); assert.equal(cap(),undefined,'host already fits');
  naturalBottom = 886; applyDockGeometry(); assert.equal(cap(),'458px','keyboard obstruction');
  viewport.height = 530; applyDockGeometry(); assert.equal(cap(),'488px','existing cap tracks keyboard resizing');
  const count = writes.length; applyDockGeometry(); assert.equal(writes.length,count,'same geometry performs no extra writes');
  viewport.height = 844; applyDockGeometry(); assert.equal(cap(),undefined,'keyboard closed');
  assert.equal(host.getBoundingClientRect().bottom,886,'natural height restored');
  viewport.height = 500; applyDockGeometry(); assert.equal(cap(),'458px');
  active = null; applyDockGeometry(); assert.equal(cap(),undefined,'editing ended');
  active = editable; applyDockGeometry(); assert.equal(cap(),'458px');
  clearDockHost(); assert.equal(cap(),undefined,'collapse/close/floating cleanup');
  viewport = null; applyDockGeometry(); assert.equal(cap(),undefined);
});

test('dock CSS has no unconditional host height override', () => {
  const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /#sheld\.tua-dock-host\s*\{/);
  assert.match(css, /#sheld\.tua-dock-host\[style\*="--tua-dock-viewport:"\]\s*\{\s*max-height: var\(--tua-dock-viewport\) !important;/);
});
