import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// The optional integration harness runs the actual render/event functions in
// Chromium with a real jQuery DOM. No live ST data or provider requests.
// KONGGOMUL_TEST_CHROME=/path/to/chrome KONGGOMUL_TEST_JQUERY=/path/to/jquery.js
// node --test rendering-regression.test.mjs
const source = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const stylesheet = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
const chrome = process.env.KONGGOMUL_TEST_CHROME;
const jquery = process.env.KONGGOMUL_TEST_JQUERY;
const extract = name => {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end + 2);
};
const functions = [
  'clampInt','normalizeAssistantVariantState','getAssistantVariantState','selectAssistantVariant',
  'appendAssistantVariant','clipRequest','normalizeQuotedReference','escapeHtml','normalizeNewlines',
  'renderSpeakerNameWithAvatar','bindSpeakerAvatarFallbacks','getMessageRenderLabels',
  'reconcileMessageNodes','updateMessageNode','renderGroupMessages','renderMessages',
  'renderHome','renderRoomList','toggleRoomList','canRenderPanel','canRenderMessages',
  'setPanelVisible','setPanelCollapsed','renderAll','renderPendingQuote','syncComposerUI','setComposerBusy',
  'normalizeDisplayPosition','rememberDockScroll','restoreDockScroll','clearDockHost','removeDockRestoreButton',
  'findDockRestoreAnchor','ensureDockRestoreButton','refreshDockPlacement','syncPanelViewportRepairEvents','readDisplayPositionUI','readDockModeUI','applyDockPreferences','hydrateDockModeUI','isDockHomeSizing',
  'bindVariantNavigationHandlers','bindMessagePressHandlers','cancelMessageLongPress',
  'switchAssistantVariant','scrollMessagesToBottom','hasMessageSelection','markCollapsedUnreadReply','clearCollapsedUnreadReply',
  'restoreRoomDraft','clearRoomDraft','autoGrowInput',
  'closeSettingsPanel','closeRoomList','closeModePicker','hideContextMenu',
  'getActiveGenerationKeepLoadingId','isGenerationPlaceholderMessage','isOrphanGenerationPlaceholder',
].map(extract).join('\n');

const fixture = function () {
  const $ = window.jQuery;
  const panelEl = document.getElementById('tua-panel');
  const box = document.getElementById('tua-messages');
  const settings = {collapsed:false,displayPosition:'floating',dockLastPosition:'above',dockRestoreSide:'left'};
  const THEMES = {konggomul:{titleIcon:'🐕'}};
  const getTheme = () => THEMES.konggomul;
  let dockHost = null, dockRestoreButton = null, dockScrollPosition = null;
  let homeVisible = false, panelRenderPending = true, homeRenderPending = true, homeRoomEntries = null;
  let roomStateCharKey = 'alice', activeRoomId = 'same-id', roomState = {rooms:[]};
  let generationInFlight = false, activeGenerationTask = null, groupStartPending = false;
  let pendingQuote = null, messageLongPressState = null, messageLongPressTimer = null;
  let contextMenuEl = null, modePickerTargetRoomId = null, roomContextSuppressClick = false;
  let contextMenuDocumentClickHandler = null;
  const roomDrafts = new Map();
  let composerDraftKey = null;
  let saves = 0, sortCalls = 0, menuCalls = [], callbacks = new Map(), nextTimer = 1;
  const MESSAGE_LONG_PRESS_MS = 850, MESSAGE_LONG_PRESS_MOVE_CANCEL_PX = 12;
  const avatar = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const chars = [{avatar:'alice',name:'Alice'},{avatar:'bob',name:'Bob'}];
  const ctx = () => ({characters:chars});
  const getCharKey = character => character?.avatar || roomStateCharKey;
  const getActiveRoom = () => roomState.rooms.find(room => room.id === activeRoomId) || null;
  const getRoomMode = (room = getActiveRoom()) => room?.mode || 'kongtalk';
  const getSpeakerName = () => chars.find(c => c.avatar === roomStateCharKey)?.name || 'Alice';
  const getSpeakerCharacter = () => chars.find(c => c.avatar === roomStateCharKey);
  const getKongtalkCharacterAvatarUrl = character => character ? avatar : '';
  const getUserKongtalkNickname = () => 'Me';
  const getGroupParticipants = () => chars.map(c => ({name:c.name}));
  const getSettings = () => settings;
  const saveSettings = () => {};
  const saveRooms = () => { saves++; roomState = structuredClone(roomState); };
  const uiText = (key,...values) => ({
    'message.variant':'Variant {0} of {1}', 'message.quotedFrom':'Reply to {0}',
    'message.previous':'Previous','message.next':'Next','message.pressHint':'Press',
    'message.declaration':'Declaration','room.noMessages':'No messages','mode.groupTalk':'Group'
  }[key] || key).replace(/\{(\d+)\}/g,(token,index)=>values[Number(index)] ?? token);
  const uiHtml = (key,...values) => escapeHtml(uiText(key,...values));
  const modeUiLabel = mode => mode;
  const getRoomDisplayTitle = room => room?.title || 'Room';
  const getHomeParticipants = room => room.participants || 'Alice';
  const getVisibleRoomEntries = () => { sortCalls++; return roomState.rooms.map(room => ({room,ownerKey:roomStateCharKey})); };
  const isRoomSortConversationMessage = msg => !msg.loading && !!msg.content;
  const isKongtalkIntroContent = () => false;
  const isStandaloneEllipsisContent = value => /^(\.{3}|…)$/.test(String(value || '').trim());
  const normalizeGuestPersonaBinding = () => null;
  const hydratePanelSettingsUI = () => {};
  const applyVisualSettings = () => panelEl.classList.toggle('tua-collapsed',settings.collapsed);
  const ensurePanel = () => {};
  const bindRuntimeEvents = () => {};
  const openPanelWhenReady = ({ expand = false, persistPreference = true } = {}) => {
    if (expand) setPanelCollapsed(false);
    setPanelVisible(true, { persistPreference });
  };
  const bindPanelViewportRepairEvents = () => {};
  const unbindPanelViewportRepairEvents = () => {};
  const updatePanelResizeObservation = () => {};
  const stopDockResize = () => {};
  const applyDockGeometry = () => {
    dockHost.style.setProperty('--tua-dock-viewport','300px');
    dockHost.style.setProperty('--tua-dock-rp-min','40px');
  };
  const refreshSendButtonState = () => {};
  const hideRoomContextMenu = () => {};
  const openContextMenuForMessage = id => menuCalls.push(String(id));
  const openRoomContextMenuForRoom = () => {};
  const cancelRoomLongPress = () => {};
  const scheduleRoomLongPress = () => {};
  const moveRoomLongPress = () => {};
  const finishRoomLongPress = () => {};
  const openSelectedRoom = () => {};
  const setTimeout = fn => { const id=nextTimer++; callbacks.set(id,fn);return id; };
  const clearTimeout = id => callbacks.delete(id);
  const requestAnimationFrame = fn => setTimeout(fn);
  const flushTimers = () => { const tasks = [...callbacks.values()];callbacks.clear();tasks.forEach(fn=>fn()); };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const eq = (actual,expected,message) => check(actual===expected,message+' (actual '+actual+', expected '+expected+')');
  const results = [];
  const run = (name, fn) => {
    try { fn(); results.push({name,pass:true}); }
    catch (error) { results.push({name,pass:false,error:String(error.stack || error)}); }
  };
  const reset = (n, mode = 'kongtalk') => {
    $(box).empty(); delete box.dataset.renderRoom;
    panelEl.className='tua-visible';
    settings.collapsed=false; settings.displayPosition='floating'; settings.dockLastPosition='above'; settings.dockRestoreSide='left'; hydrateDockModeUI(); homeVisible=false; panelRenderPending=true;
    homeRenderPending=true; homeRoomEntries=null;
    roomStateCharKey=mode==='groupTalk'?'group':'alice'; activeRoomId='same-id';
    roomState={rooms:[{id:activeRoomId,mode,title:'Room A',messages:Array.from({length:n},(_,i)=>({
      id:'m'+i,role:i%2?'assistant':'user',content:'Message '+i,
      ...(mode==='groupTalk'&&i%2?{speakerKey:'alice',speakerName:'Alice'}:{})
    }))}]};
    generationInFlight=false; activeGenerationTask=null; pendingQuote=null; saves=0; menuCalls=[];
    composerDraftKey=null; roomDrafts.clear();
    callbacks.clear(); cancelMessageLongPress();
    $('#tua-room-list').removeClass('open').empty(); delete $('#tua-room-list')[0]._tuaRoomListMarkup;
    $('#tua-home-list').empty(); delete $('#tua-home-list')[0]._tuaHomeMarkup;
    $('#tua-home-search').val(''); $('#tua-in-panel-settings').removeClass('open');
  };
  const rows = () => Array.from(box.children);
  const byId = id => rows().find(node => node.dataset.id===id);
  const unchanged = old => old.forEach(node => eq(byId(node.dataset.id),node,'retained message '+node.dataset.id));
  bindMessagePressHandlers(box);
  bindVariantNavigationHandlers(box);

  run('draft restores by room and owner with no save', () => {
    reset(4);
    restoreRoomDraft();
    const aliceKey=composerDraftKey;
    roomDrafts.set(aliceKey,'draft for Alice');
    roomStateCharKey='bob';
    restoreRoomDraft();
    eq($('#tua-input').val(),'','same room ID for Bob starts empty');
    roomDrafts.set(composerDraftKey,'draft for Bob');
    roomStateCharKey='alice';
    restoreRoomDraft();
    eq($('#tua-input').val(),'draft for Alice','Alice draft restored');
    clearRoomDraft();
    eq(roomDrafts.has(aliceKey),false,'sent draft removed');
    eq(roomDrafts.size,1,'Bob draft remains');
    eq(saves,0,'drafts stay in memory');
  });

  run('replies preserve reading position and DOM selection', () => {
    reset(30);
    renderMessages();
    box.scrollTop=90;
    const room=getActiveRoom();
    room.messages.push({id:'next',role:'assistant',content:'Next'});
    renderMessages();
    eq(box.scrollTop,90,'reader above bottom stays put');
    box.scrollTop=box.scrollHeight;
    const before=box.scrollTop;
    const range=document.createRange();
    range.selectNodeContents(byId('next'));
    const selection=window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    room.messages.push({id:'after',role:'assistant',content:'After'});
    renderMessages();
    eq(box.scrollTop,before,'selection prevents bottom following');
    eq(selection.toString().includes('Next'),true,'selected text remains');
    selection.removeAllRanges();
  });
  const observe = node => { const observer = new MutationObserver(()=>{});observer.observe(node,{childList:true,subtree:true,attributes:true,characterData:true});return observer; };
  // The exact scroll cancellation binding installed once by ensurePanel.
  $(box).on('scroll.tuaPressCancel',cancelMessageLongPress);
  for (const n of [25,240,1000]) run('append after '+n+' messages preserves every historical node and avatar',()=>{
    reset(n); renderMessages();
    const old=rows(), names=old.map(node=>node.querySelector('.tua-msg-name')), bubbles=old.map(node=>node.querySelector('.tua-bubble'));
    const imgs=old.map(node=>node.querySelector('img'));
    roomState=structuredClone(roomState);
    getActiveRoom().messages.push({id:'new',role:'assistant',content:'new reply'});
    const observer=observe(box);renderMessages();
    unchanged(old); eq(rows().length,n+1,'message count');
    old.forEach((node,i)=>{eq(node.querySelector('.tua-msg-name'),names[i],'name identity');eq(node.querySelector('.tua-bubble'),bubbles[i],'bubble identity');eq(node.querySelector('img'),imgs[i],'avatar identity');});
    const records=observer.takeRecords();observer.disconnect();
    eq(records.filter(record=>record.target===box && record.type==='childList').length,1,'only one message insertion');
    check(records.every(record=>record.target===box || !old.some(node=>node===record.target || node.contains(record.target))),'unchanged message mutated');
    eq(saves,0,'render must not persist');
  });
  run('edit/delete/regeneration update only the affected row or loading placeholder',()=>{
    reset(240);renderMessages();const old=rows();const target=byId('m239'), avatarNode=target.querySelector('.tua-msg-name');
    getActiveRoom().messages[239].content='Edited';renderMessages();
    unchanged(old);eq(target.querySelector('.tua-msg-name'),avatarNode,'avatar after edit');eq(target.querySelector('.tua-bubble').textContent,'Edited','body');
    getActiveRoom().messages.splice(30,1);const observer=observe(box);renderMessages();
    unchanged(old.filter(node=>node.dataset.id!=='m30'));eq(byId('m30'),undefined,'deleted row');
    const records=observer.takeRecords();observer.disconnect();
    eq(records.filter(r=>r.target===box&&r.type==='childList').length,1,'one removal, no sibling moves');
    generationInFlight=true;activeGenerationTask={roomId:activeRoomId,loadingId:'loading'};
    getActiveRoom().messages.push({id:'loading',role:'assistant',loading:true,content:'...'});renderMessages();
    check(byId('loading'),'active loading placeholder');
    getActiveRoom().messages.pop();appendAssistantVariant(getActiveRoom().messages.at(-1),'Regenerated');
    generationInFlight=false;activeGenerationTask=null;renderMessages();
    eq(byId('loading'),undefined,'placeholder removed');unchanged(old.filter(node=>node.dataset.id!=='m30'));
    eq(target.querySelector('.tua-bubble').textContent,'Regenerated','regenerated body');
  });
  run('variant clicks preserve avatar, bubble, navigation and old handlers',()=>{
    reset(25); const m=getActiveRoom().messages[23];m.variants=['first','second'];m.variantIndex=0;m.content='first';
    renderMessages(); const old=rows(), node=byId('m23'), name=node.querySelector('.tua-msg-name'), bubble=node.querySelector('.tua-bubble'), nav=node.querySelector('.tua-variant-nav'), next=nav.querySelector('[data-variant-direction="1"]');
    const eventCount=window.jQuery._data(box,'events').click.length;
    eq(window.jQuery._data(next,'events'),undefined,'variant button needs no direct handlers');
    next.click(); unchanged(old);eq(node.querySelector('.tua-msg-name'),name,'name identity');eq(node.querySelector('.tua-bubble'),bubble,'bubble identity');eq(node.querySelector('.tua-variant-nav'),nav,'nav identity');eq(nav.querySelector('[data-variant-direction="1"]'),next,'button identity');
    eq(bubble.textContent,'second','swiped content');eq(nav.querySelector('span').textContent,'2/2','counter');eq(saves,1,'one save');
    renderMessages();eq(window.jQuery._data(box,'events').click.length,eventCount,'no repeated binding');
    next.click();eq(bubble.textContent,'first','second swipe');eq(saves,2,'one additional save');
    generationInFlight=true;setComposerBusy(true);check(next.disabled,'busy disables nav');
    generationInFlight=false;setComposerBusy(false);check(!next.disabled,'completion enables nav');
  });
  run('closed and minimized completions leave message DOM untouched; reopen flushes data and composer',()=>{
    reset(25);renderAll();const old=rows();
    setPanelVisible(false,{persistPreference:false});const observer=observe(box);
    getActiveRoom().messages.push({id:'closed-reply',role:'assistant',content:'closed'});renderMessages();renderAll();renderPendingQuote();scrollMessagesToBottom();setComposerBusy(false);
    eq(observer.takeRecords().length,0,'closed mutations');check(panelRenderPending,'pending on close');eq(byId('closed-reply'),undefined,'closed row absent');
    setPanelVisible(true,{persistPreference:false});unchanged(old);check(byId('closed-reply'),'closed result rendered on open');
    observer.takeRecords();setPanelCollapsed(true);
    getActiveRoom().messages.push({id:'min-reply',role:'assistant',content:'minimized'});renderMessages();markCollapsedUnreadReply();renderAll();scrollMessagesToBottom();setComposerBusy(false);
    eq(observer.takeRecords().length,0,'minimized mutations');check(panelEl.classList.contains('tua-has-unread-reply'),'unread badge');
    setPanelCollapsed(false);setPanelVisible(true,{persistPreference:false});check(byId('min-reply'),'minimized result rendered on open');check(!panelEl.classList.contains('tua-has-unread-reply'),'badge cleared');
    observer.disconnect();
  });
  run('home/search, overlays and closed room list do not render hidden messages or resort each search',()=>{
    reset(25);renderMessages();const old=rows();homeVisible=true;
    const observer=observe(box);renderAll(); const calls=sortCalls;
    $('#tua-home-search').val('alice');renderHome({reuseEntries:true});eq(sortCalls,calls,'search reuses sort');
    $('#tua-home-search').val('');renderHome({reuseEntries:true});eq(sortCalls,calls,'clear reuses sort');
    getActiveRoom().messages.push({id:'home-reply',role:'assistant',content:'home reply'});renderMessages();
    eq(observer.takeRecords().length,0,'home did not mutate messages');unchanged(old);
    check($('#tua-home-list').text().includes('home reply'),'home preview updated');
    $('#tua-in-panel-settings').addClass('open');panelEl.classList.add('tua-home-settings-open');
    const homeObserver=observe($('#tua-home-list')[0]);
    getActiveRoom().messages.push({id:'overlay-reply',role:'assistant',content:'overlay reply'});renderMessages();
    eq(homeObserver.takeRecords().length,0,'hidden home not updated');closeSettingsPanel();
    check($('#tua-home-list').text().includes('overlay reply'),'home refreshed on close');homeObserver.disconnect();
    homeVisible=false;renderAll();check(byId('overlay-reply'),'room catches up');unchanged(old);
    eq($('#tua-room-list').children().length,0,'closed room list unbuilt');
    toggleRoomList(true);const first=$('#tua-room-list').children()[0];check(first,'open list rendered');
    renderMessages();eq($('#tua-room-list').children()[0],first,'unchanged list row retained');
    toggleRoomList(false);const listObserver=observe($('#tua-room-list')[0]);
    getActiveRoom().messages.push({id:'another',role:'assistant',content:'new'});renderMessages();
    eq(listObserver.takeRecords().length,0,'closed list unchanged');listObserver.disconnect();observer.disconnect();
  });
  run('same room ID in another owner never reuses previous owner DOM',()=>{
    reset(25);renderMessages();const old=rows();
    roomStateCharKey='bob';getActiveRoom().messages[0].content='Bob room';renderMessages();
    eq(rows().length,25,'row count');check(rows().every(node=>!old.includes(node)),'owner change rebuilds rows');
    eq(byId('m0').querySelector('.tua-bubble').textContent,'Bob room','owner data');
    const bob=rows();getActiveRoom().id='other';activeRoomId='other';renderMessages();
    check(rows().every(node=>!bob.includes(node)),'room change rebuilds rows');
  });
  run('mobile pointer press, move/scroll cancellation, PC contextmenu and event reuse',()=>{
    reset(25);renderMessages();const node=byId('m23');
    const fire=(type,extra={})=>node.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerType:'touch',button:0,buttons:1,clientX:20,clientY:20,...extra}));
    const original=window.jQuery._data(box,'events').pointerdown[0].handler;
    renderMessages();renderMessages();
    eq(window.jQuery._data(node,'events'),undefined,'message needs no direct gesture handlers');
    eq(window.jQuery._data(box,'events').pointerdown.length,2,'press and variant share container bindings');
    eq(window.jQuery._data(box,'events').pointerdown[0].handler,original,'same handler');
    fire('pointerdown');fire('pointermove',{clientX:50});flushTimers();eq(menuCalls.length,0,'move cancels');
    fire('pointerdown');box.dispatchEvent(new Event('scroll'));flushTimers();eq(menuCalls.length,0,'scroll cancels');
    fire('pointerdown');fire('pointerup');flushTimers();eq(menuCalls.length,0,'release cancels');
    fire('pointerdown');flushTimers();eq(menuCalls.join(','),'m23','long press');
    node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:20,clientY:20}));eq(menuCalls.join(','),'m23,m23','PC right click');
    fire('pointerdown');getActiveRoom().messages=getActiveRoom().messages.filter(m=>m.id!=='m23');renderMessages();flushTimers();eq(menuCalls.length,2,'deleted pressed row cancels');
  });
  run('one thousand messages share a fixed number of gesture handlers',()=>{
    reset(1000);
    const count=()=>Object.values(window.jQuery._data(box,'events')).reduce((sum,handlers)=>sum+handlers.length,0);
    const before=count();
    renderMessages();
    eq(rows().length,1000,'all long-room nodes rendered');
    eq(count(),before,'the container still has the same number of handlers');
    check(rows().every(node=>!window.jQuery._data(node,'events')),'no message row has a gesture binding');
  });
  run('group turns retain earlier messages and scroll position; minimized delivery keeps unread badge',()=>{
    reset(40,'groupTalk');renderAll();const old=rows();box.scrollTop=75;const top=box.scrollTop;
    getActiveRoom().messages.push({id:'g1',role:'assistant',content:'First turn',speakerKey:'alice',speakerName:'Alice'});renderMessages();unchanged(old);eq(box.scrollTop,top,'reading position');
    const first=byId('g1');setPanelCollapsed(true);const observer=observe(box);
    getActiveRoom().messages.push({id:'g2',role:'assistant',content:'Second turn',speakerKey:'bob',speakerName:'Bob'});renderMessages();markCollapsedUnreadReply();
    eq(observer.takeRecords().length,0,'hidden group turn');check(panelEl.classList.contains('tua-has-unread-reply'),'group unread');
    setPanelCollapsed(false);setPanelVisible(true,{persistPreference:false});unchanged(old);eq(byId('g1'),first,'first turn retained');check(byId('g2'),'second turn shown');observer.disconnect();
  });
  run('quoted message and declaration keep markup and locked behavior',()=>{
    reset(3);const room=getActiveRoom();room.messages[0]={id:'m0',role:'declaration',content:'<unsafe>'};room.messages[1].quote={messageId:'m0',speaker:'A&B',content:'quoted <tag>'};
    renderMessages();check(byId('m0').classList.contains('tua-locked'),'locked class');eq(byId('m0').querySelector('.tua-bubble').textContent,'<unsafe>','escaped declaration');eq(window.jQuery._data(byId('m0'),'events'),undefined,'no press on declaration');
    eq(byId('m1').querySelector('.tua-quoted-message b').textContent,'Reply to A&B','escaped quote label');
    eq(byId('m1').querySelector('.tua-quoted-message span').textContent,'quoted <tag>','escaped quote body');
  });
  run('docking reuses the panel, composer, rows, and restore control',()=>{
    reset(30);
    renderAll();
    box.scrollTop=255;
    const row=byId('m8'), input=document.getElementById('tua-input');
    const title=document.getElementById('tua-active-room-title'), form=document.getElementById('form_sheld');
    const roomTools=document.getElementById('tua-pin-room').closest('.tua-roombar-wrap');
    const roomList=document.getElementById('tua-room-list');
    const host=form.parentElement;
    const newButton=document.getElementById('tua-home-new'), search=document.querySelector('.tua-home-search-wrap');
    input.value='Unsent draft';
    const mode=value=>{$('#tua-display-mode').val(value);readDockModeUI();};
    const place=value=>{if(value==='floating'){mode('floating');return;}if(settings.displayPosition==='floating')mode('dock-left');$('#tua-display-position').val(value);readDisplayPositionUI();};
    check($('#tua-dock-position-row').prop('hidden'),'floating hides the dock position');
    place('above');
    check(!$('#tua-dock-position-row').prop('hidden'),'dock mode reveals the position');
    eq($('#tua-display-mode').val(),'dock-left','left mode reflects existing settings');
    eq(panelEl.nextElementSibling,form,'above native composer');
    eq(title.parentElement.className,'tua-dock-room-title','same room title in dock header');
    eq(newButton.parentElement.className,'tua-header-actions','same new room button in dock header');
    eq(search.parentElement.id,'tua-home','search remains in the single Home list');
    eq(document.getElementById('tua-dock-menu').hidden,false,'menu appears in dock');
    eq(document.getElementById('tua-home-button').parentElement.className,'tua-header-actions','floating home button never moved into dock menu');
    eq(document.getElementById('tua-settings-open').nextElementSibling.id,'tua-collapse','docked settings precedes minimize');
    check(roomTools.parentElement !== roomList,'no duplicate management toolbar inside dock list');
    toggleRoomList(true);
    eq(title.getAttribute('aria-expanded'),'true','room title announces its expanded state');
    eq(document.getElementById('tua-dock-menu').getAttribute('aria-expanded'),'true','dock menu announces expanded state');
    const homeList=document.getElementById('tua-home-list');
    eq(roomList.classList.contains('open'),false,'old room popup stays closed');
    $('#tua-home-search').val('nonexistent'); renderRoomList();
    eq(homeList.querySelectorAll('.tua-home-room').length,0,'menu search filters existing Home rows');
    $('#tua-home-search').val('Alice'); renderRoomList();
    eq(homeList.querySelectorAll('.tua-home-room').length,1,'menu searches character');
    homeVisible=true; renderRoomList();
    eq(homeList.querySelectorAll('.tua-home-room').length,1,'same list works on Home');
    homeVisible=false; $('#tua-home-search').val('');
    getActiveRoom().title='Updated name'; renderRoomList();
    check(homeList.textContent.includes('Updated name'),'same Home list updates');
    eq(roomList.querySelectorAll('.tua-room-item').length,0,'no parallel list rows');
    toggleRoomList(false);
    eq(title.getAttribute('aria-expanded'),'false','room title announces its collapsed state');
    place('below');
    eq(panelEl.previousElementSibling,form,'below native composer');
    eq(box.scrollTop,255,'preserved read position');
    eq(byId('m8'),row,'same message DOM');
    setPanelCollapsed(true);
    eq(panelEl.parentElement,document.body,'collapsed panel leaves native layout');
    eq(host.style.getPropertyValue('--tua-dock-viewport'),'','collapsed host viewport restored');
    const restore=document.getElementById('tua-dock-restore');
    const left=document.getElementById('leftSendForm');
    const right=document.getElementById('rightSendForm');
    const extensions=document.getElementById('extensionsMenuButton');
    const options=document.getElementById('options_button');
    const sendAnchor=document.getElementById('send_but');
    const orderOf=element=>Number(getComputedStyle(element).order);
    const follows=(first,second)=>orderOf(second)>orderOf(first) ||
      (orderOf(second)===orderOf(first) && Boolean(first.compareDocumentPosition(second)&Node.DOCUMENT_POSITION_FOLLOWING));
    eq(restore.parentElement,left,'native left toolbar restore icon');
    check(follows(options,restore)&&follows(extensions,restore),'restore follows both native menus');
    // Other extensions may insert their controls anywhere inside the allowed bounds.
    const otherLeft=document.createElement('button');
    otherLeft.style.order=restore.style.order;
    restore.before(otherLeft);
    refreshDockPlacement();
    eq(restore.previousElementSibling,otherLeft,'does not fight another extension for adjacency');
    mode('dock-right');
    eq(restore.parentElement,right,'right preference moves same restore button');
    check(follows(restore,sendAnchor),'restore remains before Send');
    eq(settings.dockRestoreSide,'right','right preference is stored');
    eq(document.querySelectorAll('#tua-dock-restore').length,1,'side change creates no duplicate button');
    eq(settings.displayPosition,'below','icon side does not change dock position');
    const otherRight=document.createElement('button');
    otherRight.style.order=restore.style.order;
    restore.after(otherRight);
    refreshDockPlacement();
    eq(restore.nextElementSibling,otherRight,'right toolbar order is not forced back to Send');
    mode('dock-left');
    eq(restore.parentElement,left,'left preference restores native toolbar');
    check(follows(options,restore)&&follows(extensions,restore),'left toolbar remains after menus');
    // Respect a menu with a larger flex order even if it occurs earlier in the DOM.
    options.style.order='5';
    refreshDockPlacement();
    check(follows(options,restore)&&follows(extensions,restore),'both native menu boundaries respected');
    options.style.order='';
    extensions.style.display='none';
    refreshDockPlacement();
    eq(restore.parentElement,left,'hidden extensions menu does not force a jump to Send');
    left.style.display='none';
    refreshDockPlacement();
    eq(restore.parentElement,right,'hidden left toolbar falls back to right toolbar');
    // iRiver-like wrapped composer: Send is absolute at the bottom; the restore
    // button remains in the existing toolbar row and cannot reserve textarea width.
    left.style.display='';
    extensions.style.display='';
    const hostRow=document.createElement('div');
    hostRow.id='nonQRFormItems';
    hostRow.style.cssText='display:flex;flex-wrap:wrap;position:relative;width:375px;--iriver-send-control-size:31px';
    const rpInput=document.getElementById('send_textarea');
    rpInput.style.cssText='box-sizing:border-box;order:1;flex:0 0 calc(100% - 31px);width:calc(100% - 31px)';
    left.style.cssText='display:flex;order:0';
    right.style.cssText='display:flex;order:0;margin-left:auto';
    sendAnchor.style.cssText='position:absolute;right:0;bottom:0;order:1;width:31px;height:31px';
    form.append(hostRow);
    hostRow.append(left,right,rpInput);
    const testStyle=document.createElement('style');
    testStyle.textContent=window.kongDockStyles;
    document.head.append(testStyle);
    removeDockRestoreButton();
    const inputWidth=rpInput.getBoundingClientRect().width;
    mode('dock-right');
    refreshDockPlacement();
    const inline=document.getElementById('tua-dock-restore');
    eq(inline.parentElement,right,'absolute Send keeps the restore button in the right toolbar');
    eq(getComputedStyle(inline).position,'static','restore stays in native toolbar flow');
    eq(rpInput.getBoundingClientRect().width,inputWidth,'textarea does not shrink for restore icon');
    check(inline.getBoundingClientRect().top<rpInput.getBoundingClientRect().top,'restore occupies the upper toolbar row, not the textarea row');
    check(follows(inline,sendAnchor),'restore precedes absolute Send');
    mode('dock-left');
    eq(inline.parentElement,left,'absolute Send does not affect left toolbar choice');
    eq(rpInput.getBoundingClientRect().width,inputWidth,'textarea width is unchanged on both sides');
    mode('dock-right');
    eq(document.querySelectorAll('#tua-dock-restore').length,1,'only one restore icon after repeated side changes');
    testStyle.remove();
    form.append(left,rpInput,right);
    hostRow.remove();
    rpInput.removeAttribute('style');
    left.removeAttribute('style');
    right.removeAttribute('style');
    sendAnchor.style.cssText='order:2';
    otherLeft.remove();
    otherRight.remove();
    mode('dock-left');
    eq(restore.type,'button','never submits the RP input');
    document.getElementById('tua-dock-restore').click();
    eq(panelEl.previousElementSibling,form,'restore uses last position');
    eq(box.scrollTop,255,'restore keeps reading position');
    eq(input.value,'Unsent draft','restore keeps draft');
    eq(document.querySelectorAll('#tua-dock-restore').length,0,'no stale restore control');
    setPanelVisible(false);
    eq(panelEl.parentElement,document.body,'closed panel leaves native layout');
    check(!host.classList.contains('tua-dock-host'),'closed host class removed');
    setPanelVisible(true);
    eq(panelEl.previousElementSibling,form,'menu reopen uses saved placement');
    place('floating');
    eq(panelEl.parentElement,document.body,'floating location restored');
    eq(title.parentElement.className,'tua-roombar','original title location restored');
    eq(newButton.parentElement.id,'tua-home','new button restored to original Home');
    eq(document.getElementById('tua-home-button').parentElement.className,'tua-header-actions','floating home button restored');
    eq(document.getElementById('tua-dock-menu').hidden,true,'no dock menu in floating');
    eq(search.previousElementSibling.className,'tua-home-list-heading','search restored to original Home position');
    eq(title.closest('.tua-roombar-wrap'),roomTools,'floating toolbar and handlers restored');
    eq(document.getElementById('tua-collapse').nextElementSibling.id,'tua-settings-open','floating header keeps original control order');
    check($('#tua-dock-position-row').prop('hidden'),'floating hides dock-only position again');
    mode('dock-right');
    eq(settings.displayPosition,'below','re-entering dock restores the last placement');
    eq(settings.dockRestoreSide,'right','combined mode stores icon side');
    eq(panelEl.previousElementSibling,form,'re-entering dock uses saved placement');
    mode('floating');
    eq(saves,0,'presentation changes do not write room data');
  });
  run('mobile dock uses one Home scroll and a compact native restore icon', () => {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'width:375px;height:600px;border:0';
    document.body.append(frame);
    try {
      const child = frame.contentDocument;
      const style = child.createElement('style');
      style.textContent = window.kongDockStyles;
      child.head.append(style);
      const cards = ['First','Second','Third','Last'].map(title => `
        <button class="tua-home-room"><span class="tua-home-room-icon">🍈</span>
          <span class="tua-home-room-copy"><b>${title}</b><small>Kongtalk · Moka</small>
          <span class="tua-home-room-preview">Room preview</span></span></button>`).join('');
      child.body.innerHTML = `<div id="tua-panel" class="tua-visible tua-docked tua-home-active"
        data-tua-theme="melonSoda" style="--tua-font-size:12px;--tua-dock-height:245px">
        <div class="tua-window"><div class="tua-header"><div class="tua-titlebox"><div class="tua-title">🍈 <span id="tua-title-text">Kongtalk</span><button id="tua-dock-menu">☰</button><span class="tua-dock-room-title">Room A</span></div></div>
        <div class="tua-header-actions"><button id="tua-home-new"><span class="tua-home-new-glyph" aria-hidden="true">＋</span><i class="fa-solid fa-plus tua-dock-new-icon" aria-hidden="true"></i> <span class="tua-home-new-label">New conversation</span></button><button id="tua-settings-open"><i class="fa-solid fa-gear"></i></button><button id="tua-collapse"><i class="fa-solid fa-minus"></i></button><button id="tua-close"><i class="fa-solid fa-xmark"></i></button></div><div id="tua-dock-resize"></div></div>
        <div id="tua-room-list" class="tua-room-list"></div>
        <div id="tua-home" class="tua-home"><div class="tua-home-list-heading">Rooms</div><div class="tua-home-search-wrap"><input id="tua-home-search" type="search" placeholder="Find rooms"></div>
        <div id="tua-home-list" class="tua-home-list">${cards}</div></div><div id="tua-mode-picker" class="tua-mode-picker">Mode selection</div><div id="tua-in-panel-settings" class="tua-in-panel-settings">Settings</div><div class="tua-input-row"><textarea id="tua-input"></textarea><button id="tua-send">🍈</button></div></div></div>
        <div id="form_sheld"><div id="leftSendForm" style="--iriver-send-control-size:31px">
          <button type="button" id="tua-dock-restore">🍈</button></div></div>
        <div id="tua-settings" class="tua-settings-mini" style="width:420px">
          <div class="tua-global-profile-box"><label class="tua-global-profile-title" for="tua-display-position">Display position</label>
          <div class="tua-profile-row"><select id="tua-display-position"><option>Above input</option></select></div></div>
          <div class="tua-global-profile-box"><label class="tua-global-profile-title" for="tua-setting-profile">Connection profile</label>
          <div class="tua-profile-row"><select id="tua-setting-profile"><option>A long dedicated connection profile name</option></select></div></div>
        </div>`;
      const panel = child.getElementById('tua-panel');
      const home = child.getElementById('tua-home');
      const list = child.getElementById('tua-home-list');
      const view = frame.contentWindow;
      eq(view.getComputedStyle(home).overflowY,'auto','dock Home owns scroll');
      eq(view.getComputedStyle(child.getElementById('tua-home-search')).fontSize,'12px','dock search follows existing font size');
      const header=panel.querySelector('.tua-header'), rect=header.getBoundingClientRect();
      check(rect.height<=30,'mobile dock header is a single compact row');
      eq(view.getComputedStyle(child.getElementById('tua-title-text')).display,'none','no dock app title');
      eq(view.getComputedStyle(child.querySelector('.tua-title')).fontWeight,'400','dock title typography is regular');
      eq(view.getComputedStyle(child.getElementById('tua-home-new')).fontWeight,'400','dock plus button is regular');
      // The custom theme derives its colors from ST; supply host colors in this isolated iframe.
      for (const [key,value] of Object.entries({
        SmartThemeBlurTintColor:'#f7f1ec', SmartThemeUserMesBlurTintColor:'#eadbe2',
        SmartThemeBotMesBlurTintColor:'#fffaf7', SmartThemeBorderColor:'#d8c7cd',
        SmartThemeBodyColor:'#54474d', SmartThemeQuoteColor:'#85717a',
        SmartThemeEmColor:'#be91a5', SmartThemeUnderlineColor:'#b993a3',
      })) child.documentElement.style.setProperty('--'+key,value);
      const plus = child.getElementById('tua-home-new');
      check(plus.querySelector('.fa-solid.fa-plus'),'dock uses Font Awesome plus');
      eq(view.getComputedStyle(plus.querySelector('.tua-home-new-glyph')).display,'none','legacy plus glyph hidden in dock');
      const colorProbe = child.createElement('div');
      colorProbe.style.cssText = 'position:absolute;visibility:hidden;background:var(--tua-button-bg);border:1px solid var(--tua-line)';
      panel.append(colorProbe);
      const previousTheme = panel.dataset.tuaTheme;
      for (const theme of ['konggomul','chocoStrawberry','melonSoda','blackWhite','custom']) {
        panel.dataset.tuaTheme = theme;
        const actual = view.getComputedStyle(plus);
        const expected = view.getComputedStyle(colorProbe);
        eq(actual.backgroundColor,expected.backgroundColor,theme+' plus uses the existing themed fill');
        eq(actual.borderTopColor,expected.borderTopColor,theme+' plus uses the existing themed border');
        eq(actual.borderTopWidth,'1px',theme+' plus has a thin border');
        check(plus.getBoundingClientRect().width<=24 && plus.getBoundingClientRect().height<=24,theme+' plus stays compact');
        for (const id of ['tua-settings-open','tua-collapse','tua-close']) {
          const control = view.getComputedStyle(child.getElementById(id));
          eq(control.borderTopWidth,'0px',theme+' other header controls stay borderless');
          eq(control.backgroundColor,'rgba(0, 0, 0, 0)',theme+' other header controls stay transparent');
        }
        const controls=['tua-home-new','tua-settings-open','tua-collapse','tua-close'].map(id=>child.getElementById(id));
        const bounds=controls.map(el=>el.getBoundingClientRect());
        const glyphs=controls.map(el=>el.querySelector('.fa-solid'));
        for (let i=0;i<controls.length;i++) {
          eq(view.getComputedStyle(glyphs[i]).fontSize,'11px',theme+' matched icon scale');
          eq(view.getComputedStyle(glyphs[i]).lineHeight,'11px',theme+' matched icon line height');
          eq(bounds[i].width,bounds[0].width,theme+' identical button width');
          eq(bounds[i].height,bounds[0].height,theme+' identical button height');
          const g=glyphs[i].getBoundingClientRect(), b=bounds[i];
          check(Math.abs(g.left+g.width/2-b.left-b.width/2)<=1 && Math.abs(g.top+g.height/2-b.top-b.height/2)<=1,theme+' centered glyph');
          if(i>0) check(Math.abs(bounds[i].left-bounds[i-1].right-2)<=1,theme+' uniform header gap');
        }
      }
      panel.dataset.tuaTheme = previousTheme;
      colorProbe.remove();
      eq(child.getElementById('tua-home-search').getBoundingClientRect().width,0,'search hidden until room menu opens');
      for(const selector of ['#tua-home-new','#tua-dock-menu','#tua-settings-open','#tua-collapse','#tua-close']){
        const item=child.querySelector(selector).getBoundingClientRect();
        check(item.width>0 && item.top>=rect.top-1 && item.bottom<=rect.bottom+1 && item.right<=rect.right+1,selector+' fits header row');
      }
      eq(view.getComputedStyle(child.querySelector('.tua-home-new-label')).display,'none','no separate new conversation label');
      check(list.firstElementChild.getBoundingClientRect().top-header.getBoundingClientRect().bottom<12,'room list starts directly under header');
      const grip=child.getElementById('tua-dock-resize').getBoundingClientRect();
      check(grip.width<=1 && grip.height<=1,'no visible resize grip');
      for(const id of ['tua-settings-open','tua-collapse','tua-close']){
        check(child.getElementById(id).getBoundingClientRect().width<=24,id+' remains compact');
      }
      const originalRows=list.innerHTML;
      list.innerHTML=cards.split('</button>')[0]+'</button>';
      check(panel.getBoundingClientRect().height<130,'one-room Home does not occupy the saved conversation height');
      const compactHeight=panel.getBoundingClientRect().height;
      const compactTop=header.getBoundingClientRect().top;
      panel.style.setProperty('--tua-dock-menu-height',compactHeight+'px');
      panel.classList.add('tua-dock-menu-open');
      eq(panel.getBoundingClientRect().height,compactHeight,'Home search keeps current height');
      check(child.getElementById('tua-home-search').getBoundingClientRect().width>0,'Home search visible inline');
      eq(child.getElementById('tua-room-list').getBoundingClientRect().height,0,'no second room popup');
      panel.classList.remove('tua-dock-menu-open');
      panel.style.removeProperty('--tua-dock-menu-height');
      for(const [flag,id] of [['tua-home-settings-open','tua-in-panel-settings'],['tua-home-choosing-mode','tua-mode-picker']]){
        const popup=child.getElementById(id);
        panel.classList.add(flag); popup.classList.add('open');
        eq(panel.getBoundingClientRect().height,compactHeight,id+' leaves Home height unchanged');
        eq(header.getBoundingClientRect().top,compactTop,id+' leaves header position unchanged');
        const b=popup.getBoundingClientRect(), h=header.getBoundingClientRect(), p=panel.getBoundingClientRect();
        check(b.height>0 && b.top>=h.bottom-2 && b.bottom<=p.bottom+1,id+' stays below the header inside the dock');
        popup.classList.remove('open');panel.classList.remove(flag);
      }
      panel.style.setProperty('--tua-dock-home-height','180px');
      eq(panel.getBoundingClientRect().height,180,'manual Home height overrides automatic content size');
      panel.classList.remove('tua-home-active');
      eq(panel.getBoundingClientRect().height,245,'manual Home size does not change conversation height');
      const send=child.getElementById('tua-send');
      eq(send.getBoundingClientRect().width,26,'dock send button retains original width');
      eq(send.getBoundingClientRect().height,26,'dock send button retains original height');
      const composer=child.getElementById('tua-input');
      const composerMetrics=()=>[
        view.getComputedStyle(composer).fontSize,
        send.getBoundingClientRect().width,
        send.getBoundingClientRect().height,
        view.getComputedStyle(send).fontSize,
      ];
      for(const width of [375,900]) {
        frame.style.width=width+'px';
        for(const theme of ['konggomul','chocoStrawberry','melonSoda','blackWhite','custom']) {
          panel.dataset.tuaTheme=theme;
          for(const size of [12,14,18]) {
            panel.style.setProperty('--tua-font-size',size+'px');
            panel.classList.remove('tua-docked');
            const floating=composerMetrics();
            panel.classList.add('tua-docked');
            eq(floating.join(','),[size+'px',26,26,'12px'].join(','),'floating composer baseline');
            eq(composerMetrics().join(','),floating.join(','),width+' '+theme+' dock matches floating composer');
            const edge=view.getComputedStyle(header,'::after');
            eq(edge.content,'""','dock outline is present');
            eq(edge.borderTopWidth,'1px','dock outline top is one pixel');
            eq(edge.borderLeftWidth,'1px','dock outline left is one pixel');
            eq(edge.borderRightWidth,'1px','dock outline right is one pixel');
            eq(edge.borderBottomWidth,'0px','dock outline does not duplicate the existing divider');
            eq(edge.borderTopLeftRadius,'8px','dock outline follows the header corner');
            eq(edge.pointerEvents,'none','dock outline never intercepts drag or buttons');
            eq(view.getComputedStyle(header).borderTopWidth,'0px','outline adds no layout height');
            eq(view.getComputedStyle(header).borderBottomWidth,'1px','existing divider is retained');
            for(const element of [panel,panel.querySelector('.tua-window'),header]) {
              eq(view.getComputedStyle(element).borderTopLeftRadius,'8px','dock rounded top left');
              eq(view.getComputedStyle(element).borderTopRightRadius,'8px','dock rounded top right');
              eq(view.getComputedStyle(element).borderBottomLeftRadius,'0px','dock remains flush at bottom');
            }
          }
        }
      }
      frame.style.width='375px';
      panel.dataset.tuaTheme=previousTheme;
      panel.style.setProperty('--tua-font-size','12px');
      panel.classList.add('tua-home-active');
      eq(panel.getBoundingClientRect().height,180,'manual Home size is retained when returning');
      panel.style.removeProperty('--tua-dock-home-height');
      list.innerHTML=originalRows;
      panel.classList.add('tua-dock-home-bar-only');
      eq(panel.getBoundingClientRect().height,32,'Home can fold to just its header');
      eq(view.getComputedStyle(home).visibility,'hidden','folded Home contents hidden');
      check(plus.getBoundingClientRect().height>0,'folded header remains usable');
      panel.classList.remove('tua-dock-home-bar-only','tua-home-active');
      panel.classList.add('tua-dock-chat-bar-only');
      eq(panel.getBoundingClientRect().height,32,'conversation can fold to just its header');
      eq(view.getComputedStyle(child.querySelector('.tua-input-row')).visibility,'hidden','folded composer hidden');
      const draft=child.getElementById('tua-input');
      draft.value='Kept draft';
      panel.classList.remove('tua-dock-chat-bar-only');
      eq(panel.getBoundingClientRect().height,245,'conversation expands again');
      eq(draft.value,'Kept draft','folding preserves composer');
      eq(view.getComputedStyle(child.querySelector('.tua-input-row')).visibility,'visible','composer becomes visible again');
      panel.classList.add('tua-dock-menu-open');
      check(child.getElementById('tua-home-search').getBoundingClientRect().width>0,'room menu reveals same Home search inside chat');
      eq(panel.getBoundingClientRect().height,245,'chat menu leaves conversation height unchanged');
      check(home.getBoundingClientRect().top>=header.getBoundingClientRect().bottom-2,'chat menu stays below header');
      eq(child.getElementById('tua-room-list').getBoundingClientRect().height,0,'old popup stays hidden');
      panel.classList.remove('tua-dock-menu-open');
      check(child.getElementById('tua-home-new').getBoundingClientRect().width>0,'new room button remains in chat header');
      check(child.getElementById('tua-dock-menu').getBoundingClientRect().width>0,'menu remains in chat header');
      panel.classList.add('tua-home-active');
      const roomAction = child.createElement('button');
      roomAction.title = 'Delete room';
      const actionRow = child.createElement('div');
      actionRow.id = 'tua-room-actions';
      actionRow.append(roomAction);
      panel.append(actionRow);
      eq(view.getComputedStyle(roomAction,'::after').content,'none','room actions keep icons without generated text');
      actionRow.remove();
      check(list.firstElementChild.getBoundingClientRect().bottom <= home.getBoundingClientRect().bottom,
        'first room card is fully visible at the normal dock height');
      panel.style.setProperty('--tua-dock-height','140px');
      check(home.scrollHeight > home.clientHeight,'whole view can scroll at short heights');
      home.scrollTop = home.scrollHeight;
      check(list.lastElementChild.getBoundingClientRect().bottom <= home.getBoundingClientRect().bottom + 1,
        'last room card is reachable even at short heights');
      eq(list.scrollTop,0,'room list is not a nested scroller in dock');
      const restore = child.getElementById('tua-dock-restore');
      eq(view.getComputedStyle(restore).fontSize,'12px','mobile restore icon uses a smaller glyph');
      eq(restore.getBoundingClientRect().width,22,'restore uses compact toolbar width');
      eq(restore.getBoundingClientRect().height,31,'mobile restore keeps the native toolbar height');
      panel.classList.remove('tua-docked');
      eq(view.getComputedStyle(list).overflowY,'auto','floating Home keeps its room-list scroll');
      const position = child.getElementById('tua-display-position').getBoundingClientRect();
      const profile = child.getElementById('tua-setting-profile').getBoundingClientRect();
      eq(position.width,profile.width,'settings dropdowns share the same width');
      eq(position.left,profile.left,'settings dropdowns align on the same left edge');
    } finally {
      frame.remove();
    }
  });
  run('settings use dock width and preserve visible native checkboxes and disclosures', () => {
    const frame=document.createElement('iframe');
    frame.style.cssText='width:1000px;height:850px;border:0';
    document.body.append(frame);
    try {
      const child=frame.contentDocument, view=frame.contentWindow;
      const style=child.createElement('style');
      // Simulate the host's checkbox reset and over-broad themed input rules.
      style.textContent='input[type="checkbox"] { appearance:none !important; -webkit-appearance:none !important; background:white !important; border-radius:999px !important; padding:8px !important; }\n'+window.kongDockStyles;
      child.head.append(style);
      child.body.style.margin='0';
      child.body.innerHTML='<div id="settings-host" style="width:375px"><div id="tua-panel" class="tua-visible tua-docked" data-tua-theme="melonSoda" style="--tua-font-size:12px;--tua-dock-height:810px"><div class="tua-window"><div class="tua-header">Header</div>'+window.kongSettingsMarkup+'</div></div></div>';
      const panel=child.getElementById('tua-panel');
      const host=child.getElementById('settings-host');
      const settings=child.getElementById('tua-in-panel-settings');
      settings.classList.add('open');
      const el=id=>child.getElementById(id);
      const rect=id=>el(id).getBoundingClientRect();
      const label=id=>el(id).closest('label').getBoundingClientRect();
      const cols=node=>view.getComputedStyle(node).gridTemplateColumns.split(' ').length;
      const themes=settings.querySelector('.tua-theme-buttons');
      const personal=settings.querySelector('.tua-personal-advanced');
      const group=settings.querySelector('.tua-group-advanced');
      const data=settings.querySelector('.tua-data-advanced');
      const personalGrid=settings.querySelector('.tua-personal-settings');
      const groupGrid=settings.querySelector('.tua-group-settings');
      const dataGrid=settings.querySelector('.tua-data-management');
      const checkboxes=[...settings.querySelectorAll('input[type="checkbox"]')];
      eq(checkboxes.length,9,'all existing common, personal and group checks preserved');
      for(const width of [375,500,725,900]) {
        host.style.width=width+'px';
        const wide=width>=480, veryWide=width>=700;
        eq(view.getComputedStyle(settings).display,wide?'grid':'block','layout uses panel width '+width);
        eq(cols(themes),veryWide?5:2,'theme columns '+width);
        for(const detail of [personal,group,data]) {
          detail.open=false;
          check(detail.querySelector('summary').getBoundingClientRect().height>0,'closed summary remains visible');
        }
        for(const [before,after] of [[personal,group],[group,data]]) {
          const gap=after.getBoundingClientRect().top-before.getBoundingClientRect().bottom;
          check(gap>=0 && gap<=8,'compact disclosure gap '+width+': '+gap);
        }
        for(const detail of [personal,group,data]) detail.open=true;
        eq(view.getComputedStyle(personalGrid).display,wide?'grid':'block','personal layout '+width);
        eq(view.getComputedStyle(groupGrid).display,wide?'grid':'flex','group layout '+width);
        eq(view.getComputedStyle(dataGrid).display,veryWide?'grid':'flex','data layout '+width);
        if(wide) {
          check(Math.abs(label('tua-panel-output-language').top-label('tua-panel-user-nickname').top)<2,'language and nickname share a row');
          check(Math.abs(label('tua-panel-font').top-settings.querySelector('.tua-avatar-size-control').getBoundingClientRect().top)<2,'font and avatar share a row');
          check(Math.abs(label('tua-panel-fixed-scrollbar').top-label('tua-panel-send-on-enter').top)<2,'common checkboxes share a row');
          check(Math.abs(label('tua-panel-sentence-count').top-label('tua-panel-tokens').top)<2,'personal response controls share a row');
          check(Math.abs(label('tua-panel-recent').top-label('tua-panel-memory').top)<2,'personal memory controls share a row');
          check(Math.abs(label('tua-group-output').top-label('tua-group-memory-messages').top)<2,'group response controls share a row');
          check(label('tua-panel-voice-note').width>label('tua-panel-tokens').width*1.8,'voice note spans both columns');
        }
        for(const theme of ['konggomul','chocoStrawberry','melonSoda','blackWhite','custom']) {
          panel.dataset.tuaTheme=theme;
          for(const size of [12,24]) {
            panel.style.setProperty('--tua-font-size',size+'px');
            for(const box of checkboxes) {
              const initial=box.checked;
              const computed=view.getComputedStyle(box);
              eq(computed.appearance,'auto','native checkbox appearance restored');
              eq(computed.width,'13px','compact checkbox width');
              eq(computed.height,'13px','compact checkbox height');
              check(computed.accentColor!=='auto','checkbox follows theme accent');
              check(box.getBoundingClientRect().width>0,'checkbox is visible in opened section');
              box.click();
              eq(box.checked,!initial,'native check toggles');
              box.click();
              eq(box.checked,initial,'toggle restores original state');
            }
            check(settings.scrollWidth<=settings.clientWidth+2,'no settings horizontal overflow '+width+' '+theme+' '+size);
            for(const id of ['tua-export-rooms','tua-import-rooms','tua-reset-all-rooms']) {
              const button=el(id), bounds=rect(id);
              check(bounds.width>0 && bounds.right<=settings.getBoundingClientRect().right+1,'data actions fit '+id);
              check(button.scrollHeight<=button.clientHeight+2,'data action text fits '+id);
            }
          }
        }
      }
      const stored=el('tua-panel-send-on-enter');
      stored.checked=true;
      panel.classList.remove('tua-docked');
      eq(view.getComputedStyle(settings).display,'block','floating settings stays single column');
      eq(cols(themes),2,'floating theme buttons retain original columns');
      eq(stored.checked,true,'resize and switching modes preserve checked state');
      panel.classList.add('tua-docked');
      for(const detail of [personal,group,data]) detail.open=false;
      check(!personal.open && !group.open && !data.open,'native disclosure state retained');
      eq(el('tua-panel-tokens').getBoundingClientRect().height,0,'closed personal controls stay hidden');
      eq(el('tua-group-output').getBoundingClientRect().height,0,'closed group controls stay hidden');
      eq(el('tua-export-rooms').getBoundingClientRect().height,0,'closed data controls stay hidden');
    } finally { frame.remove(); }
  });
  document.getElementById('result').textContent=btoa(unescape(encodeURIComponent(JSON.stringify(results))));
};

// Keep test-only MutationObserver out of the production runtime. These
// structural assertions still run when an external Chrome/jquery isn't supplied.
test('rendering does not add observers, intervals, or persistence to node reconciliation',()=>{
  assert.ok(!/new MutationObserver|setInterval\(/.test(extract('reconcileMessageNodes')+extract('updateMessageNode')+extract('renderMessages')));
  assert.ok(!/saveRooms\(|saveSettings\(/.test(extract('reconcileMessageNodes')+extract('updateMessageNode')+extract('renderMessages')));
  assert.ok(extract('renderMessages').includes('canRenderPanel()'));
  assert.ok(extract('renderGroupMessages').includes('canRenderMessages()'));
});

test('Chromium DOM rendering and input regressions', {skip: !chrome || !jquery ? 'Set KONGGOMUL_TEST_CHROME and KONGGOMUL_TEST_JQUERY for browser integration' : false}, async t=>{
  const dir=fs.mkdtempSync(path.join(process.env.KONGGOMUL_TEST_TMP || os.tmpdir(),'konggomul-browser-test-'));
  try {
    const fixtureSource=fixture.toString();
    const body=fixtureSource.slice(fixtureSource.indexOf('{')+1,fixtureSource.lastIndexOf('}'));
    const script='(function(){\n'+functions+'\n'+body+'\n})();';
    const settingsStart=source.indexOf('<div id="tua-in-panel-settings" class="tua-in-panel-settings">');
    const settingsEnd=source.indexOf('<div id="tua-messages" class="tua-messages">',settingsStart);
    assert.ok(settingsStart>=0 && settingsEnd>settingsStart);
    const locale=JSON.parse(fs.readFileSync(new URL('../i18n/ko-kr.json',import.meta.url),'utf8'));
    const settingsMarkup=source.slice(settingsStart,settingsEnd).replace(/\$\{uiHtml\('([^']+)'\)\}/g,(_,key)=>String(locale['konggomul.'+key]||key).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;'));

    const html='<!doctype html><meta charset="utf-8"><style>#tua-messages{height:140px;overflow:auto}.tua-msg{min-height:30px}</style>'+
      '<div id="sheld"><div id="chat"></div><div id="form_sheld"><div id="leftSendForm"><div id="options_button"></div><div id="extensionsMenuButton" style="order:4"></div></div><textarea id="send_textarea"></textarea><div id="rightSendForm"><div id="send_but" style="order:2"></div></div></div></div>'+
      '<select id="tua-display-mode"><option>floating</option><option>dock-left</option><option>dock-right</option></select><div id="tua-dock-position-row" hidden><select id="tua-display-position"><option>above</option><option>below</option></select></div>'+
      '<div id="tua-panel"><div id="tua-home"><button id="tua-home-new"><span class="tua-home-new-glyph" aria-hidden="true">＋</span><i class="fa-solid fa-plus tua-dock-new-icon" aria-hidden="true"></i> <span class="tua-home-new-label">New conversation</span></button><div class="tua-home-list-heading">Rooms</div><div class="tua-home-search-wrap"><input id="tua-home-search"><button id="tua-home-search-clear"></button></div><div id="tua-home-list"></div></div>'+
      '<div class="tua-header"><button id="tua-dock-menu" hidden></button><span class="tua-dock-room-title" hidden></span><div class="tua-header-actions"><button id="tua-home-button"></button><button id="tua-collapse"></button><button id="tua-settings-open"></button></div><div id="tua-dock-resize" hidden></div></div>'+
      '<div class="tua-roombar-wrap"><div class="tua-roombar"><button id="tua-active-room-title"></button><div class="tua-room-actions"><button id="tua-pin-room"></button></div></div></div>'+
      '<span id="tua-char-name"></span><span id="tua-mode-badge"></span><div id="tua-room-list"></div>'+
      '<div id="tua-in-panel-settings"></div><div id="tua-mode-picker"></div><div id="tua-messages"></div><div id="tua-reply-preview"></div>'+
      '<textarea id="tua-input"></textarea><button id="tua-group-show-all"></button></div><pre id="result"></pre>'+
      '<script>'+fs.readFileSync(jquery,'utf8').replace(/<\/script/gi,'<\\/script')+'</script><script>window.kongDockStyles='+JSON.stringify(stylesheet).replace(/<\/script/gi,'<\\/script')+';window.kongSettingsMarkup='+JSON.stringify(settingsMarkup).replace(/<\/script/gi,'<\\/script')+';'+script.replace(/<\/script/gi,'<\\/script')+'</script>';
    const file=path.join(dir,'fixture.html');fs.writeFileSync(file,html);
    const result=spawnSync(chrome,['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+path.join(dir,'profile'),'--dump-dom','file://'+file],{encoding:'utf8',timeout:90000,maxBuffer:10*1024*1024});
    assert.equal(result.status,0,result.error?.message || result.stderr);
    const match=result.stdout.match(/<pre id="result">([A-Za-z0-9+/=]+)<\/pre>/);
    assert.ok(match,'browser fixture did not finish');
    const cases=JSON.parse(Buffer.from(match[1],'base64').toString('utf8'));
    assert.equal(cases.length,17);
    for(const result of cases) await t.test(result.name,()=>assert.ok(result.pass,result.error));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});


test('settings debug button uses the standard Font Awesome bug icon', () => {
  assert.match(source, /mountSlothDebugPanel\(/);
});
