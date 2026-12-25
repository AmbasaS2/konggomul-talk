// Safety regressions: execute the actual source functions with isolated ST/file API stubs.
// No live RP data, network API calls, DOM polling or runtime extension changes.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const storage = readFileSync(new URL('../room-storage.js', import.meta.url), 'utf8');
const clone = x => JSON.parse(JSON.stringify(x));

test('the backup metadata version matches the installed manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(source.match(/^const EXTENSION_VERSION = '([^']+)';$/m)?.[1], manifest.version);
});
function extract(name) {
  let start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name);
  if (source.slice(start - 6, start) === 'async ') start -= 6;
  const end = source.indexOf('\n}', start);
  assert.ok(end > start, name);
  return source.slice(start, end + 2);
}
function fixture(names, locals, exports) {
  return new Function(locals + '\n' + names.map(extract).join('\n') + '\nreturn ' + exports)();
}
async function until(predicate) {
  for (let i = 0; i < 100 && !predicate(); i++) await Promise.resolve();
  assert.ok(predicate(), 'expected asynchronous operation to start');
}

test('queued writes never replace newer live room state', async () => {
  const f = fixture(['persistRoomSnapshot'], [
    "let roomState = {rooms:[{id:'r', title:'old', pinned:false, messages:['x']}]};",
    "let cleanInProgress=false,persistenceEpoch=1,lifecycleEpoch=1,roomFilesReady=true,roomFileStoreCache={},roomFileRevisions={},roomSaveQueue=Promise.resolve();const loadRoomOwnerSnapshot=async()=>true;",
    "let roomFileIndex={keys:['avatar:A'],labels:{'avatar:A':'A'}};const unsavedRoomOwners=new Set();",
    "const isSharedRoomStore=()=>false,normalizeStoredRoomState=x=>x,ctx=()=>({}),getRoomOwnerLabel=()=> 'A',withRoomStorageLock=fn=>fn();",
    "const writes=[];function writeRoomSnapshot(key,data,rev,c,label,writeId){return new Promise(resolve=>writes.push({data,rev,writeId,resolve}));}",
  ].join('\n'), '{persistRoomSnapshot,writes,state:()=>roomState,cache:()=>roomFileStoreCache}');
  f.state().rooms[0].title='new';
  const p1=f.persistRoomSnapshot('avatar:A',f.state());
  await until(()=>f.writes.length===1);
  f.state().rooms[0].pinned=true;
  const p2=f.persistRoomSnapshot('avatar:A',f.state());
  f.writes[0].resolve({revision:1,writeId:'one'});
  await p1;
  assert.equal(f.state().rooms[0].pinned,true);
  f.state().rooms[0].messages=[];
  const p3=f.persistRoomSnapshot('avatar:A',f.state());
  await until(()=>f.writes.length===2);
  assert.equal(f.writes[1].data.rooms[0].pinned,true);
  assert.equal(f.writes[1].writeId,'one');
  f.writes[1].resolve({revision:2,writeId:'two'});
  await p2;
  await until(()=>f.writes.length===3);
  assert.deepEqual(f.writes[2].data.rooms[0],{id:'r',title:'new',pinned:true,messages:[]});
  f.writes[2].resolve({revision:3,writeId:'three'});
  await p3;
  assert.deepEqual(f.cache()['avatar:A'],f.state());
});

test('exact avatar keys isolate CJK, punctuation and long filenames', () => {
  const f=fixture(['legacyCharacterKey','resolveCharacterStorageKey'],
    "const isSharedRoomStore=x=>['__konggomul_guest_ooc__','__konggomul_group_talk__'].includes(x);",
    '{legacyCharacterKey,resolveCharacterStorageKey}');
  assert.equal(f.legacyCharacterKey('太郎.png'),f.legacyCharacterKey('花子.png'));
  assert.notEqual(f.resolveCharacterStorageKey('太郎.png'),f.resolveCharacterStorageKey('花子.png'));
  assert.notEqual(f.resolveCharacterStorageKey('A B.png'),f.resolveCharacterStorageKey('A_B.png'));
  assert.notEqual(f.resolveCharacterStorageKey('x'.repeat(130)+'a.png'),f.resolveCharacterStorageKey('x'.repeat(130)+'b.png'));
  assert.equal(f.resolveCharacterStorageKey('한글.png'),'한글.png');
  assert.equal(f.resolveCharacterStorageKey('太郎.png',{'__.png':'太郎.png'}),'__.png');
  assert.equal(f.resolveCharacterStorageKey('花子.png',{'__.png':'太郎.png'}),'avatar:花子.png');
  assert.notEqual(f.resolveCharacterStorageKey('__konggomul_guest_ooc__'),'__konggomul_guest_ooc__');
});

test('legacy identity binding preserves unique owner and archives ambiguous files', () => {
  const f=fixture(['rawCharacterIdentity','legacyCharacterKey','resolveCharacterStorageKey','bindLegacyCharacterKeys'],[
    "const GUEST_ROOM_STORE_KEY='guest', GROUP_ROOM_STORE_KEY='group',isSharedRoomStore=k=>k==='guest'||k==='group';",
    "const settings={legacyCharacterKeyOwners:{},roomVoiceNotes:{},guestVoiceNotes:{},guestRecentCharacters:[]};",
    "const store={'__.png':{rooms:[{id:'ambiguous'}]},'_.png':{rooms:[{id:'unique'}]}};",
    "const chars=[{avatar:'太郎.png',name:'太郎'},{avatar:'花子.png',name:'花子'},{avatar:'月.png',name:'月'}];",
    "const roomFileIndex={labels:{'_.png':'月'}};let saves=0;const alerts=[];",
    "const ctx=()=>({characters:chars}),getSettings=()=>settings,getServerRoomStore=()=>store,getCharName=c=>c.name,saveSettings=()=>saves++,uiText=x=>x,alert=x=>alerts.push(x);",
  ].join('\n'),'{bindLegacyCharacterKeys,resolveCharacterStorageKey,settings,store,alerts,chars,getSaves:()=>saves}');
  f.bindLegacyCharacterKeys();
  assert.deepEqual(f.settings.legacyCharacterKeyOwners,{'__.png':null,'_.png':'月.png'});
  assert.equal(f.resolveCharacterStorageKey('太郎.png',f.settings.legacyCharacterKeyOwners),'avatar:太郎.png');
  assert.equal(f.resolveCharacterStorageKey('月.png',f.settings.legacyCharacterKeyOwners),'_.png');
  assert.equal(f.store['__.png'].rooms[0].id,'ambiguous');
  f.chars.push({avatar:'火.png',name:'火'});
  f.bindLegacyCharacterKeys();
  assert.equal(f.resolveCharacterStorageKey('火.png',f.settings.legacyCharacterKeyOwners),'avatar:火.png');
  assert.equal(f.getSaves(),1);
  assert.equal(f.alerts.length,1);
});

function fileFixture() {
  const files = new Map(); let seq=0, queue=Promise.resolve(), requests=0;
  const verifies = [];
  const environment={crypto:{randomUUID:()=> 'id-'+(++seq)}, navigator:{locks:{request:(name,work)=>{
    requests++; assert.equal(name,'konggomul-room-storage-v1');
    const pending=queue.then(work);queue=pending.catch(()=>{});return pending;
  }}}};
  class BlobStub {constructor(parts){this.raw=parts.join('');}}
  class ReaderStub {readAsDataURL(blob){this.result='data:,'+blob.raw;this.onload();}}
  const fetchStub=async (path,opts)=>{
    const body=opts.body?JSON.parse(opts.body):null;
    let result;
    if(path==='/api/files/verify') {
      verifies.push(body.urls);
      result=Object.fromEntries(body.urls.map(url=>[url,files.has(url)]));
    }
    else if(path==='/api/files/upload') {const target='/user/files/'+body.name;files.set(target,JSON.parse(body.data));result={path:target};}
    else if(path==='/api/files/delete'){files.delete(body.path);result={};}
    else if(opts.method==='GET'&&files.has(path)) result=files.get(path);
    else throw Error('unexpected request '+path);
    return {ok:true,json:async()=>clone(result)};
  };
  const f=new Function('globalThis','fetch','Blob','FileReader',storage.replace(/^export /gm,'')+'\nreturn {withRoomStorageLock,writeRoomSnapshot,readRoomSnapshot,roomFilePath,legacyRoomFilePath,ROOM_FILE_FORMAT}')(environment,fetchStub,BlobStub,ReaderStub);
  return {...f,files,verifies,context:{getRequestHeaders:()=>({})},requests:()=>requests};
}

test('one probe looks up both room file names and keeps the existing hash-only path on save', async()=>{
  const f=fileFixture(), key='old.png';
  const old=f.legacyRoomFilePath(key), named=f.roomFilePath(key);
  f.files.set(old,{format:f.ROOM_FILE_FORMAT,ownerKey:key,revision:1,data:{rooms:[]}});
  await f.writeRoomSnapshot(key,{rooms:[{id:'saved'}]},1,f.context);
  assert.deepEqual(f.verifies,[[named,old],[old]]);
  assert.equal(f.files.has(named),false);
  f.files.set(named,clone(f.files.get(old)));
  await assert.rejects(f.readRoomSnapshot(key,f.context),/Duplicate old and new room files/);
});

test('legacy snapshot upgrades without losing data; same-revision foreign writer is detected', async()=>{
  const f=fileFixture(), key='avatar:月.png';
  f.files.set(f.roomFilePath(key),{format:f.ROOM_FILE_FORMAT,ownerKey:key,revision:1,data:{rooms:[{id:'old'}]}});
  assert.deepEqual(await f.readRoomSnapshot(key,f.context),{revision:1,writeId:'',data:{rooms:[{id:'old'}]}});
  const token=await f.writeRoomSnapshot(key,{rooms:[{id:'old'},{id:'new'}]},1,f.context);
  assert.equal(token.revision,2); assert.ok(token.writeId);
  const stored=f.files.get(f.roomFilePath(key));stored.writeId='foreign';
  await assert.rejects(f.writeRoomSnapshot(key,{rooms:[]},2,f.context,'',token.writeId),/Room data changed/);
  assert.equal((await f.readRoomSnapshot(key,f.context)).data.rooms.length,2);
});

test('same-origin concurrent writes serialize and reject stale token', async()=>{
  const f=fileFixture(), key='A.png';
  const initial=await f.writeRoomSnapshot(key,{rooms:[]},0,f.context);
  const first=f.withRoomStorageLock(()=>f.writeRoomSnapshot(key,{rooms:['first']},initial.revision,f.context,'A',initial.writeId));
  const second=f.withRoomStorageLock(()=>f.writeRoomSnapshot(key,{rooms:['second']},initial.revision,f.context,'A',initial.writeId));
  await first;
  await assert.rejects(second,/Room data changed/);
  assert.deepEqual((await f.readRoomSnapshot(key,f.context)).data.rooms,['first']);
  assert.equal(f.requests(),2);
});

test('import is pinned to original character and invalidated by lifecycle or persistence epoch', async()=>{
  const f=fixture(['importCurrentCharacterRooms'],[
    "let currentKey='A',lifecycleEpoch=1,persistenceEpoch=1,lifecycleEnabled=true,roomFilesReady=true,cleanInProgress=false,groupStartPending=false,generationInFlight=false,roomStateCharKey='B',roomState={},activeRoomId=null;",
    "const writes=[],alerts=[],settings={roomVoiceNotes:{}};let reader;",
    "class FileReader{constructor(){reader=this;}readAsText(){} }",
    "const getCharKey=()=>currentKey,confirm=()=>true,uiText=(key,msg)=>key+':'+(msg||''),uiError=k=>Error(k),uiErrorDetail=e=>e.message,alert=t=>alerts.push(t),console={error:()=>{}};",
    "const normalizeImportedRoomState=x=>x,getRoomMode=r=>r.mode,persistRoomSnapshot=async(k,d)=>writes.push([k,d]),saveRooms=async()=>{},getSettings=()=>settings,saveSettings=()=>{},renderAll=()=>{},setStatus=()=>{};",
  ].join('\n'),'{importCurrentCharacterRooms,writes,alerts,settings,setKey:k=>currentKey=k,advance:()=>lifecycleEpoch++,reset:()=>persistenceEpoch++,reader:()=>reader}');
  const input={files:[{}],value:'file'};
  const payload={rooms:[{id:'r',mode:'kongtalk'}],voiceNote:'note'};
  const start=()=>{input.value='file';f.importCurrentCharacterRooms({target:input});f.reader().result=JSON.stringify(payload);return f.reader();};
  let r=start();f.setKey('B');await r.onload();assert.equal(f.writes.length,0);assert.equal(input.value,'');
  f.setKey('A');r=start();f.advance();await r.onload();assert.equal(f.writes.length,0);
  r=start();f.reset();await r.onload();assert.equal(f.writes.length,0);
  r=start();await r.onload();assert.equal(f.writes[0][0],'A');assert.equal(f.settings.roomVoiceNotes.A,'note');
  r=start();r.result=JSON.stringify({rooms:[{id:'guest',mode:'guestOoc'}]});await r.onload();assert.equal(f.writes.length,1);
});

test('duplicate room and message identifiers fail before any import replacement',()=>{
  const f=fixture(['normalizeImportedRoomState'],
    "const uiError=k=>Error(k),defaultRoomTitle=()=> 'room',RETIRED_MODE_KEYS=new Set(),migrateModeKey=x=>x||'kongtalk',normalizeAssistantVariantState=(role,content)=>({content}),normalizeQuotedReference=()=>null;",
    '{normalizeImportedRoomState}');
  assert.throws(()=>f.normalizeImportedRoomState({rooms:[{id:'r'},{id:'r'}]}),/invalidBackup/);
  assert.throws(()=>f.normalizeImportedRoomState({rooms:[{id:'r',messages:[{id:'m'},{id:'m'}]}]}),/invalidBackup/);
  assert.throws(()=>f.normalizeImportedRoomState({rooms:[null]}),/invalidBackup/);
  assert.equal(f.normalizeImportedRoomState({rooms:[{id:'r',messages:[{id:'a',content:'first'},{id:'b',content:'second'}]}]}).rooms[0].messages.length,2);
});

test('explicit empty rooms survive storage normalization',()=>{
  const f=fixture(['normalizeStoredRoomState'],[
    "const RETIRED_MODE_KEYS=new Set(),migrateModeKey=x=>x||'kongtalk',defaultRoomTitle=()=> 'room',recomputeRoomLastMessageAt=()=>{},normalizeTombstoneMap=x=>x||{},pruneExpiredDeletionMarkers=()=>{},getRoomStateUpdatedAt=x=>x.updatedAt;",
  ].join('\n'),'{normalizeStoredRoomState}');
  const data=f.normalizeStoredRoomState({rooms:[{id:'a',title:'A'},{id:'b',title:'B'}]});
  assert.deepEqual(data.rooms.map(r=>r.id),['a','b']);
});

test('hidden RP messages are excluded before applying recent context limit',()=>{
  const f=fixture(['getRecentChatBlock'],
    "const getSettings=()=>({recentMessages:2}),ctx=()=>({chat:[{mes:'older'},{mes:'hidden',is_system:true},{mes:'latest'}]}),getCharName=()=> 'C',appendSceneBoardToLastMessageText=t=>t+' [board]';",
    '{getRecentChatBlock}');
  const result=f.getRecentChatBlock();
  assert.ok(result.includes('older'));assert.ok(result.includes('latest [board]'));assert.ok(!result.includes('hidden'));
});

test('voice note edits coalesce and flush exactly once; guest notes remain separate',async()=>{
  const f=fixture(['setVoiceNote','clearPendingVoiceNoteSave','flushVoiceNoteSave'],[
    "let roomState={voiceNote:''},roomStateCharKey='A',voiceNoteSaveOwner=null,voiceNoteSaveTimer=null,cleanInProgress=false,roomSaveQueue=Promise.resolve();",
    "let room={mode:'kongtalk'},timerCount=0,saves=0;const timers=new Map(),settings={roomVoiceNotes:{},guestVoiceNotes:{}};",
    "const getActiveRoom=()=>room,getRoomMode=r=>r.mode,getSettings=()=>settings,saveSettings=()=>{},getCharKey=()=>roomStateCharKey,saveRooms=async()=>saves++,setTimeout=fn=>{timers.set(++timerCount,fn);return timerCount;},clearTimeout=id=>timers.delete(id);",
  ].join('\n'),'{setVoiceNote,flushVoiceNoteSave,timers,settings,saves:()=>saves,state:()=>roomState,setRoom:r=>room=r}');
  f.setVoiceNote('a');f.setVoiceNote('ab');f.setVoiceNote('abc');
  assert.equal(f.timers.size,1);assert.equal(f.saves(),0);
  await f.flushVoiceNoteSave();await f.flushVoiceNoteSave();
  assert.equal(f.saves(),1);assert.equal(f.timers.size,0);assert.equal(f.state().voiceNote,'abc');
  f.setRoom({mode:'guestOoc',guestCharacterKey:'G'});f.setVoiceNote('guest');
  assert.equal(f.settings.guestVoiceNotes.G,'guest');assert.equal(f.settings.roomVoiceNotes.A,'abc');assert.equal(f.timers.size,0);
});

test('default panel position is bottom-right; explicit zero remains valid',()=>{
  const f=fixture(['clampPanelPosition','applyPanelPosition'], [
    "const panelEl={style:{},classList:{contains:()=>true},getBoundingClientRect:()=>({width:300,height:400})};",
    "const settings={panelLeft:null,panelTop:null},viewport={width:390,left:0,height:780,top:0};",
    "const getViewportBounds=()=>viewport,getSettings=()=>settings,getPanelViewportMargin=()=>0;",
  ].join('\n'),'{applyPanelPosition,panelEl,settings,viewport}');
  f.applyPanelPosition();assert.equal(f.panelEl.style.left,'90px');assert.equal(f.panelEl.style.top,'380px');
  f.viewport.top=20;f.viewport.height=490;
  f.applyPanelPosition();assert.equal(f.panelEl.style.top,'110px');
  f.viewport.top=0;
  f.settings.panelLeft=0;f.settings.panelTop=0;f.applyPanelPosition();assert.equal(f.panelEl.style.left,'0px');assert.equal(f.panelEl.style.top,'0px');
  assert.equal(f.panelEl.style.bottom,'auto');
});

test('failed persistence during disable still clears initialization and preserves unsaved cache',async()=>{
  const f=fixture(['onDisable'],[
    "let lifecycleEnabled=true,lifecycleEpoch=1,roomLoadSequence=0,initialized=true,generationInFlight=false,roomFilesReady=true,roomFileStoreCache={A:{rooms:[{id:'r'}]}},roomFileIndex={},roomFileRevisions={A:{revision:1,writeId:'one'}};",
    "const unsavedRoomOwners=new Set(['A']),roomSaveQueue=Promise.reject(Error('write failed'));roomSaveQueue.catch(()=>{});",
    "let cleaned=0;const backups=[],alerts=[];const cancelPendingInitialization=()=>{},flushVoiceNoteSave=async()=>{},cleanupRuntimeState=()=>cleaned++,withRoomStorageLock=fn=>fn(),backupLegacyRooms=async data=>{backups.push(data);return '/user/files/konggomul-legacy-test.json';},ctx=()=>({}),uiText=k=>k,alert=x=>alerts.push(x),console={warn:()=>{}};",
  ].join('\n'),'{onDisable,backups,alerts,state:()=>({initialized,roomFilesReady,roomFileStoreCache,lifecycleEnabled,cleaned})}');
  await f.onDisable();assert.equal(f.state().initialized,false);assert.equal(f.state().lifecycleEnabled,false);
  assert.equal(f.state().cleaned,1);assert.equal(f.state().roomFilesReady,true);
  assert.equal(f.backups[0].A.rooms[0].id,'r');
});

test('failed cancellation save does not strand busy state or remove another owner message',async()=>{
  const f=fixture(['removeGenerationLoadingMessages','cancelCurrentGeneration'],[
    "const oldTask={id:1,requestCharKey:'A',roomId:'same',loadingId:'m',controller:{abort(){} }};",
    "let roomStateCharKey='B',roomState={rooms:[{id:'same',messages:[{id:'m',content:'other owner'}]}]},activeGenerationTask=oldTask,generationInFlight=true,cleanInProgress=false,runtimeActive=false;",
    "let busy=true;const markMessageDeleted=()=>{},setComposerBusy=x=>busy=x,saveRooms=async()=>{throw Error('save failed');};",
  ].join('\n'),'{cancelCurrentGeneration,removeGenerationLoadingMessages,oldTask,state:()=>({roomState,generationInFlight,activeGenerationTask,busy})}');
  assert.equal(f.removeGenerationLoadingMessages(f.oldTask),false);
  await f.cancelCurrentGeneration();
  assert.equal(f.state().generationInFlight,false);assert.equal(f.state().busy,false);assert.equal(f.state().activeGenerationTask,null);
  assert.equal(f.state().roomState.rooms[0].messages.length,1);assert.equal(f.oldTask.cancelCleanupComplete,true);
});

test('main API pending promise prevents overlapping Konggomul requests and releases after completion',async()=>{
  const f=fixture(['requestFailure','wireText','generateWithSelectedProfile'],[
    "let calls=0,resolveRequest;const context={generateRaw:()=>{calls++;return new Promise(resolve=>resolveRequest=resolve);}};",
    "const ctx=()=>context,getSettings=()=>({selectedProfile:'',includePreset:false}),isGenerationStorageContextCurrent=()=>true,uiError=k=>Error(k),textOnlyTail=x=>x,stringifyPromptMessages=x=>String(x),appendTailToMessages=(x,t)=>x+t,getKongtalkPresetPrompts=()=>({messages:[],reason:'off'}),prepareKongtalkPresetMessages=()=>[],getActiveRoom=()=>({}),getSpeakerName=()=> 'A',getUserName=()=> 'U',addDebugLog=()=>{},rememberOutgoingPrompt=()=>{},extractAssistantText=x=>x;",
  ].join('\n'),'{generateWithSelectedProfile,calls:()=>calls,finish:x=>resolveRequest(x)}');
  const task={cancelled:false,controller:{signal:{aborted:false}}};
  const p=f.generateWithSelectedProfile('s','p',200,'tail',task);
  await until(()=>f.calls()===1);task.cancelled=true;
  await assert.rejects(f.generateWithSelectedProfile('s','p',200),/mainRequestPending/);
  assert.equal(f.calls(),1);f.finish('ignored by cancelled caller');await p;
  const p2=f.generateWithSelectedProfile('s','p',200);
  await until(()=>f.calls()===2);f.finish('reply');assert.equal(await p2,'reply');
});

test('generation save failure releases busy state even when loading cleanup also fails',async()=>{
  const f=fixture(['runAssistantGeneration','getUnansweredMessage'],[
    "let roomState={rooms:[{id:'r',messages:[{id:'old',content:'hello'}]}]},roomStateCharKey='A',activeRoomId='r',lifecycleEpoch=1,persistenceEpoch=1,lifecycleEnabled=true,cleanInProgress=false,generationInFlight=false,generationTaskCounter=0,activeGenerationTask=null;",
    "let busy=false,calls=0;const panelEl=null,getSettings=()=>({displayPosition:'floating'}),getRoomMode=()=> 'kongtalk',isSharedRoomStore=()=>false,getCharKey=()=> 'A',getActiveRoom=()=>roomState.rooms[0],getCurrentRpSignature=()=> 'rp',getCurrentGuestPersonaBinding=()=>({key:'persona'}),checkGuestPersonaBeforeGeneration=async()=>true,hasRealConversationMessage=()=>true,isGenerationStorageContextCurrent=()=>true,setComposerBusy=x=>busy=x,setPanelVisible=()=>{},removeStaleLoadingMessages=()=>{},saveRooms=async()=>{calls++;throw Error('save failed');};",
    "class AbortController{constructor(){this.signal={aborted:false};}}",
    "const removeGenerationLoadingMessages=task=>{roomState.rooms[0].messages=roomState.rooms[0].messages.filter(m=>m.id!==task.loadingId);return true;};",
  ].join('\n'),'{runAssistantGeneration,state:()=>({busy,calls,activeGenerationTask,generationInFlight,roomState})}');
  await assert.rejects(f.runAssistantGeneration({continuation:true}),/save failed/);
  assert.equal(f.state().busy,false);assert.equal(f.state().generationInFlight,false);assert.equal(f.state().activeGenerationTask,null);
  assert.equal(f.state().calls,2);assert.equal(f.state().roomState.rooms[0].messages.length,1);
});

test('cleanup does not recreate panel, and custom theme icon is escaped',()=>{
  const cleanup=extract('cleanupRuntimeState'),menu=extract('ensureExtensionMenuEntry');
  assert.ok(cleanup.includes('panelInteractionController?.abort()'));
  assert.ok(cleanup.includes('resizeObserver?.disconnect()'));
  assert.ok(!/\b(?:setPanelVisible|ensurePanel)\(/.test(cleanup.replace(/\/\/[^\n]*/g,'')));
  assert.ok(menu.includes('escapeHtml(getTheme().menuIcon)'));
});

test('room storage is deferred until first actual access and prepared only once per lifecycle', async () => {
  const f = fixture(['init','prepareRoomAccess','openPanelWhenReady'], [
    "let runtimeActive=false,lifecycleEnabled=true,cleanInProgress=false,lifecycleEpoch=1,initialized=false,initPromise=null,roomAccessPromise=null,preparedRoomAccessEpoch=-1;",
    "let roomStateCharKey=null,homeVisible=true,panelRenderPending=true,homeRenderPending=true,resumedRoomResetCount=0,generationInFlight=false,ordinaryStartPending=false,groupStartPending=false,owner='A';",
    "const panelEl={classList:{add(){},remove(){}}},ensurePanel=()=>{};",
    "const settings={enabled:true,openOnStart:false,collapsed:false,displayPosition:'floating'};const calls=[];const getSettings=()=>settings,getCharKey=()=>owner,isSharedRoomStore=k=>k==='guest';",
    "const renderSettings=()=>calls.push('settings'),ensureLauncher=()=>true,withRoomStorageLock=fn=>fn(),initializeRoomFileStorage=async()=>{calls.push('files');return true;},bindLegacyCharacterKeys=()=>calls.push('keys'),attemptAutomaticLegacyCleanup=async()=>calls.push('cleanup'),ensureRoomOwnerLoaded=async()=>true;",
    "const loadRooms=async({storageKey=owner}={})=>{roomStateCharKey=storageKey;calls.push('load:'+storageKey);return true;},setPanelVisible=(show,opts={})=>{calls.push(show?(opts.persistPreference===false&&panelEl._tuaAccessRequest?'shell':'show'):'hide');if(!show)delete panelEl._tuaAccessRequest;},setPanelCollapsed=v=>{settings.collapsed=v;},alert=()=>{},uiText=k=>k,uiErrorDetail=e=>String(e);",
  ].join('\n'),'{init,prepareRoomAccess,openPanelWhenReady,settings,calls,setOwner:v=>owner=v,nextEpoch:()=>{lifecycleEpoch++;initialized=false;},setShared:()=>{roomStateCharKey="guest";homeVisible=false;}}');
  await f.init();assert.deepEqual(f.calls,['settings']);
  await Promise.all([f.prepareRoomAccess(),f.prepareRoomAccess()]);
  assert.deepEqual(f.calls,['settings','files','keys','load:A','cleanup']);
  f.setOwner('B');await f.openPanelWhenReady();assert.deepEqual(f.calls.slice(-2),['load:B','show']);
  f.setShared();f.setOwner('C');await f.openPanelWhenReady();assert.equal(f.calls.at(-1),'show');
  assert.equal(f.calls.filter(v=>v.startsWith('load:')).length,2);
  f.nextEpoch();f.settings.openOnStart=true;await f.init();
  assert.equal(f.settings.collapsed,true);assert.equal(f.calls.filter(v=>v==='files').length,1);
  await f.openPanelWhenReady({expand:true});assert.equal(f.settings.collapsed,false);
  assert.equal(f.calls.filter(v=>v==='files').length,2);assert.equal(f.calls.at(-2),'cleanup');
});
test('closed or minimized room defers owner normalization, without skipping generation cancellation', async () => {
  const f=fixture(['bindRuntimeEvents'],[
    "let chatChangedHandler=null,characterEditedHandler=null,eventHandlersBound=false,runtimeActive=true,lifecycleEnabled=true,cleanInProgress=false,panelEl={},lifecycleEpoch=1;",
    "let generationInFlight=false,ordinaryStartPending=false,groupStartPending=false,activeGenerationTask={},roomStateCharKey='A',homeVisible=true,owner='B',visible=false,panelRenderPending=false,homeRenderPending=false;",
    "const handlers={},calls=[];const ctx=()=>({eventSource:{on:(name,fn)=>handlers[name]=fn},event_types:{CHAT_CHANGED:'chat',CHARACTER_EDITED:'edited'}});",
    "const canRenderPanel=()=>visible,getCharKey=()=>owner,isSharedRoomStore=()=>false,isGenerationStorageContextCurrent=()=>false,cancelCurrentGeneration=async()=>{generationInFlight=false;calls.push('cancel');},loadRooms=async({storageKey})=>{roomStateCharKey=storageKey;calls.push('load:'+storageKey);},renderAll=()=>calls.push('render'),ensureRoomOwnerLoaded=async()=>true;",
  ].join('\n'),'{bindRuntimeEvents,handlers,calls,setVisible:v=>visible=v,setGenerating:v=>generationInFlight=v,state:()=>({roomStateCharKey,panelRenderPending,homeRenderPending})}');
  f.bindRuntimeEvents();await f.handlers.chat();assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.state(),{roomStateCharKey:'A',panelRenderPending:true,homeRenderPending:true});
  f.setGenerating(true);await f.handlers.chat();assert.deepEqual(f.calls,['cancel']);
  f.setVisible(true);await f.handlers.chat();assert.deepEqual(f.calls,['cancel','load:B']);
});


test('indexed owner files load once on demand and never overwrite a cached snapshot',async()=>{
  const f=fixture(['loadRoomOwnerSnapshot','ensureRoomOwnerLoaded'],[
    "let lifecycleEnabled=true,cleanInProgress=false,lifecycleEpoch=1,roomFilesReady=true,roomFileIndex={keys:['A','B','guest']},roomFileStoreCache={},roomFileRevisions={};",
    "const reads=[],ctx=()=>({}),withRoomStorageLock=fn=>fn(),readRoomSnapshot=async key=>{reads.push(key);return {revision:1,writeId:key,data:{rooms:[{id:key}]}};};"
  ].join('\n'),'{ensureRoomOwnerLoaded,reads,cache:()=>roomFileStoreCache}');
  await f.ensureRoomOwnerLoaded('A');await f.ensureRoomOwnerLoaded('A');
  assert.deepEqual(f.reads,['A']);assert.deepEqual(Object.keys(f.cache()),['A']);
  await f.ensureRoomOwnerLoaded('missing');assert.deepEqual(f.reads,['A']);
  await f.ensureRoomOwnerLoaded('B');assert.deepEqual(f.reads,['A','B']);
  assert.deepEqual(Object.keys(f.cache()),['A','B']);
  assert.match(source,/initialOwners = completedMigration && !Object.keys\(legacy\).length/);
});

test('opening a room panel shows the shell before storage; close cannot reopen it',async()=>{
  const f=fixture(['openPanelWhenReady'], [
    "let lifecycleEpoch=1,runtimeActive=true,lifecycleEnabled=true,cleanInProgress=false,roomStateCharKey='A',homeVisible=true,generationInFlight=false,ordinaryStartPending=false,groupStartPending=false;",
    "const calls=[],classes=new Set(),panelEl={classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}};let finish;const ensurePanel=()=>{},setPanelCollapsed=()=>{},getCharKey=()=> 'A';",
    "const prepareRoomAccess=()=>new Promise(r=>{calls.push('read');finish=r;}),ensureRoomOwnerLoaded=async()=>true,setPanelVisible=show=>{calls.push(show?'show':'hide');if(!show){delete panelEl._tuaAccessRequest;classes.delete('tua-access-pending');}},alert=()=>{},uiText=x=>x,uiErrorDetail=x=>x;",
  ].join('\n'),'{openPanelWhenReady,calls,classes,close:()=>setPanelVisible(false),finish:()=>finish(true)}');
  const pending=f.openPanelWhenReady();
  assert.deepEqual(f.calls,['show','read']);assert.ok(f.classes.has('tua-access-pending'));
  f.close();f.finish();assert.equal(await pending,false);assert.deepEqual(f.calls,['show','read','hide']);
});

test('room loading avoids duplicate fingerprints without skipping cleanup or persistence', async () => {
  const setup=()=>fixture(['loadRooms'], [
    "let lifecycleEnabled=true,cleanInProgress=false,lifecycleEpoch=1,roomLoadSequence=0,roomStateCharKey=null,activeRoomId=null,transientDefaultRoomId=null,roomState;",
    "let owner='A',raw=null,serial=0;const calls={fingerprints:0,cleanup:0,prune:0,render:0,saves:[],guest:0};const copy=v=>JSON.parse(JSON.stringify(v));",
    "const getCharKey=()=>owner,isSharedRoomStore=k=>k==='guest',flushVoiceNoteSave=async()=>{},roomSaveQueue=Promise.resolve(),ensureRoomOwnerLoaded=async()=>true,ensureGuestVoiceNoteOwner=async()=>{calls.guest++;return true;};",
    "const getServerRoomStore=()=>({[owner]:raw}),getSettings=()=>({roomVoiceNotes:{A:'note'}});",
    "const normalizeStoredRoomState=d=>{const v=copy(d||{rooms:[]});for(const r of v.rooms){if(!r.id)r.id='generated-'+(++serial);}return v;};",
    "const roomStateFingerprint=d=>{calls.fingerprints++;return JSON.stringify(normalizeStoredRoomState(d));};",
    "const normalizeKongtalkIntro=r=>{calls.cleanup++;r.messages=r.messages.filter(m=>!m.intro);};",
    "const pruneOrphanGenerationPlaceholders=r=>{calls.prune++;r.messages=r.messages.filter(m=>!m.loading);};",
    "const resetToDefaultKongtalkRoom=()=>{roomState={rooms:[{id:'default',messages:[]}]};};const getMostRecentRoomId=s=>s.rooms.at(-1)?.id;",
    "const persistRoomSnapshot=async(k,d)=>calls.saves.push([k,copy(d)]);const renderAll=()=>calls.render++;",
  ].join('\n'),'{run:(data,key)=>{raw=data;owner=key;return loadRooms({skipRender:true})},state:()=>({calls,roomState,activeRoomId})}');
  for(const [name,raw,key,fingerprints,saves,roomId,messages,cleanup] of [
    ['clean',{rooms:[{id:'r',messages:[{content:'hello'}]}]},'A',3,0,'r',1,1],
    ['cleanup',{rooms:[{id:'r',messages:[{intro:true},{loading:true},{content:'hello'}]}]},'A',3,1,'r',1,1],
    ['normalize',{rooms:[{messages:[{content:'hello'}]}]},'A',2,1,'generated-1',1,1],
    ['both',{rooms:[{messages:[{loading:true},{content:'hello'}]}]},'A',2,1,'generated-1',1,1],
    ['empty',{rooms:[]},'A',0,0,'default',0,0],
    ['guest',{rooms:[{id:'g',messages:[{content:'hello'}]}]},'guest',3,0,'g',1,1],
    ['missing',null,'A',0,0,'default',0,0],
  ]){
    const f=setup();assert.equal(await f.run(raw,key),true,name);
    const {calls,roomState,activeRoomId}=f.state();
    assert.equal(calls.fingerprints,fingerprints,name);
    assert.equal(calls.saves.length,saves,name);
    assert.equal(calls.cleanup,cleanup,name);assert.equal(calls.prune,cleanup,name);
    assert.equal(calls.render,0,name);assert.equal(calls.guest,key==='guest'?1:0,name);
    assert.equal(activeRoomId,roomId,name);assert.equal(roomState.rooms[0].messages.length,messages,name);
    if(messages)assert.equal(roomState.rooms[0].messages[0].content,'hello',name);
    if(saves)assert.deepEqual(calls.saves[0],[key,roomState],name);
  }
});

test('ordinary assistant replies never resolve the theme for intro detection', () => {
  const f=fixture(['isKongtalkIntroContent','isAssistantIntroMessage','normalizeKongtalkIntro'], [
    "let calls=0,icon='custom';const getKongtalkIntroIcon=()=>{calls++;return icon;};const migrateModeKey=x=>x;",
  ].join('\n'),'{isAssistantIntroMessage,normalizeKongtalkIntro,calls:()=>calls}');
  for(let i=0;i<1000;i++){
    assert.equal(f.isAssistantIntroMessage({id:'ordinary-'+i,role:'assistant',content:i%2?'🐕':'custom'}),false);
  }
  assert.equal(f.calls(),0);
  for(const id of ['msg_intro_1','msg_default_intro_1','msg_theme_intro_1','']){
    for(const content of ['custom','🐕','🐶','📑','⌨️']){
      assert.equal(f.isAssistantIntroMessage({id,role:'assistant',content}),true);
    }
    assert.equal(f.isAssistantIntroMessage({id,role:'assistant',content:'normal'}),false);
  }
  assert.equal(f.isAssistantIntroMessage({id:'msg_intro_1',role:'user',content:'custom'}),false);
  assert.equal(f.isAssistantIntroMessage({id:'msg_intro_1',role:'assistant',content:'custom',loading:true}),false);
  const room={mode:'kongtalk',messages:[{id:'msg_intro_1',role:'assistant',content:'🐕',at:1},...Array.from({length:1000},(_,i)=>({id:'reply-'+i,role:'assistant',content:'custom',at:i+2})),{id:'msg_intro_2',role:'assistant',content:'🐶',at:1003}]};
  const before=f.calls();
  f.normalizeKongtalkIntro(room,{ensureIntro:false});
  assert.equal(f.calls()-before,3);
  assert.equal(room.messages.length,1001);
  assert.equal(room.messages[0].content,'custom');
  assert.equal(room.messages.at(-1).id,'reply-999');
});

test('preserve dialogue literals and normalize only known integer group speakers',async()=>{
 const {parseGroupCompletion:parse}=await import('../group-talk.js');
 const people=[{key:'a',name:'A'},{key:'b',name:'B'}];
 const raw=JSON.stringify([{speaker:'01',text:'Here <think>abc</think>!'},{speaker:[2],text:'bad'},{speaker:3,text:'bad'},{speaker:2,text:'ok'}]);
 const visible='<think>{"speaker":1,"text":"hidden"}</think>'+raw;
 const result=parse({choices:[{message:{content:[{type:'reasoning',text:'hidden'},{type:'text',text:visible}]}}]},people);
 assert.deepEqual(result.map(x=>x.text),['Here <think>abc</think>!','ok']);
 assert.equal(parse('<think>'+raw,people).length,0);
 assert.equal(parse('[01]: Hi\n[02]: Hello',people).length,2);
});
