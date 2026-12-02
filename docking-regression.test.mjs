import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8');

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
  assert.deepEqual(getDockHeightLimits(660, 60), { min:128, max:504, room:96, preferred:228 });
  assert.deepEqual(getDockHeightLimits(220, 90), { min:90, max:90, room:40, preferred:49 });
  assert.deepEqual(getDockHeightLimits(190, 87), { min:90, max:90, room:13, preferred:39 });
  assert.deepEqual(getDockHeightLimits(170, 87), { min:83, max:83, room:0, preferred:32 });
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
