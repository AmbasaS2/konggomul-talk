import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { GROUP_MEMORY_DEFAULT, GROUP_OUTPUT_DEFAULT } from '../group-talk.js';

const source = (await fs.readFile(new URL('../index.js', import.meta.url), 'utf8'))
  .replace(/^import .*;\r?$/gm, '')
  .replace(/^export /gm, '');

function setup(mode, messages) {
  const room = { id: 'au', mode, messages };
  let request;
  const context = {
    mainApi: 'openai',
    characterId: 0,
    name1: 'Viewer',
    characters: [{ name: 'Captain', avatar: 'captain.png', data: { name: 'Captain', description: 'show-character-reference' } }],
    extensionSettings: {},
    chat: [{ is_user: true, mes: 'show-dialogue-reference' }],
    generateRaw: async args => { request = args; return 'Synthetic reply'; },
  };
  const sandbox = vm.createContext({
    GROUP_MEMORY_DEFAULT, GROUP_OUTPUT_DEFAULT,
    room, console, jQuery() {}, localStorage: { getItem: () => null },
    document: { documentElement: { lang: 'en' } }, SillyTavern: { getContext: () => context },
  });
  vm.runInContext(source + `
    roomState = { rooms: [room] };
    activeRoomId = room.id;
    roomStateCharKey = getCharKey();
    Object.assign(getSettings(), { includePreset: false, includeLorebook: false, chatMemoryLimit: 5, outputLanguage: 'en' });
    Object.assign(globalThis, { generateAssistantReply, generateAssistantContinuation, generateRoomIntroReply });
  `, sandbox);
  return {
    reply: async (...args) => { await sandbox.generateAssistantReply(...args); return request; },
    continuation: async () => { await sandbox.generateAssistantContinuation(); return request; },
    intro: async () => { await sandbox.generateRoomIntroReply(mode); return request; },
  };
}

test('RP Assist gives the selected OOC format priority only on an explicit request', async () => {
  const text = 'OOC로 짧게. 다음 장면을 쓰지 말고 리사의 침묵을 설명해 줘.';
  const rp = await setup('rpAssistant', []).reply(text);
  assert.match(rp.prompt, /If they ask you to write OOC[\s\S]*entire reply as \(OOC: \.\.\.\)[\s\S]*quotation of OOC is ordinary conversation/);
  assert.doesNotMatch(rp.prompt, /Answer now\. Reply as direct chat only/);
  const ordinary = await setup('rpAssistant', []).reply('리사가 조각을 주운 장면에서 다음 턴을 어떻게 이어갈까?');
  assert.match(ordinary.prompt, /Reply as direct chat only/);
  const chat = await setup('kongtalk', []).reply('등잔은 누가 주웠어?');
  assert.doesNotMatch(chat.prompt, /entire reply as \(OOC:/);
});

for (const mode of ['parallel', 'parallelClassic']) {
  test(`${mode} separates show reference, room turns, and the latest quoted message`, async () => {
    const latest = {
      role: 'user', content: 'latest-turn-in-room',
      quote: { messageId: 'earlier-1', speaker: 'Captain', content: 'quoted-room-message' },
    };
    const fixture = setup(mode, [{ role: 'assistant', content: 'earlier-room-fact' }, latest]);
    const request = await fixture.reply(latest.content);

    const showReference = request.systemPrompt.match(/<fictional_show_reference>([\s\S]*?)<\/fictional_show_reference>/)?.[1];
    assert.match(showReference, /show-character-reference/);
    assert.match(showReference, /\[On screen Viewer\]: show-dialogue-reference/);
    assert.doesNotMatch(showReference, /earlier-room-fact|latest-turn-in-room/);
    assert.doesNotMatch(request.prompt, /show-character-reference|show-dialogue-reference/);
    assert.match(request.prompt, /\[Earlier conversation in this room\][\s\S]*Viewer Captain \(you\): earlier-room-fact[\s\S]*\[End of earlier conversation\]/);
    assert.match(request.prompt, /\[New message from the person with you\][\s\S]*quoted-room-message[\s\S]*latest-turn-in-room\n\[End of new message\]/);
    assert.equal(request.prompt.split(latest.content).length, 2);
  });
}

test('an older generated AU opening contributes only the profile during continuation and regeneration', async () => {
  const opening = {
    id: 'msg_intro_loading_123', role: 'assistant',
    content: 'Name: Captain\nAge: 40\nOccupation: Bookbinder\nRelationship: Neighbors\n---\nopening-show-reaction',
  };
  const sourceMessages = [
    opening, ...Array.from({ length: 8 }, (_, i) => ({ role: 'user', content: 'room-turn-' + i })),
    { role: 'user', content: 'regenerate-from-here' },
  ];
  const continuation = await setup('parallel', sourceMessages).continuation();
  assert.match(continuation.prompt, /\[Opening profile in this room[^\]]*\][\s\S]*Occupation: Bookbinder/);
  assert.match(continuation.prompt, /\[Continue this room conversation from its latest turn/);
  assert.doesNotMatch(continuation.prompt, /opening-show-reaction|room-turn-0/);

  const fixture = setup('parallelClassic', [...sourceMessages, { role: 'assistant', content: 'excluded-reply' }]);
  const regenerated = await fixture.reply('regenerate-from-here', null, sourceMessages, 'swipe');
  assert.match(regenerated.prompt, /Occupation: Bookbinder/);
  assert.match(regenerated.prompt, /\[New message from the person with you\]\nregenerate-from-here/);
  assert.doesNotMatch(regenerated.prompt, /excluded-reply|opening-show-reaction|room-turn-0/);

  const room = [{ ...opening, id: 'manual-message' }, ...sourceMessages.slice(1)];
  const unmarked = await setup('parallelClassic', room).continuation();
  assert.doesNotMatch(unmarked.prompt, /Occupation: Bookbinder|opening-show-reaction/);

  const oversized = [{ ...opening, content: 'unbounded-intro'.repeat(100) + '\n---\nOther text' }, ...sourceMessages.slice(1)];
  const bounded = await setup('parallel', oversized).continuation();
  assert.doesNotMatch(bounded.prompt, /unbounded-intro|Other text/);
});

test('the first AU reply still asks for the profile and a reaction to the show', async () => {
  for (const mode of ['parallel', 'parallelClassic']) {
    const request = await setup(mode, []).intro();
    assert.match(request.systemPrompt, /Name: Captain\nAge: \[age\]\nOccupation:/);
    assert.match(request.prompt, /output the required profile block, then react to the RP show/i);
  }
});
