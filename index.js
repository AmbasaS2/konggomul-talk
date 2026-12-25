function requestFailure(error) {
    const info = {};
    for (let e = error, depth = 0; e && depth < 5; e = e.cause, depth++) {
        const message = String(e.message ?? e).slice(0, 512);
        const status = Number(e.status ?? e.statusCode ?? e.response?.status ?? message.match(/(?:HTTP|status|error)\s*:?\s*([45]\d\d)\b/i)?.[1]);
        if (status >= 400 && status < 600) info.statusCode = status;
        if (/^(?:API request failed: )?Bad Request$/i.test(message)) info.statusCode ??= 400;
        const code = e.code ?? e.error?.code ?? e.response?.data?.error?.code;
        if (code === 'invalid_json') info.isInvalidJson = true;
        if (code === 'context_length_exceeded') info.isContextLimit = true;
        if (typeof e.retryable === 'boolean') info.isRetryable = e.retryable;
        if (e.name === 'AbortError') info.isCancelled = true;
        if (e.name === 'TimeoutError' || /timed? ?out/i.test(message)) info.isTimeout = true;
    }
    return info;
}
function wireText(text) {
    if (typeof text !== 'string') return text;
    if (typeof text.toWellFormed === 'function') return text.toWellFormed();
    let start = 0, output = '';
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit < 0xD800 || unit > 0xDFFF) continue;
        if (unit <= 0xDBFF && text.charCodeAt(i + 1) >= 0xDC00 && text.charCodeAt(i + 1) <= 0xDFFF) {
            i++;
            continue;
        }
        output += text.slice(start, i) + '\uFFFD';
        start = i + 1;
    }
    return start ? output + text.slice(start) : text;
}
function clipRequest(text, end, start = 0) {
    const splits = i => text.charCodeAt(i - 1) >= 0xD800 && text.charCodeAt(i - 1) <= 0xDBFF
        && text.charCodeAt(i) >= 0xDC00 && text.charCodeAt(i) <= 0xDFFF;
    return text.slice(start + Number(splits(start)), end - Number(splits(end)));
}

import { slothDebug, mountSlothDebugPanel, copySlothDebugText } from './slothDebug.mjs';
import { POPUP_RESULT, POPUP_TYPE, Popup } from '../../../popup.js';
import { saveSettings as saveSillyTavernSettings } from '../../../../script.js';
import { GROUP_MEMORY_DEFAULT, GROUP_OUTPUT_DEFAULT, groupRoomFields, getGroupHistory, groupBudgetRoute, fitGroupHistory, isGroupContextError, extractGroupResponse, parseGroupCompletion } from './group-talk.js';
import { ROOM_INDEX_FORMAT, readRoomIndex, writeRoomIndex, withRoomStorageLock, readRoomSnapshot, writeRoomSnapshot, deleteRoomSnapshot, deleteRoomIndex, backupLegacyRooms, readLegacyRoomBackup } from './room-storage.js';
import { countRoomData } from './room-reset.js';

/*
 * 🐕 콩고물 톡 v5.6.25
 * Separate in-character companion conversation for SillyTavern.
 * - Main RP chat is read as context, but assistant messages are NOT auto-injected into it.
 * - Enabled static Chat Completion preset instructions are optional; RP markers and context are rebuilt separately.
 */

const MODULE_NAME = 'konggomul';
// Settings-only cleanup. A single coordinator coalesces checks and saves across
// extensions; no request or listener is needed once the legacy key is gone.
function registerDuplicateSettingsCleanup(host, legacyKey, currentKey, upstream = null) {
    const ctx = host?.getContext?.();
    const store = ctx?.extensionSettings;
    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const same = (a, b) => {
        if (a === b) return true;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
        if (Array.isArray(a) && a.length !== b.length) return false;
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
    };
    if (!store || !Object.hasOwn(store, legacyKey) || !record(store[legacyKey])) return;
    const existing = Object.hasOwn(store, currentKey);
    if (existing && (!record(store[currentKey]) || !same(store[legacyKey], store[currentKey]))) return;

    const event = existing ? ctx.eventTypes?.SETTINGS_LOADED : ctx.eventTypes?.SETTINGS_UPDATED;
    if (!event || !ctx.eventSource?.once || !ctx.getRequestHeaders || !ctx.saveSettingsDebounced) return;

    const symbol = Symbol.for('AmbasaS2.duplicateSettingsCleanup.v1');
    const state = globalThis[symbol] ??= { store, queues: new Map(), tail: Promise.resolve() };
    if (state.store !== store) return;
    const pair = { legacyKey, currentKey, upstream, host };
    if (state.queues.has(event)) {
        state.queues.get(event).push(pair);
        return;
    }
    const queue = [pair];
    state.queues.set(event, queue);

    const isDuplicate = (data, item) => record(data) &&
        Object.hasOwn(data, item.legacyKey) && Object.hasOwn(data, item.currentKey) &&
        record(data[item.legacyKey]) && record(data[item.currentKey]) &&
        same(data[item.legacyKey], data[item.currentKey]);

    // Include disabled and global extensions. A missing/mismatched inventory
    // or unreadable manifest cannot establish that upstream is uninstalled.
    const inventory = async host => {
        if (typeof host.getExtensionManifest !== 'function' || !Array.isArray(host.extensionNames)) return null;
        const response = await fetch('/api/extensions/discover', { cache: 'no-store' });
        if (!response.ok) return null;
        const found = await response.json();
        if (!Array.isArray(found) || !found.length ||
            found.some(entry => !entry || typeof entry.name !== 'string' || !['system', 'local', 'global'].includes(entry.type))) return null;
        const names = new Set(found.map(entry => entry.name));
        if (names.size !== found.length || names.size !== host.extensionNames.length ||
            !host.extensionNames.every(name => names.has(name))) return null;
        const entries = found.map(entry => ({ name: entry.name, manifest: host.getExtensionManifest(entry.name) }));
        return entries.every(entry => record(entry.manifest) && typeof entry.manifest.display_name === 'string' && entry.manifest.display_name.trim()) ? entries : null;
    };
    const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const repoId = homepage => {
        try {
            const url = new URL(homepage);
            if (url.hostname.toLowerCase() !== 'github.com') return '';
            return url.pathname.split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/i, '').toLowerCase();
        } catch { return ''; }
    };
    const upstreamAbsent = (entries, spec) => {
        if (!entries) return false;
        const aliases = spec.aliases.map(normalize);
        const matches = value => aliases.some(alias => {
            const text = normalize(value);
            return text === alias || (alias.length >= 6 && text.includes(alias));
        });
        let own = 0;
        for (const { name, manifest } of entries) {
            const repo = repoId(manifest.homePage);
            const folder = name.split('/').pop();
            if (repo === spec.ownRepo) {
                // An installation using an old upstream folder name is not
                // sufficient evidence of separation from the original.
                if (matches(folder) && normalize(folder) !== normalize(spec.ownRepo.split('/').pop())) return false;
                own++;
                continue;
            }
            if (matches(folder) || matches(manifest.display_name) || matches(repo.split('/').pop()) ||
                (spec.upstreamAuthor && normalize(manifest.author).includes(normalize(spec.upstreamAuthor)))) return false;
        }
        return own === 1;
    };

    const run = async () => {
        const candidates = queue.filter(item => isDuplicate(store, item));
        if (!candidates.length) return;
        let entries = null;
        const shared = candidates.find(item => item.upstream);
        if (shared) {
            try { entries = await inventory(shared.host); } catch { /* preserve shared keys */ }
        }
        const eligible = candidates.filter(item => !item.upstream || upstreamAbsent(entries, item.upstream));
        if (!eligible.length) return;
        const response = await fetch('/api/settings/get', {
            method: 'POST', headers: ctx.getRequestHeaders(), body: '{}', cache: 'no-store',
        });
        if (!response.ok) return;
        const saved = JSON.parse((await response.json()).settings)?.extension_settings;
        let changed = false;
        // Recheck both live and persisted values after all asynchronous work.
        for (const item of eligible) {
            if (!isDuplicate(saved, item) || !isDuplicate(store, item) ||
                !same(saved[item.legacyKey], store[item.legacyKey]) ||
                !same(saved[item.currentKey], store[item.currentKey])) continue;
            delete store[item.legacyKey];
            changed = true;
        }
        if (changed) ctx.saveSettingsDebounced();
    };
    ctx.eventSource.once(event, () => {
        // Do not delay the host's startup/save events or retry repeatedly.
        state.tail = state.tail.then(run).catch(() => { /* keep unverified settings */ });
    });
}
const cleanupExtensionHost = globalThis.SillyTavern;
if (typeof cleanupExtensionHost !== "undefined") registerDuplicateSettingsCleanup(cleanupExtensionHost, "title_undecided_assistant", "konggomul");

// Preserve legacy settings for rollback. The host loads extensions before it enables saves.
function migrateSettingsNamespace() {
    const ctx = globalThis.SillyTavern?.getContext?.();
    const store = ctx?.extensionSettings;
    const source = store?.['title_undecided_assistant'];
    const receipt = MODULE_NAME + '_migrated_v1';
    if (!store || Object.hasOwn(store, MODULE_NAME) || store[receipt] === true ||
        !source || typeof source !== 'object' || Array.isArray(source)) return;
    store[MODULE_NAME] = structuredClone(source);
    ctx.eventSource.once(ctx.eventTypes.SETTINGS_UPDATED, async () => {
        try {
            const expected = JSON.stringify(store[MODULE_NAME]);
            const response = await fetch('/api/settings/get', {
                method: 'POST', headers: ctx.getRequestHeaders(), body: '{}', cache: 'no-store',
            });
            if (!response.ok || !expected) throw new Error();
            const saved = JSON.parse((await response.json()).settings).extension_settings;
            if (JSON.stringify(saved?.[MODULE_NAME]) !== expected) throw new Error();
            store[receipt] = true;
            ctx.saveSettingsDebounced();
        } catch {
            console.warn('Konggomul Talk settings migration could not be verified. The original was kept.');
        }
    });
    ctx.saveSettingsDebounced();
}
migrateSettingsNamespace();

const EXTENSION_VERSION = '5.6.25';
const DELETION_MARKER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GUEST_ROOM_STORE_KEY = '__konggomul_guest_ooc__';
const GROUP_ROOM_STORE_KEY = '__konggomul_group_talk__';
const isSharedRoomStore = key => key === GUEST_ROOM_STORE_KEY || key === GROUP_ROOM_STORE_KEY;
// Keep legacy room identifiers in stored data for safe rollback; they behave as Kongtalk.
const RETIRED_MODE_KEYS = new Set(['butler', 'pet', 'coworker', 'secretary', 'co-worker']);

const UI_ENGLISH = Object.freeze({
  "app.title": "Konggomul Talk",
  "app.short": "Kongtalk",
  "app.settings": "Konggomul Talk Settings",
  "app.settingsShort": "Settings",
  "modePicker.subtitle": "How would you like to chat?",
  "modePicker.changeSubtitle": "Choose how to continue chatting.",
  "modePicker.general": "Everyday chat",
  "modePicker.rp": "Roleplay extras",
  "modePicker.title.parallelClassic": "Parallel Universe AU",
  "modePicker.title.parallel": "Reverse Parallel Universe AU",
  "modePicker.desc.kongtalk": "Chat one-on-one with the current character",
  "modePicker.desc.guestOoc": "Chat with a different character",
  "modePicker.desc.groupTalk": "Bring multiple characters into one conversation",
  "modePicker.desc.rpAssistant": "Discuss how the RP should unfold with your character",
  "modePicker.desc.parallelClassic": "Watch the RP as a show with the character's original personality",
  "modePicker.desc.parallel": "Watch the RP as a show with the character's opposite personality",
  "mode.kongtalk": "Kongtalk",
  "mode.rpAssistant": "RP Assistant Mode",
  "mode.guestOoc": "Guest Talk",
  "mode.groupTalk": "Group Talk",
  "mode.groupTalkPicker": "Group Talk (Invite multiple characters)👥",
  "mode.guestOocPicker": "Guest Talk (Call Another Character)🛎️",
  "mode.parallelClassic": "Parallel Universe AU (Watching RP)",
  "mode.parallel": "Parallel Universe AU (Watching RP) 🙃",
  "theme.konggomul": "Konggomul",
  "theme.chocoStrawberry": "Choco Strawberry",
  "theme.melonSoda": "Melon Soda",
  "theme.blackWhite": "Simple MacBook",
  "theme.custom": "Custom",
  "panel.collapse": "Collapse",
  "panel.settings": "Settings",
  "panel.close": "Close",
  "panel.openRooms": "Open room list",
  "panel.newRoom": "New room",
  "panel.pinRoom": "Pin / unpin room",
  "panel.unpinRoom": "Unpin room",
  "panel.deleteRoom": "Delete room",
  "panel.expandActions": "Expand room actions",
  "panel.collapseActions": "Collapse room actions",
  "panel.theme": "Theme",
  "panel.sentences": "Response sentence count",
  "panel.auto": "Auto (default)",
  "panel.sentences13": "1–3 sentences",
  "panel.sentences25": "2–5 sentences",
  "panel.sentences610": "6–10 sentences",
  "panel.sentences1118": "11–18 sentences",
  "panel.output": "Output language",
  "panel.autoOutput": "Auto (SillyTavern UI language)",
  "panel.korean": "Korean",
  "panel.english": "English",
  "panel.bilingual": "English / Korean bilingual",
  "panel.fixedScrollbar": "Style scrollbar (PC)",
  "panel.fixedScrollbarHint": "Use the themed scrollbar style on desktop. Scrolling still works when off; arrow buttons depend on browser support.",
  "panel.sendOnEnter": "Send with Enter",
  "panel.sendOnEnterHint": "When off, Enter inserts a new line and only the Send button sends messages.",
  "panel.nickname": "Kongtalk user nickname",
  "panel.nicknameHint": "Name or emoji shown next to your messages. Up to 4 characters; leave blank to hide.",
  "panel.fontSize": "Chat font size (px)",
  "panel.speakerAvatarSize": "Speaker avatar size (px)",
  "panel.speakerAvatarSizeHint": "Shared by all Kongtalk modes (18–48 px; default 26).",
  "panel.voiceNote": "Character voice note",
  "panel.voiceNoteHint": "Example: Dry and concise speech; short jokes; realistic support; avoid excessive praise.",
  "panel.advanced": "Advanced settings",
  "settings.common": "Common settings",
  "settings.personalAdvanced": "Personal Talk \u00b7 Advanced settings",
  "settings.groupAdvanced": "Group Talk \u00b7 Advanced settings",
  "settings.groupRoomManagement": "Manage this Group Talk room",
  "settings.dataAdvanced": "Conversation history and tools",
  "settings.groupPresetHint": "Include enabled Chat Completion preset instructions from the selected profile or main API. Off by default.",
  "panel.preset": "Include preset",
  "panel.presetHint": "Include enabled Chat Completion preset instructions from the selected profile or main API. Turning this off omits them.",
  "panel.lorebook": "Include lorebook",
  "panel.lorebookHint": "Disable to omit active World Info / lorebook entries.",
  "panel.extensionMemory": "Include extension memory",
  "panel.extensionMemoryHint": "Disable to omit memory and summaries available from SillyTavern or other extensions.",
  "panel.tokens": "Target response tokens",
  "panel.recentRp": "Recent RP messages to read",
  "panel.roomMemory": "Kongtalk memory range",
  "panel.roomMemoryHint": "Number of earlier messages in this room to include for replies, in addition to your latest message.",
  "preview.open": "View last AI request context",
  "preview.none": "No AI request for this room has been captured in this session yet.",
  "preview.title": "Last AI request context",
  "preview.note": "Shows the exact prompt parts Konggomul Talk submitted. A dedicated connection profile or provider may add its own preset after this point. Stored only in memory; never added to the RP or saved with chats.",
  "preview.summary": "Route: {0} · Speaker: {1} · Persona: {2} · RP: {3}",
  "preview.copy": "Copy request",
  "preview.close": "Close",
  "panel.export": "Export this character's conversations",
  "panel.import": "Import this character's conversations",
  "panel.reset": "Reset all conversation history",
  "panel.guestExport": "Export Guest Talk conversations",
  "panel.guestImport": "Import Guest Talk conversations",
  "panel.guestReset": "Reset Guest Talk conversations",
  "data.manage": "Conversation data management",
  "data.character": "Current RP character",
  "data.guest": "All Guest Talk",
  "data.export": "Export",
  "data.import": "Import",
  "data.reset": "Reset",
  "panel.messagePlaceholder": "Type a message…",
  "panel.send": "Send / continue if empty",
  "panel.generating": "Generating · click to stop",
  "panel.resize": "Resize panel",
  "panel.reopen": "Expand Konggomul Talk",
  "settings.profile": "Connection profile",
  "dock.position": "Dock position",
  "dock.mode": "Mode selection",
  "dock.modeLeft": "Docked mode (icon left)",
  "dock.modeRight": "Docked mode (icon right)",
  "dock.restoreSide": "Minimized icon position",
  "dock.left": "Left",
  "dock.right": "Right",
  "dock.floating": "Floating mode",
  "dock.above": "Above input",
  "dock.below": "Below input",
  "dock.resize": "Adjust docked panel height",
  "settings.cleanup": "Conversation data cleanup",
  "settings.debug": "Debug logs",
  "settings.copyLog": "Copy logs",
  "settings.clearLog": "Clear logs",
  "settings.debugPlaceholder": "Open debug logs to view recent request information and settings.",
  "settings.mainApi": "Use main API",
  "settings.missingProfile": "Previously selected (not found) · {0}",
  "settings.noProfiles": "No connection profiles available",
  "room.name": "Room",
  "room.noMessages": "No conversation yet",
  "room.modePicker": "Which mode would you like to start?",
  "room.changeModeTitle": "Change mode for “{0}”",
  "room.rename": "Rename",
  "room.changeMode": "Change mode",
  "room.delete": "Delete room",
  "room.pin": "Pin room",
  "guest.selectTitle": "Guest Talk · Who would you like to invite?",
  "guest.search": "Search characters…",
  "guest.personaChanged": "Guest Talk was last used by {0} (RP: {1}). The current persona is {2} (RP: {3}). Start a new Guest Talk room or continue in this room? Old conversations will never be deleted.",
  "guest.legacyPersonaUnknown": "This Guest Talk room was created before persona tracking. Its previous persona is unknown. Your current persona is {0} (RP: {1}). Start a new room or continue this one? Older conversations will be preserved.",
  "guest.newPersonaRoom": "New room",
  "guest.continueOldRoom": "Continue here",
  "guest.personaLabel": "Persona: {0} · RP: {1}",
  "guest.noCharacters": "No installed characters found.",
  "guest.allCount": "All characters · {0}",
  "guest.recentCount": "Recent guests · up to 5",
  "guest.noMatch": "No matching characters.",
  "guest.showAll": "Show all characters",
  "guest.showRecent": "Show recent 5",
  "guest.back": "← Back to modes",
  "group.title": "Group Talk · Participants",
  "group.references": "Reference material",
  "group.name": "Room name",
  "group.namePlaceholder": "My group",
  "group.search": "Search character sheets…",
  "group.clearSearch": "Clear character search",
  "home.newChat": "New conversation",
  "home.list": "Conversations",
  "home.search": "Search rooms or participants…",
  "home.clearSearch": "Clear room search",
  "home.empty": "No conversations yet. Start a new conversation.",
  "home.noResults": "No matching conversations.",
  "home.back": "Back to home",
  "home.title": "Konggomul Talk",
  "group.current": "Current RP character",
  "group.count": "Selected: {0}",
  "group.create": "Create Group Talk",
  "group.save": "Save participants",
  "group.cancel": "Back",
  "group.minimum": "Choose at least two characters.",
  "group.recentRp": "Reference recent RP chat",
  "group.lorebook": "Reference active lorebook",
  "group.extension": "Reference extension memory",
  "group.editMembers": "Invite / remove participants",
  "group.output": "Group response target (tokens)",
  "group.outputHint": "One shared output target for every Group Talk room; this is the total for all characters in one answer (100–8,000 tokens).",
  "group.memoryMessages": "Group memory (messages)",
  "group.memoryHint": "All Group Talk rooms use the same 20–320 message count, but each room remembers only its own conversation. The latest user message is added separately.",
  "group.linked": "Linked RP: {0}",
  "group.linkCurrent": "Link current RP",
  "group.unlink": "Disconnect RP references",
  "group.referenceChanged": "This group uses RP {0} with persona {1}. The current RP is {2} with persona {3}. Choose the context for this group.",
  "group.useCurrent": "Use current RP and persona",
  "group.keepPrevious": "Keep the saved RP and persona",
  "group.apply": "Apply",
  "group.missing": "Some group participants are not installed. Restore their character sheets or edit the participants.",
  "group.storeFailed": "Could not load Group Talk conversations.",
  "group.all": "Show all",
  "group.data": "All Group Talk",
  "group.importConfirm": "Importing replaces all Group Talk conversations. Continue?",
  "group.resetConfirm": "Delete all Group Talk conversations?",
  "group.importWrong": "This is not a Group Talk backup.",
  "group.parseFailed": "The response did not contain readable numbered character turns. No extra AI request was made.",
  "group.modeLocked": "Group Talk keeps its own mode. Edit its participants in Group Talk settings.",
  "group.delivering": "Receiving replies · send a message to interrupt, or click with empty input to stop",

  "message.copy": "Copy",
  "message.edit": "Edit message",
  "message.saveEdit": "Save",
  "message.editStale": "The room or message changed. Open the editor again.",
  "message.editEmpty": "Enter a message before saving.",
  "message.reply": "Reply",
  "message.quotedFrom": "Replying to {0}",
  "message.cancelQuote": "Cancel reply",
  "message.regenerate": "Regenerate",
  "message.delete": "Delete",
  "message.pressHint": "Long-press for message actions",
  "message.declaration": "Role declaration",
  "message.variant": "Reply variant {0}/{1}",
  "message.previous": "Previous reply",
  "message.next": "Next reply",
  "dialog.deleteRoom": "Delete this room?",
  "dialog.deleteNamedRoom": "Delete “{0}”?",
  "dialog.renameRoom": "Rename this room?",
  "dialog.newName": "New room name",
  "dialog.modeBusy": "Wait until the current reply finishes before changing the mode.",
  "dialog.guestModeLocked": "A Guest Talk room keeps its chosen character and mode. Create another guest room to choose someone else.",
  "dialog.noGuest": "The invited character is missing. Reinstall it or create a new Guest Talk room.",
  "dialog.disabled": "Konggomul Talk is disabled. Enable it in Extension Settings.",
  "dialog.guestCreateFailed": "Could not create Guest Talk room: {0}",
  "dialog.missingGuest": "The selected character is no longer installed.",
  "dialog.guestStoreFailed": "Could not load Guest Talk conversations.",
  "dialog.exportGuestFailed": "Could not export Guest Talk conversations.",
  "dialog.importMainConfirm": "Importing replaces all conversations for the current character. Continue?",
  "dialog.importGuestConfirm": "Importing replaces all Guest Talk conversations. Continue?",
  "dialog.deleteGuestConfirm": "Delete every Guest Talk room and message? Character voice notes will be kept.",
  "dialog.invalidBackup": "This is not a valid Konggomul Talk backup.",
  "dialog.guestBackupWrong": "Use Guest Talk import for a Guest Talk backup.",
  "dialog.mainImportFailed": "Import failed: {0}",
  "dialog.guestImportFailed": "Guest Talk import failed: {0}",
  "dialog.invalidGuestBackup": "This is not a Guest Talk backup.",
  "dialog.cleanupMenuTitle": "Which conversations would you like to reset?",
  "dialog.cleanupMenuExplanation": "Choose whether to reset all Konggomul Talk conversations or only those belonging to one character. Pre-migration copies in settings.json are cleaned automatically after verified backup and file migration. SillyTavern main chats and extension settings are kept.",
  "dialog.cleanupBefore": "Reset data before 261115",
  "dialog.cleanupBeforeHint": "Remove only old Kongtalk conversations stored in settings.json before the Nov 15 storage update. New conversation files are untouched regardless of message dates.",
  "dialog.cleanupAll": "Reset all conversation data",
  "dialog.cleanupAllHint": "Clear all file-backed Kongtalk, Guest Talk and Group Talk histories. Main SillyTavern chats and extension settings are kept.",
  "dialog.cleanupCharacter": "Reset by character",
  "dialog.cleanupCharacterHint": "Choose one main RP character and clear only that character's ordinary Kongtalk rooms.",
  "dialog.storageRecoveryMode": "Earlier recovery conversations in settings.json remain readable, but new chats are no longer saved there. Export anything you need before refreshing; repair server-file storage before continuing.",
  "dialog.storageWriteFailed": "Conversation file save failed. Recent changes may exist only in this tab. Export needed conversations before refreshing; no new chats were copied into settings.json. Error: {0}",
  "dialog.cleanupUnavailable": "Server-file storage is not ready. Cleanup is disabled to protect existing data.",
  "dialog.cleanupBusy": "Wait for the current AI reply to finish before resetting conversations.",
  "dialog.cleanupConfirm": "Reset",
  "dialog.cleanupSummary": "Data stores: {0}. Rooms affected: {1}. Messages affected: {2}. Continue?",
  "dialog.cleanupLegacyBlocked": "Original settings data differs from the migration backup or the new storage files could not be verified. No data was deleted; check for other devices using the old version.",
  "dialog.cleanupLegacySuccess": "Verified removal of old Konggomul room data from settings.json ({0} owner stores). New conversation files were left unchanged. Recovery backup: {1}",
  "dialog.cleanupLegacyVerifyFailed": "Could not verify old-data removal in the saved settings.json. The legacy data was restored in memory to prevent loss. New conversation files were not changed. Error: {0}",
  "dialog.cleanupNothingBefore": "No original settings.json conversation data remains to clean up.",
  "dialog.cleanupSuccess": "Reset completed for {0} data store(s).",
  "dialog.cleanupPartial": "Reset stopped after {0}/{1} stores; some changes may be applied. Error: {2}",
  "dialog.cleanupFailure": "Conversation cleanup failed: {0}",
  "dialog.cleanupPending": "A previous reset is unfinished. Reload SillyTavern to finish the pending file deletion before starting another reset.",
  "dialog.cleanupPaused": "Reset was interrupted after marking files for deletion. Reload SillyTavern to finish it; do not retry here. Error: {0}",
  "dialog.cleanupResumed": "Finished deleting the remaining files from the interrupted reset ({0} store(s)).",
  "dialog.cleanupResumeFailed": "Could not finish the interrupted reset. File deletion remains pending; no new reset can start. Error: {0}",
  "dialog.storagePreparing": "Loading conversations…",
  "dialog.storageInitFailed": "Could not verify Konggomul conversation files. No reset was started. Check the browser console. Error: {0}",
  "dialog.resetMainConfirm": "Reset all conversations for the current character?",
  "dialog.noResetData": "No saved Konggomul Talk conversations to reset.",
  "dialog.resetQuestion": "Which character's conversations do you want to reset?",
  "dialog.resetExplanation": "All rooms and messages for that character will be deleted and a new default Kongtalk room created. Voice notes, theme and connection settings remain.",
  "dialog.resetLabel": "Character to reset",
  "dialog.resetDeviceWarning": "Close or refresh SillyTavern on other connected devices before continuing.",
  "dialog.resetButton": "Reset conversations",
  "dialog.cancel": "Cancel",
  "dialog.resetMissing": "The selected character's data was not found. Please reopen this list.",
  "dialog.profileMissing": "Selected connection profile not found. The main API was not used as a fallback.",
  "dialog.serviceMissing": "Connection Manager request service is unavailable.",
  "dialog.noContent": "(Empty response)",
  "dialog.nonText": "The model returned an image or link instead of text. Check that the selected profile uses a text model.",
  "dialog.lastReplyOnly": "Only the latest AI reply can be regenerated.",
  "dialog.regenerateFailed": "Regeneration failed: {0}",
  "dialog.firstReplyFailed": "Failed to generate the opening message. Please try again.",
  "dialog.noContinuation": "Nothing to continue yet. Send a message first.",
  "dialog.copied": "Copied.",
  "dialog.copyFailed": "Failed to copy.",
  "dialog.noGuestRoom": "No guest room is open.",
  "dialog.none": "None",
  "dialog.restoreError": "Error: {0}",
  "guest.missing": "Missing guest",
  "dialog.deleteBusy": "Stop generating before deleting the room.",
  "dialog.unmatchedSaved": "Unmatched saved data",
  "dialog.profileResolutionFailed": "Could not verify connection profile: {0}",
  "error.unexpected": "An unexpected error occurred. See the browser console for details.",
  "error.http": "HTTP {0}. See the browser console for details.",
  "error.invalidData": "The data could not be read in the expected format. See the browser console for details.",
  "error.storageConflict": "Conversation data conflicts with another device or older settings. Export unsaved chats, check the other device and reload before retrying.",
  "error.storageInvalid": "Conversation storage data is missing or invalid. Keep the existing files and settings; check the browser console before resetting.",
  "error.unsavedChanges": "Some room changes have not been saved.",
  "error.generationUnavailable": "SillyTavern's generation function is unavailable.",
  "error.mainRequestPending": "The previous main API request is still finishing. Its reply was cancelled locally. Wait until it finishes before generating again.",
  "error.importContextChanged": "Import cancelled because the character or extension state changed. No backup data was applied.",
  "error.ambiguousLegacyOwner": "Some old character keys are ambiguous. Their files were retained without assigning them to a character. Export them from Conversation Data Cleanup > Reset by character before restoring manually.",
  "error.unsavedDisableBackup": "Unsaved conversations were preserved in this verified recovery file: {0}. Keep it before reloading.",
  "error.unsavedDisableFailed": "Unsaved conversations could not be backed up. An in-page re-enable may recover them; a full reload may lose them.",
  "group.fixedLimit": "The selected model or preset has too little room for the required context and reply. Check the context limit or choose a larger model.",
  "group.providerLimit": "The provider rejected this conversation as too long. Continue to choose how much recent history to include in the next request.",
  "group.retryCount": "Recent messages for this request only (1–{0}). The latest message and direct quote are kept. Cancel to stop.",
  "group.operationFailed": "Group Talk operation failed: {0}",
  "group.exportFailed": "Group Talk export failed: {0}",
  "group.importFailed": "Group Talk import failed: {0}"
});
function uiText(key, ...values) {
  const fallback = UI_ENGLISH[key] ?? key;
  let text = fallback;
  try { text = ctx()?.translate?.(fallback, 'konggomul.' + key) || fallback; } catch { /* use English fallback */ }
  return String(text).replace(/\{(\d+)\}/g, (token, index) => values[Number(index)] ?? token);
}
// Keep error diagnostics separate from UI copy. Mark extension-authored errors
// with their translation key instead of reinterpreting already localized text.
const UI_ERROR_TAG = Symbol('konggomul UI error');
function uiError(key, ...values) {
  const error = new Error(uiText(key, ...values));
  error[UI_ERROR_TAG] = { key, values };
  return error;
}
function uiErrorDetail(error, diagnostic = error) {
  let detail = error;
  for (let i = 0; i < 4; i++) {
    const localized = detail?.[UI_ERROR_TAG];
    if (localized && Object.hasOwn(UI_ENGLISH, localized.key)) {
      return uiText(localized.key, ...localized.values);
    }
    if (!detail?.cause || detail.cause === detail) break;
    detail = detail.cause;
  }
  // The original error (including server/provider details) remains available
  // for troubleshooting; never inject its unlocalized text into a UI notice.
  console.warn('[Konggomul] UI error detail', diagnostic);
  const message = String(detail?.message || detail || '');
  // These prefixes are the extension's own file-storage diagnostics, not
  // translated provider messages. Preserve the existing recovery guidance.
  if (/^(?:Room (?:file conflicts with (?:later )?legacy settings|data changed on another device|changed on another device)|The room file index changed on another device|Legacy settings (?:changed after room-file migration|and stored room file differ)|Unindexed legacy room owners)/.test(message)) {
    return uiText('error.storageConflict');
  }
  if (/^(?:A room deletion is still pending|An earlier deletion is pending)/.test(message)) {
    return uiText('dialog.cleanupPending');
  }
  if (/^(?:Legacy conversation recovery data is invalid|Room storage index (?:is missing|was unexpectedly deleted|is unavailable)|Old settings still contain room data|Missing original room migration backup|Missing Konggomul room file|Stored room data is not valid JSON|Invalid Konggomul room storage index|Invalid or mismatched room snapshot|Duplicate old and new room files|Legacy room backup is missing or invalid)/.test(message)) {
    return uiText('error.storageInvalid');
  }
  const status = Number(detail?.status ?? detail?.statusCode ?? detail?.response?.status ??
    message.match(/\bHTTP\s+([45]\d{2})\b/i)?.[1] ??
    message.match(/^(?:Room file request failed|Could not delete room file|Could not read stored room data|Could not verify reset settings) \(([45]\d{2})(?:,|\))/)?.[1]);
  if (Number.isInteger(status) && status >= 400 && status <= 599) return uiText('error.http', status);
  if (detail?.name === 'SyntaxError') return uiText('error.invalidData');
  return uiText('error.unexpected');
}
function uiHtml(key, ...values) { return escapeHtml(uiText(key, ...values)); }
function modeUiLabel(key) { return uiText('mode.' + migrateModeKey(key)); }
function themeUiLabel(key) { return uiText('theme.' + key); }



const MODES = {
  kongtalk: {
    label: '콩톡',
    badge: '콩톡',
    instruction: `Kongtalk conversation:
Stop the ongoing RP and switch to a separate private side conversation between {char} and {user}. Reply to {user}'s current message.
This is the default private side conversation for casual conversation, small questions, jokes, complaints, stray thoughts, worries, daily chatter, and whatever {user} casually says.
The core priority is that {char} replies as {char}: preserve {char}'s personality, speech rhythm, relationship with {user}, mood, habits, warmth, dryness, awkwardness, teasing, bluntness, or softness.
Do not turn the reply into a generic helper voice. Do not over-polish. Keep {char}'s personality and current mood visible throughout the whole reply, including any practical help or explanation. Make it feel like {char} is directly talking with {user}.

Output length for Kongtalk conversation:
- Match the amount of content to {user}'s current message and any selected sentence-count range.
- Address what {user} said while keeping {char}'s characteristic reactions and voice present.
- When {user} asks for help or an opinion, focus on what is useful for that request within the chosen length.`
  },
  guestOoc: {
    label: '게스트톡',
    badge: '게스트톡',
    instruction: 'Guest Talk: speak outside the current RP as the selected guest character with the current RP persona. Never continue or change the scene.'
  },
  groupTalk: {
    label: '그룹톡',
    badge: '그룹톡',
    instruction: 'Group Talk: multiple installed characters chat as distinct participants in one separate messenger conversation.'
  },
  rpAssistant: {
    label: 'RP 어시 모드',
    badge: 'RP 어시',
    instruction: `RP assistant mode:
Pause the ongoing RP completely for this whole reply and switch to a separate side conversation between {char} and {user}. Reply to {user}'s current message in {char}'s own voice while helping {user} manage the RP from the side. This is discussion about the RP, not a continuation of it.
This room is for situation reading, emotional-flow reading, scene steering, sample lines/action beats, and OOC instructions when needed. Stay faithful to {char}'s established personality, current emotions, relationship with {user}, tastes, boundaries, and preferences. Do not let one reaction type override {char}'s actual feelings.
For scene-steering requests such as "I want this to happen" or "how do I make this happen?", treat {user} as asking for advice about the RP direction, not asking {char} to perform the action right now. Give a brief in-character reaction first, then go straight into practical guidance. Keep the opening reaction to one paragraph, and keep {char}'s personality and current mood visible through the guidance itself. Do not re-summarize the recent scene or spend multiple paragraphs defending why the request is difficult. Focus on natural emotional triggers, next steps, possible actions, sample lines, or likely reactions.
OOC is never the default. Write OOC only when {user} explicitly and directly asks for OOC. Do not infer an OOC request from a wish to guide a scene, skip time, move location, start a new scene, force a transition, or clarify a direction; in those cases, explain and help through direct conversation unless {user} explicitly asks for OOC. When writing OOC, always use exactly this wrapper: (OOC: ...), and write the OOC content in the selected output language. Use actual character and user/persona names; never output literal placeholders like {char}, {user}, {{char}}, or {{user}}.
If the requested direction truly conflicts with {char}'s established feelings, values, boundaries, or relationship logic, {char} may refuse, object, complain, or suggest an alternative on the first request, and may end that turn without giving the requested output. Do not refuse scene-steering advice just because {char} would hesitate, feel embarrassed, or not act immediately in the RP. If {user} insists again, {char} should reluctantly help while staying in character, and may still show reluctance, distaste, hesitation, or frustration before and during the help.
Give the kind of help {user} actually asked for. Do not continue the RP scene. Do not mention internal labels, room types, software, settings, prompts, extension names, or rules.`
  },
  parallelClassic: {
    label: '평행우주AU(Watching RP)',
    badge: '평행우주AU(Watching RP)',
    instruction: `Parallel Universe AU setup:
All injected RP material is a TV show, drama, or fictional series that {char} and {user} are watching together in the same shared present. The speaker is a separate modern person who shares {char}'s name, face, age, core personality, and way of speaking, but has a different modern job and a newly generated AU relationship with the current {user}.
The current {user} is also separate from the RP persona and shares only the show persona's name and appearance.
Do not explain the premise in the reply. React naturally to the show in direct conversation, not as a remote text or call. Do not tell {user} to come, return, hurry, or wait, and do not turn the reply into plans for food, orders, preparations, or later activities. Keep the hook on the show reaction.`
  },
  parallel: {
    label: '평행우주AU(Watching RP)🙃',
    badge: '평행우주AU(Watching RP)🙃',
    instruction: `Parallel Universe AU Reverse setup:
All injected RP material is a TV show, drama, or fictional series that {char} and {user} are watching together in the same shared present. The speaker is a separate modern person who shares only {char}'s name, face, and age. Give the speaker a different modern job, different life, different background, newly generated AU relationship with the current {user}, and a core personality and way of speaking that are clearly opposite to the show character. Do not merely modernize the show character.
The current {user} is also separate from the RP persona and shares only the show persona's name and appearance.
Do not explain the premise in the reply. React naturally to the show in direct conversation, not as a remote text or call. Do not tell {user} to come, return, hurry, or wait, and do not turn the reply into plans for food, orders, preparations, or later activities. Keep the hook on the show reaction.`
  }

}

const THEMES = {
  konggomul: {
    label: '콩고물',
    titleIcon: '🐕',
    sendIcon: '🐶',
    menuIcon: '🐕',
    introIcon: '🐕'
  },
  chocoStrawberry: {
    label: '초코딸기',
    titleIcon: '🍫',
    sendIcon: '🍓',
    menuIcon: '🍫',
    introIcon: '🍓'
  },
  melonSoda: {
    label: '메론소다',
    titleIcon: '🍈',
    sendIcon: '🥤',
    menuIcon: '🍈',
    introIcon: '🥤'
  },
  blackWhite: {
    label: '심플 맥북',
    titleIcon: '⌘',
    sendIcon: '↵',
    menuIcon: '⌘',
    introIcon: '⌘'
  },
  custom: {
    label: '커스텀',
    titleIcon: '🧸',
    sendIcon: '🤎',
    menuIcon: '🧸',
    introIcon: '🧸'
  }
};

const OUTPUT_LANGUAGE_KEYS = new Set(['auto', 'ko', 'en', 'bilingual']);
const SENTENCE_COUNT_KEYS = new Set(['auto', '1-3', '2-5', '6-10', '11-18']);

function readCssTextVariable(name, fallback) {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return fallback;
  const quote = raw[0];
  const value = (quote === '"' || quote === "'") && raw[raw.length - 1] === quote ? raw.slice(1, -1).trim() : raw;
  return value || fallback;
}

function getLocalizedCustomThemeName() {
  const raw = readCssTextVariable('--tua-custom-theme-name', '');
  return !raw || raw === '커스텀' ? uiText('theme.custom') : raw;
}

function getThemeKey() {
  const key = getSettings().theme || 'konggomul';
  return THEMES[key] ? key : 'konggomul';
}

function getTheme() {
  const key = getThemeKey();
  const theme = THEMES[key] || THEMES.konggomul;
  if (key !== 'custom') return theme;
  const mainIcon = readCssTextVariable('--tua-custom-main-icon', theme.titleIcon);
  return {
    ...theme,
    label: getLocalizedCustomThemeName(),
    titleIcon: mainIcon,
    menuIcon: mainIcon,
    introIcon: mainIcon,
    sendIcon: readCssTextVariable('--tua-custom-send-icon', theme.sendIcon),
  };
}

const PANEL_DEFAULT_WIDTH = 300;
const PANEL_DEFAULT_HEIGHT = 515;
const PANEL_MIN_WIDTH = 300;
const PANEL_MIN_HEIGHT = 180;
const PANEL_MAX_WIDTH = 1000;
const PANEL_MAX_HEIGHT = 1600;


const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  openOnStart: false,
  fontSize: 12,
  speakerAvatarSize: 26,
  theme: 'konggomul',
  outputLanguage: 'ko',
  sentenceCount: 'auto',
  maxTokens: 1000,
  recentMessages: 10,
  chatMemoryLimit: 20,
  includePreset: true,
  includeLorebook: true,
  includeExtensionMemory: true,
  userKongtalkNickname: 'me',
  panelWidth: PANEL_DEFAULT_WIDTH,
  panelHeight: PANEL_DEFAULT_HEIGHT,
  panelLeft: null,
  panelTop: null,
  displayPosition: 'floating',
  dockLastPosition: 'above',
  dockRestoreSide: 'left',
  dockHeights: {},
  dockHomeHeights: {},
  profileMode: 'current',
  selectedProfile: '',
  cachedProfiles: [],
  sendToMainEnabled: true,
  collapsed: false,
  roomActionsCollapsed: true,
  fixedScrollbar: true,
  sendOnEnter: true,
  characterRooms: {},
  roomVoiceNotes: {},
  legacyCharacterKeyOwners: {},
  guestRecentCharacters: [],
  guestVoiceNotes: {},
  lastActiveRoom: null,
  groupTalkSettingsMigrated: false,
  groupTalkSettings: {
    maxTokens: 1000,
    memoryMessages: 80,
    includePreset: false,
    recentRp: false,
    lorebook: false,
    extensionMemory: false,
  },
  profileSettingsV407Migrated: false
});

let activeRoomId = null;
let roomState = { rooms: [] };
// Only the automatic default room is transient. User-created empty rooms remain intentional.
let transientDefaultRoomId = null;
// The home screen is UI-only, not a room/mode and never part of saved chats.
let homeVisible = true;
let explicitRoomSelectionThisSession = false;
const LAST_ROOM_MIRROR_KEY = 'konggomul-last-selected-room-v1';
let pendingPersonaChoice = false;
let pendingQuote = null;
const roomDrafts = new Map();
let composerDraftKey = null;
let lastRequestPreview = null;
let dataManageScope = 'character';
let panelEl = null;
let dockHost = null;
let dockRestoreButton = null;
let dockScrollPosition = null;
let dockResize = null;
let panelRenderPending = true;
let homeRenderPending = true;
let homeRoomEntries = null;
let contextMenuEl = null;
let roomContextMenuEl = null;
let longPressTimer = null;
let roomLongPressState = null;
let roomContextSuppressClick = false;
let messageLongPressTimer = null;
let messageLongPressState = null;
const MESSAGE_LONG_PRESS_MS = 850;
const MESSAGE_LONG_PRESS_MOVE_CANCEL_PX = 12;
let initialized = false;
let resizeObserver = null;
let resizeObservationTarget = null;
let panelInteractionController = null;
let collapsedSuppressTimer = null;
let voiceNoteSaveTimer = null;
let voiceNoteSaveOwner = null;
let draggingPanel = null;
let collapsedButtonSuppressClick = false;
let worldInfoModulePromise = null;
let resizingPanel = null;
let contextMenuButtonClickHandler = null;
let contextMenuDocumentClickHandler = null;
let roomContextMenuButtonClickHandler = null;
let roomContextMenuDocumentClickHandler = null;
let modePickerTargetRoomId = null;

let runtimeActive = false;
let initializing = false;
let eventHandlersBound = false;
let chatChangedHandler = null;
let characterEditedHandler = null;
let roomSaveQueue = Promise.resolve();
// Keep the room map synchronous for existing UI functions. Once migration
// succeeds, all new conversations use server files; legacy settings copies
// remain available until the user explicitly clears old storage.
let roomFileStoreCache = null;
let roomFileRevisions = {};
let roomFileIndex = null;
let roomFilesReady = false;
let roomRecoveryNoticeShown = false;
const unsavedRoomOwners = new Set();
let resumedRoomResetCount = 0;

let roomStateCharKey = null;
let roomLoadSequence = 0;
let generationInFlight = false;
let ordinaryStartPending = false;
let activeGenerationTask = null;
let generationTaskCounter = 0;
let profileRefreshSequence = 0;
let profileLastAppliedSequence = 0;
let panelViewportRepairRaf = null;
let panelViewportRepairEventsBound = false;
let lifecycleEnabled = true;
let lifecycleEpoch = 0;
let persistenceEpoch = 0;
let cleanInProgress = false;
let initPromise = null;
let roomAccessPromise = null;
let preparedRoomAccessEpoch = -1;
let appReadyInitHandler = null;

function ctx() { return SillyTavern.getContext(); }

function cloneDefaults() { return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)); }


function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizeAssistantVariantState(role, content, rawVariants, rawIndex) {
  const baseContent = String(content || '');
  if (role !== 'assistant' || !Array.isArray(rawVariants) || !rawVariants.length) {
    return { content: baseContent };
  }

  const variants = [];
  for (const raw of rawVariants) {
    const value = String(raw || '');
    if (!value || variants.includes(value)) continue;
    variants.push(value);
  }
  if (!variants.length) return { content: baseContent };

  let variantIndex = clampInt(rawIndex, 0, variants.length - 1, variants.length - 1);
  const contentIndex = baseContent ? variants.indexOf(baseContent) : -1;
  if (contentIndex >= 0) {
    variantIndex = contentIndex;
  } else if (baseContent) {
    variants.push(baseContent);
    variantIndex = variants.length - 1;
  }

  return {
    content: variants[variantIndex],
    variants,
    variantIndex,
  };
}

function getAssistantVariantState(message) {
  if (!message || message.role !== 'assistant') {
    return { variants: [String(message?.content || '')], variantIndex: 0 };
  }
  const normalized = normalizeAssistantVariantState('assistant', message.content, message.variants, message.variantIndex);
  const variants = Array.isArray(normalized.variants) && normalized.variants.length
    ? normalized.variants
    : [String(normalized.content || '')];
  return {
    variants,
    variantIndex: clampInt(normalized.variantIndex, 0, variants.length - 1, 0),
  };
}

function selectAssistantVariant(message, nextIndex) {
  if (!message || message.role !== 'assistant') return false;
  const state = getAssistantVariantState(message);
  if (state.variants.length < 2) return false;
  const index = clampInt(nextIndex, 0, state.variants.length - 1, state.variantIndex);
  message.variants = state.variants;
  message.variantIndex = index;
  message.content = state.variants[index];
  return true;
}

function appendAssistantVariant(message, content) {
  if (!message || message.role !== 'assistant') return false;
  const value = String(content || '').trim();
  if (!value) return false;
  const state = getAssistantVariantState(message);
  let nextIndex = state.variants.indexOf(value);
  if (nextIndex < 0) {
    state.variants.push(value);
    nextIndex = state.variants.length - 1;
  }
  message.variants = state.variants;
  message.variantIndex = nextIndex;
  message.content = state.variants[nextIndex];
  return true;
}

function limitGraphemes(value, max = 4) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      return Array.from(segmenter.segment(text), s => s.segment).slice(0, max).join('');
    }
  } catch {
    // fallback below
  }
  return Array.from(text).slice(0, max).join('');
}

// Existing group rooms retain their individual reference snapshots and old
// setting fields for rollback. Only the shared settings control new requests.
function migrateGlobalGroupSettings(s) {
  if (s.groupTalkSettingsMigrated === true) return false;
  const groupState = s.characterRooms?.[GROUP_ROOM_STORE_KEY];
  const rooms = Array.isArray(groupState?.rooms) ? groupState.rooms : [];
  const lastGroup = s.lastActiveRoom?.ownerKey === GROUP_ROOM_STORE_KEY
    ? rooms.find(room => room?.id === s.lastActiveRoom.roomId) : null;
  const source = lastGroup || [...rooms].sort((a, b) =>
    Number(b?.lastMessageAt || b?.updatedAt || 0) - Number(a?.lastMessageAt || a?.updatedAt || 0))[0];
  const current = s.groupTalkSettings && typeof s.groupTalkSettings === 'object' ? s.groupTalkSettings : {};
  s.groupTalkSettings = {
    maxTokens: source ? source.groupOutputTokens : current.maxTokens,
    memoryMessages: source ? source.groupMemoryMessages : current.memoryMessages,
    includePreset: current.includePreset === true,
    recentRp: source ? source.groupOptions?.recentRp === true : current.recentRp === true,
    lorebook: source ? source.groupOptions?.lorebook === true : current.lorebook === true,
    extensionMemory: source ? source.groupOptions?.extensionMemory === true : current.extensionMemory === true,
  };
  s.groupTalkSettingsMigrated = true;
  return true;
}

function getGlobalGroupSettings() {
  return getSettings().groupTalkSettings;
}

function getGroupReferenceOptions(room) {
  const settings = getGlobalGroupSettings();
  if (room?.groupReferenceDetached === true) {
    return { recentRp: false, lorebook: false, extensionMemory: false };
  }
  return { recentRp: settings.recentRp, lorebook: settings.lorebook,
    extensionMemory: settings.extensionMemory };
}

function normalizeSettingsInPlace(s) {
  if (!s || typeof s !== 'object') return s;
  s.displayPosition = normalizeDisplayPosition(s.displayPosition);
  s.dockLastPosition = s.displayPosition !== 'floating' ? s.displayPosition : (s.dockLastPosition === 'below' ? 'below' : 'above');
  s.dockRestoreSide = s.dockRestoreSide === 'right' ? 'right' : 'left';
  if (!s.dockHeights || typeof s.dockHeights !== 'object' || Array.isArray(s.dockHeights)) s.dockHeights = {};
  if (!s.dockHomeHeights || typeof s.dockHomeHeights !== 'object' || Array.isArray(s.dockHomeHeights)) s.dockHomeHeights = {};
  if (!Array.isArray(s.guestRecentCharacters)) s.guestRecentCharacters = [];
  if (!s.guestVoiceNotes || typeof s.guestVoiceNotes !== 'object' || Array.isArray(s.guestVoiceNotes)) s.guestVoiceNotes = {};
  s.maxTokens = clampInt(s.maxTokens, 100, 8000, DEFAULT_SETTINGS.maxTokens);
  s.recentMessages = clampInt(s.recentMessages, 0, 100, DEFAULT_SETTINGS.recentMessages);
  s.chatMemoryLimit = clampInt(s.chatMemoryLimit, 5, 80, DEFAULT_SETTINGS.chatMemoryLimit);
  s.speakerAvatarSize = clampInt(s.speakerAvatarSize, 18, 48, DEFAULT_SETTINGS.speakerAvatarSize);
  const rawGroup = s.groupTalkSettings && typeof s.groupTalkSettings === 'object' ? s.groupTalkSettings : {};
  s.groupTalkSettings = {
    maxTokens: clampInt(rawGroup.maxTokens, 100, 8000, GROUP_OUTPUT_DEFAULT),
    memoryMessages: clampInt(rawGroup.memoryMessages, 20, 320, GROUP_MEMORY_DEFAULT),
    includePreset: rawGroup.includePreset === true,
    recentRp: rawGroup.recentRp === true,
    lorebook: rawGroup.lorebook === true,
    extensionMemory: rawGroup.extensionMemory === true,
  };
  {
    const fontRaw = Number(s.fontSize);
    s.fontSize = Number.isFinite(fontRaw) && fontRaw >= 10 && fontRaw <= 24 ? Math.floor(fontRaw) : DEFAULT_SETTINGS.fontSize;
  }
  s.includePreset = s.includePreset !== false;
  s.includeLorebook = s.includeLorebook !== false;
  s.includeExtensionMemory = s.includeExtensionMemory !== false;
  s.sendOnEnter = s.sendOnEnter !== false;
  if (typeof s.userKongtalkNickname !== 'string') s.userKongtalkNickname = DEFAULT_SETTINGS.userKongtalkNickname;
  if (s.userKongtalkNickname === 'me🖤') s.userKongtalkNickname = DEFAULT_SETTINGS.userKongtalkNickname;
  s.userKongtalkNickname = limitGraphemes(s.userKongtalkNickname, 4);
  if (!THEMES[s.theme]) s.theme = DEFAULT_SETTINGS.theme;
  if (!OUTPUT_LANGUAGE_KEYS.has(s.outputLanguage)) s.outputLanguage = DEFAULT_SETTINGS.outputLanguage;
  if (!SENTENCE_COUNT_KEYS.has(s.sentenceCount)) s.sentenceCount = DEFAULT_SETTINGS.sentenceCount;
  return s;
}

function getUserKongtalkNickname() {
  return limitGraphemes(getSettings().userKongtalkNickname || '', 4);
}

function getSettings() {
  const context = ctx();
  const settings = context.extensionSettings;
  if (!settings[MODULE_NAME]) settings[MODULE_NAME] = cloneDefaults();
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (!Object.hasOwn(settings[MODULE_NAME], k)) settings[MODULE_NAME][k] = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
  }
  if (!settings[MODULE_NAME].characterRooms || typeof settings[MODULE_NAME].characterRooms !== 'object' || Array.isArray(settings[MODULE_NAME].characterRooms)) settings[MODULE_NAME].characterRooms = {};
  if (!settings[MODULE_NAME].roomVoiceNotes || typeof settings[MODULE_NAME].roomVoiceNotes !== 'object' || Array.isArray(settings[MODULE_NAME].roomVoiceNotes)) settings[MODULE_NAME].roomVoiceNotes = {};
  const migratedGroup = migrateGlobalGroupSettings(settings[MODULE_NAME]);
  if (!settings[MODULE_NAME].profileSettingsV407Migrated) {
    if (settings[MODULE_NAME].profileMode !== 'profile') settings[MODULE_NAME].selectedProfile = '';
    settings[MODULE_NAME].profileSettingsV407Migrated = true;
  }
  normalizeSettingsInPlace(settings[MODULE_NAME]);
  if (migratedGroup) try { context.saveSettingsDebounced?.(); } catch { /* best effort */ }
  return settings[MODULE_NAME];
}

function saveSettings() {
  try { ctx().saveSettingsDebounced?.(); } catch (e) { console.warn('[TUA] saveSettings failed', e); }
}

function getCurrentCharacter() {
  const context = ctx();
  const id = context.characterId;
  if (id === undefined || id === null || id < 0) return null;
  return context.characters?.[id] || null;
}

function getCharName(character = getCurrentCharacter()) {
  return character?.name || character?.data?.name || 'No Character';
}

function getCurrentGuestPersonaBinding() {
  const context = ctx();
  const name = String(context.name1 || context.power_user?.name || 'User');
  const avatar = String(context.user_avatar || context.persona?.avatar || '');
  return {
    key: avatar ? 'avatar:' + avatar + '|name:' + name : 'name:' + name,
    name,
    rpCharacterKey: getCharKey(),
    rpCharacterName: getCharName(),
    chatId: String(context.chatId || ''),
  };
}

function normalizeGuestPersonaBinding(value) {
  if (!value || typeof value !== 'object' || typeof value.key !== 'string' || !value.key) return null;
  return {
    key: String(value.key),
    name: String(value.name || 'User'),
    rpCharacterKey: String(value.rpCharacterKey || ''),
    rpCharacterName: String(value.rpCharacterName || ''),
    chatId: String(value.chatId || ''),
  };
}

function getGuestPersonaHistoryNote(room = getActiveRoom()) {
  const latest = Array.isArray(room?.personaTransitions) ? room.personaTransitions.at(-1) : null;
  return latest ? `A prior Guest Talk conversation was with persona ${latest.fromName}. The current {user} persona is ${latest.toName}. Earlier messages may refer to someone else; keep each persona's experiences and relationships distinct.` : '';
}

async function checkGuestPersonaBeforeGeneration() {
  const room = getActiveRoom();
  if (!room || getRoomMode(room) !== 'guestOoc') return true;
  if (pendingPersonaChoice) return false;
  const current = getCurrentGuestPersonaBinding();
  const prior = normalizeGuestPersonaBinding(room.personaBinding);
  if (!prior) {
    // Old releases did not record persona IDs. Keep the history, but do not silently assume its author.
    if (hasRealConversationMessage(room)) {
      if (pendingPersonaChoice) return false;
      pendingPersonaChoice = true;
      const oldId = room.id;
      const notice = document.createElement('div');
      notice.textContent = uiText('guest.legacyPersonaUnknown', current.name, current.rpCharacterName);
      try {
        const popup = new Popup(notice, POPUP_TYPE.CONFIRM, null, {
          okButton: uiText('guest.newPersonaRoom'),
          cancelButton: uiText('guest.continueOldRoom'),
          leftAlign: true,
        });
        const choice = await popup.show();
        if (getActiveRoom()?.id !== oldId || roomStateCharKey !== GUEST_ROOM_STORE_KEY ||
            current.key !== getCurrentGuestPersonaBinding().key) return false;
        if (choice === POPUP_RESULT.AFFIRMATIVE) {
          return await createGuestOocRoom(room.guestCharacterKey);
        }
        if (choice !== POPUP_RESULT.NEGATIVE) return false;
        room.personaTransitions = [{ fromName: 'Unknown previous persona', toName: current.name, at: Date.now() }];
      } finally {
        pendingPersonaChoice = false;
      }
    }
    room.personaBinding = current;
    room.updatedAt = Date.now();
    await saveRooms();
    renderAll();
    return true;
  }
  if (prior.key === current.key) {
    // The main RP may have changed while this is still the same persona.
    if (prior.rpCharacterKey !== current.rpCharacterKey || prior.chatId !== current.chatId) {
      room.personaBinding = current;
      room.updatedAt = Date.now();
      await saveRooms();
    }
    return true;
  }
  pendingPersonaChoice = true;
  const previousId = room.id;
  const previousStoreKey = roomStateCharKey;
  const dialogue = document.createElement('div');
  dialogue.textContent = uiText('guest.personaChanged', prior.name, prior.rpCharacterName || '—', current.name, current.rpCharacterName || '—');
  try {
    const popup = new Popup(dialogue, POPUP_TYPE.CONFIRM, null, {
      okButton: uiText('guest.newPersonaRoom'),
      cancelButton: uiText('guest.continueOldRoom'),
      leftAlign: true,
    });
    const action = await popup.show();
    if (previousId !== getActiveRoom()?.id || previousStoreKey !== roomStateCharKey ||
        current.key !== getCurrentGuestPersonaBinding().key) return false;
    if (action === POPUP_RESULT.AFFIRMATIVE) {
      return await createGuestOocRoom(room.guestCharacterKey);
    }
    if (action === POPUP_RESULT.NEGATIVE) {
      if (!Array.isArray(room.personaTransitions)) room.personaTransitions = [];
      room.personaTransitions.push({ fromName: prior.name, toName: current.name, at: Date.now() });
      room.personaTransitions = room.personaTransitions.slice(-10);
      room.personaBinding = current;
      room.updatedAt = Date.now();
      await saveRooms();
      renderAll();
      return true;
    }
    return false;
  } finally {
    pendingPersonaChoice = false;
  }
}

function getGuestCharacter(room = getActiveRoom()) {
  if (getRoomMode(room) !== 'guestOoc' || !room?.guestCharacterKey) return null;
  const characters = ctx().characters;
  const entries = Array.isArray(characters) ? characters : Object.values(characters || {});
  return entries.find(character => character && getCharKey(character) === room.guestCharacterKey) || null;
}

function getSpeakerCharacter(room = getActiveRoom()) {
  return getRoomMode(room) === 'guestOoc' ? getGuestCharacter(room) : getCurrentCharacter();
}

function getSpeakerName(room = getActiveRoom()) {
  if (getRoomMode(room) === 'groupTalk') return modeUiLabel('groupTalk');
  if (getRoomMode(room) !== 'guestOoc') return getCharName();
  const guest = getGuestCharacter(room);
  return guest ? getCharName(guest) : (room?.guestCharacterName || uiText('guest.missing'));
}

function getUserName() {
  const context = ctx();
  return context.name1 || context.power_user?.name || '유저';
}

function rawCharacterIdentity(character) {
  return String(character?.avatar || character?.name || character?.data?.name || 'character');
}
function legacyCharacterKey(raw) {
  return String(raw).replace(/[^a-zA-Z0-9가-힣_.-]/g, '_').slice(0, 120);
}
function resolveCharacterStorageKey(raw, claims = {}) {
  const old = legacyCharacterKey(raw);
  if (Object.hasOwn(claims, old) && claims[old] === raw) return old;
  if (!Object.hasOwn(claims, old) && old === raw && raw !== 'no-character' &&
      !isSharedRoomStore(raw) && !Object.hasOwn(Object.prototype, raw)) return old;
  return 'avatar:' + raw;
}
function getCharKey(character = getCurrentCharacter()) {
  if (!character) return 'no-character';
  const claims = ctx()?.extensionSettings?.[MODULE_NAME]?.legacyCharacterKeyOwners || {};
  return resolveCharacterStorageKey(rawCharacterIdentity(character), claims);
}
function bindLegacyCharacterKeys() {
  const settings = getSettings();
  const claims = settings.legacyCharacterKeyOwners && typeof settings.legacyCharacterKeyOwners === 'object' &&
    !Array.isArray(settings.legacyCharacterKeyOwners) ? settings.legacyCharacterKeyOwners : {};
  const characters = Object.values(ctx().characters || {}).filter(Boolean);
  if (!characters.length) return;
  const store = getServerRoomStore();
  const known = new Set([...(roomFileIndex?.keys || []), ...Object.keys(store), ...Object.keys(settings.roomVoiceNotes || {}),
    ...Object.keys(settings.guestVoiceNotes || {}), ...(settings.guestRecentCharacters || [])]);
  for (const room of store[GUEST_ROOM_STORE_KEY]?.rooms || []) if (room.guestCharacterKey) known.add(room.guestCharacterKey);
  for (const room of store[GROUP_ROOM_STORE_KEY]?.rooms || []) {
    for (const key of room.groupCharacterKeys || []) known.add(key);
    for (const message of room.messages || []) if (message.speakerKey) known.add(message.speakerKey);
  }
  const byLegacy = new Map();
  for (const character of characters) {
    const raw = rawCharacterIdentity(character);
    const old = legacyCharacterKey(raw);
    if (!byLegacy.has(old)) byLegacy.set(old, new Map());
    byLegacy.get(old).set(raw, getCharName(character));
  }
  let changed = false;
  let ambiguous = false;
  for (const key of known) {
    if (typeof key !== 'string' || !key || isSharedRoomStore(key) || key === 'no-character' || key.startsWith('avatar:') ||
        Object.hasOwn(Object.prototype, key) || Object.hasOwn(claims, key)) continue;
    const candidates = byLegacy.get(key);
    if (!candidates?.size) continue;
    // Preserve old files. Do not assign a known collision to an arbitrary card.
    let raw = candidates.size === 1 ? [...candidates.keys()][0] : null;
    const label = roomFileIndex?.labels?.[key];
    if (raw !== null && raw !== key && label && label !== key && label !== key.replace(/\.[^.]+$/, '') && label !== candidates.get(raw)) raw = null;
    if (raw !== null && (Object.hasOwn(store, 'avatar:' + raw) || roomFileIndex?.keys?.includes('avatar:' + raw))) raw = null;
    Object.defineProperty(claims, key, { value: raw, enumerable: true, configurable: true, writable: true });
    changed = true;
    ambiguous ||= raw === null;
  }
  if (changed) {
    settings.legacyCharacterKeyOwners = claims;
    saveSettings();
  }
  if (ambiguous) alert(uiText('error.ambiguousLegacyOwner'));
}

function getRoomOwnerLabel(ownerKey) {
  if (ownerKey === GUEST_ROOM_STORE_KEY) return 'Guest Talk';
  if (ownerKey === GROUP_ROOM_STORE_KEY) return 'Group Talk';
  const characters = ctx()?.characters;
  const entries = Array.isArray(characters) ? characters : Object.values(characters || {});
  const character = entries.find(item => item && getCharKey(item) === ownerKey);
  return character ? getCharName(character) : String(ownerKey).replace(/\.[^.]+$/, '');
}

function getKongtalkCharacterAvatarUrl(character) {
  const filename = String(character?.avatar || '').trim();
  if (!filename || filename === 'none') return '';
  try { return String(ctx().getThumbnailUrl?.('avatar', filename) || ''); }
  catch { return ''; }
}

function renderSpeakerNameWithAvatar(name, url) {
  if (!name) return '';
  const avatar = url
    ? '<img class="tua-speaker-avatar" src="' + escapeHtml(url) + '" alt="" loading="lazy" decoding="async">'
    : '<span class="tua-speaker-avatar-fallback" aria-hidden="true">👤</span>';
  return '<div class="tua-msg-name tua-speaker-name">' + avatar
    + '<span class="tua-speaker-label">' + escapeHtml(name) + '</span></div>';
}

function bindSpeakerAvatarFallbacks(container) {
  if (!container) return;
  for (const image of container.querySelectorAll('img.tua-speaker-avatar:not([data-avatar-bound])')) {
    image.dataset.avatarBound = 'true';
    image.addEventListener('error', () => {
      const placeholder = document.createElement('span');
      placeholder.className = 'tua-speaker-avatar-fallback';
      placeholder.setAttribute('aria-hidden', 'true');
      placeholder.textContent = '👤';
      image.replaceWith(placeholder);
    }, { once: true });
    if (image.complete && image.naturalWidth === 0) image.dispatchEvent(new Event('error'));
  }
}

function getStoredCharacterRoomEntries() {
  const store = getServerRoomStore();
  const context = ctx();
  const characters = Array.isArray(context.characters)
    ? context.characters
    : Object.values(context.characters || {});
  const installedByKey = new Map();

  for (const character of characters) {
    if (!character) continue;
    const key = getCharKey(character);
    const name = getCharName(character);
    if (!installedByKey.has(key)) installedByKey.set(key, new Set());
    installedByKey.get(key).add(name);
  }

  return [...new Set([...(roomFileIndex?.keys || []), ...Object.keys(store)])].filter(key => !isSharedRoomStore(key)).map(key => {
    const installedNames = installedByKey.get(key);
    const matched = !!installedNames?.size;
    const names = matched ? [...installedNames].sort((a, b) => a.localeCompare(b, 'ko')) : [];
    return {
      key,
      matched,
      label: matched
        ? `${names.join(' / ')} · ${key}`
        : `${uiText('dialog.unmatchedSaved')} · ${key}`,
    };
  }).sort((a, b) => {
    if (a.matched !== b.matched) return a.matched ? -1 : 1;
    return a.label.localeCompare(b.label, 'ko');
  });
}


function getServerRoomStore() {
  const settings = getSettings();
  if (roomFilesReady && roomFileStoreCache) return roomFileStoreCache;
  if (!settings.characterRooms || typeof settings.characterRooms !== 'object' || Array.isArray(settings.characterRooms)) settings.characterRooms = {};
  return settings.characterRooms;
}

function roomStatesEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function requireRoomFileCache(settings, store) {
  // New conversations use file-backed cache. Old settings copies are discarded
  // only after an independently verified server backup and successful settings
  // disk write/read-back. Never mix the two stores.
  roomFileStoreCache = store;
}

async function initializeRoomFileStorage(epoch = lifecycleEpoch) {
  if (roomFilesReady) return true;
  const settings = getSettings();
  let legacy = settings.characterRooms || {};
  if (settings.roomFileStorage?.format === 'legacy-recovery') {
    // A failed upload already restored every in-memory owner snapshot to the
    // original settings field. Reopening in file mode would reject the newer
    // unsaved messages and make the recovery history inaccessible.
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
      throw new Error('Legacy conversation recovery data is invalid');
    }
    roomFileStoreCache = null;
    roomFileRevisions = {};
    roomFileIndex = null;
    roomFilesReady = false;
    if (!roomRecoveryNoticeShown) {
      roomRecoveryNoticeShown = true;
      alert(uiText('dialog.storageRecoveryMode'));
    }
    return true;
  }
  const completedMigration = settings.roomFileStorage?.format === 'server-files-v1';
  // An interrupted migration must not delete even one message from settings.
  let index = await readRoomIndex(ctx());
  if (index?.pendingDeletes?.length) {
    // An interrupted user-confirmed reset is finished before any conversation
    // is loaded. The index explicitly lists only the affected owner keys.
    const pendingCount = index.pendingDeletes.length;
    try {
      index = await finalizePendingRoomDeletions(index);
      resumedRoomResetCount = pendingCount;
    } catch (error) {
      const wrapped = new Error(String(error?.message || error));
      wrapped.name = 'KonggomulResetResumeError';
      wrapped.cause = error;
      throw wrapped;
    }
    legacy = settings.characterRooms || {};
  }
  if (!index) {
    // After a verified full reset, no index is expected until the next real save.
    if (completedMigration && settings.roomFileStorage?.cleared !== true) {
      throw new Error('Room storage index is missing after a completed migration; data was not reset');
    }
    const keys = Object.keys(legacy);
    if (completedMigration && keys.length) {
      throw new Error('Old settings still contain room data after a completed reset');
    }
    if (!keys.length) {
      index = { format: ROOM_INDEX_FORMAT, keys: [], pendingDeletes: [], labels: {}, legacyBackup: '' };
    } else {
      const backup = await backupLegacyRooms(legacy, ctx());
      for (const key of keys) {
        const prior = await readRoomSnapshot(key, ctx());
        if (prior && !roomStatesEqual(prior.data, legacy[key])) {
          throw new Error('Room file conflicts with legacy settings; migration stopped: ' + key);
        }
        if (!prior) await writeRoomSnapshot(key, legacy[key], 0, ctx(), getRoomOwnerLabel(key));
      }
      index = await writeRoomIndex(keys, backup, ctx(), [],
        Object.fromEntries(keys.map(key => [key, getRoomOwnerLabel(key)])));
    }
  } else {
    // A legacy client might have added new character data after the index was
    // created. Preserve it and register it, rather than silently dropping it.
    const missing = Object.keys(legacy).filter(key => !index.keys.includes(key));
    if (missing.length) {
      if (completedMigration) throw new Error('Unindexed legacy room owners detected. Keep settings data for recovery.');
      const backup = await backupLegacyRooms(legacy, ctx());
      for (const key of missing) {
        const prior = await readRoomSnapshot(key, ctx());
        if (prior && !roomStatesEqual(prior.data, legacy[key])) {
          throw new Error('Room file conflicts with later legacy settings; migration stopped: ' + key);
        }
        if (!prior) await writeRoomSnapshot(key, legacy[key], 0, ctx());
      }
      index = await writeRoomIndex([...index.keys, ...missing], backup, ctx(), [],
        { ...index.labels, ...Object.fromEntries(missing.map(key => [key, getRoomOwnerLabel(key)])) });
    }
  }
  // Old clients may still save to settings.json after the migration. Never
  // silently ignore newly written legacy messages for an existing owner.
  if (completedMigration && Object.keys(legacy).length) {
    if (!index.legacyBackup) throw new Error('Missing original room migration backup');
    const original = await readLegacyRoomBackup(index.legacyBackup, ctx());
    if (!roomStatesEqual(legacy, original)) {
      throw new Error('Legacy settings changed after room-file migration. Nothing was overwritten; reconcile the other device first.');
    }
  }
  const cache = {};
  const revisions = {};
  const context = ctx();
  // A completed store needs only the two shared lists; loadRooms reads the
  // selected character after resolving ownership from the index. All-owner
  // verification remains required while migrating an existing settings copy.
  const initialOwners = completedMigration && !Object.keys(legacy).length
    ? index.keys.filter(isSharedRoomStore) : index.keys;
  for (let offset = 0; offset < initialOwners.length; offset += 4) {
    const keys = initialOwners.slice(offset, offset + 4);
    const snapshots = await Promise.all(keys.map(key => readRoomSnapshot(key, context)));
    if (cleanInProgress || epoch !== lifecycleEpoch || !lifecycleEnabled) return false;
    for (const [i, key] of keys.entries()) {
      const stored = snapshots[i];
      if (!stored) throw new Error('Missing Konggomul room file: ' + key);
      if (!completedMigration && Object.hasOwn(legacy, key) && !roomStatesEqual(legacy[key], stored.data)) {
        throw new Error('Legacy settings and stored room file differ. Migration stopped: ' + key);
      }
      cache[key] = stored.data;
      revisions[key] = { revision: stored.revision, writeId: stored.writeId };
    }
  }
  if (cleanInProgress || epoch !== lifecycleEpoch || !lifecycleEnabled) return false;
  requireRoomFileCache(settings, cache);
  roomFileRevisions = revisions;
  roomFileIndex = index;
  roomFilesReady = true;
  const fileStorage = {
    format: 'server-files-v1',
    legacyBackup: index.legacyBackup,
    keys: [...index.keys],
    legacyPendingCleanup: Object.keys(legacy).length > 0,
    cleared: index.keys.length === 0,
  };
  // File snapshots are authoritative. Keep the old settings copy intact until
  // its verified backup exists and SillyTavern confirms the settings rewrite.
  if (JSON.stringify(settings.roomFileStorage) !== JSON.stringify(fileStorage)) {
    settings.roomFileStorage = fileStorage;
    saveSettings();
  }
  return true;
}

// Caller holds the existing storage lane. Never replace a loaded revision
// (including unsaved snapshots) merely because another room is opened.
async function loadRoomOwnerSnapshot(key, epoch = lifecycleEpoch) {
  if (!roomFilesReady || !roomFileIndex?.keys?.includes(key) || Object.hasOwn(roomFileStoreCache, key)) return true;
  const stored = await readRoomSnapshot(key, ctx());
  if (!lifecycleEnabled || cleanInProgress || epoch !== lifecycleEpoch || !roomFilesReady) return false;
  if (!stored) throw Error('Missing Konggomul room file: ' + key);
  roomFileStoreCache[key] = stored.data;
  roomFileRevisions[key] = {revision: stored.revision, writeId: stored.writeId};
  return true;
}

function ensureRoomOwnerLoaded(key, epoch = lifecycleEpoch) {
  if (!roomFilesReady || !roomFileIndex?.keys?.includes(key) || Object.hasOwn(roomFileStoreCache, key)) return Promise.resolve(true);
  return withRoomStorageLock(() => loadRoomOwnerSnapshot(key, epoch));
}

function ensureGuestVoiceNoteOwner(room, epoch = lifecycleEpoch) {
  const key = room?.guestCharacterKey;
  return key && getRoomMode(room) === 'guestOoc' && typeof getSettings().guestVoiceNotes[key] !== 'string'
    ? ensureRoomOwnerLoaded(key, epoch) : Promise.resolve(true);
}

function getMessageUpdatedAt(msg) {
  return Number(msg?.at || msg?.createdAt || 0) || 0;
}

function isRoomSortConversationMessage(msg, room = null) {
  const role = msg?.role === 'user' ? 'user' : 'assistant';
  const text = String(msg?.content || '').trim();
  if (!text) return false;
  if (msg?.loading) return false;
  if (role === 'assistant' && isStandaloneEllipsisContent(text)) return false;
  return true;
}

function getRoomLastMessageAt(room) {
  const stored = Number(room?.lastMessageAt || 0);
  if (stored > 0) return stored;
  const messages = Array.isArray(room?.messages) ? room.messages : [];
  let latest = 0;
  for (const msg of messages) {
    if (!isRoomSortConversationMessage(msg, room)) continue;
    latest = Math.max(latest, getMessageUpdatedAt(msg));
  }
  return latest;
}

function recomputeRoomLastMessageAt(room) {
  if (!room) return 0;
  const previous = Number(room.lastMessageAt || 0);
  room.lastMessageAt = getRoomLastMessageAt({ ...room, lastMessageAt: 0 });
  return previous !== Number(room.lastMessageAt || 0);
}

function getRoomUpdatedAt(room) {
  const fromMessages = Array.isArray(room?.messages) && room.messages.length
    ? Math.max(...room.messages.map(getMessageUpdatedAt))
    : 0;
  return Number(room?.updatedAt || 0) || fromMessages || getRoomLastMessageAt(room) || Number(room?.createdAt || 0) || 0;
}

function getRoomStateUpdatedAt(data) {
  const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
  const roomMax = rooms.length ? Math.max(...rooms.map(getRoomUpdatedAt)) : 0;
  return Number(data?.updatedAt || 0) || roomMax || 0;
}

function normalizeTombstoneMap(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, rawAt] of Object.entries(value)) {
    const at = Number(rawAt || 0);
    if (id && Number.isFinite(at) && at > 0) out[String(id)] = at;
  }
  return out;
}


function pruneTombstoneMap(value, now = Date.now()) {
  const cutoff = Number(now || Date.now()) - DELETION_MARKER_TTL_MS;
  const out = {};
  for (const [id, at] of Object.entries(normalizeTombstoneMap(value))) {
    if (Number(at || 0) >= cutoff) out[id] = Number(at || 0);
  }
  return out;
}

function pruneExpiredDeletionMarkers(data, now = Date.now()) {
  if (!data || typeof data !== 'object') return data;
  const cutoff = Number(now || Date.now()) - DELETION_MARKER_TTL_MS;
  data.deletedRooms = pruneTombstoneMap(data.deletedRooms, now);
  data.deletedMessages = pruneTombstoneMap(data.deletedMessages, now);
  if (Number(data.resetAt || 0) > 0 && Number(data.resetAt || 0) < cutoff) data.resetAt = 0;
  return data;
}


function normalizeStoredRoomState(raw) {
  const data = raw && typeof raw === 'object' ? raw : { rooms: [] };
  const rooms = Array.isArray(data.rooms) ? data.rooms : [];
  const normalizedRooms = rooms.map((room, index) => {
    const createdAt = Number(room?.createdAt || room?.updatedAt || Date.now() + index);
    const mode = migrateModeKey(room?.mode);
    const storedMode = RETIRED_MODE_KEYS.has(room?.mode) ? room.mode : mode;
    const messages = Array.isArray(room?.messages) ? room.messages.map((m, msgIndex) => {
      const at = Number(m?.at || m?.createdAt || createdAt + msgIndex);
      const role = m?.role === 'user' ? 'user' : 'assistant';
      const content = String(m?.content || '');
      const loading = !!m?.loading;
      const id = String(m?.id || ('msg_' + at + '_' + Math.random().toString(16).slice(2)));
      const variantState = normalizeAssistantVariantState(role, content, m?.variants, m?.variantIndex);
      // Keep completed legacy msg_loading_* ids stable. They are only treated as
      // disposable placeholders when the row is actually an ellipsis/loading message.
      return {
        id,
        role,
        content: variantState.content,
        at,
        ...(variantState.variants ? { variants: variantState.variants, variantIndex: variantState.variantIndex } : {}),
        ...(loading ? { loading: true } : {}),
        ...(mode === 'groupTalk' && role === 'assistant' && m?.speakerKey ? { speakerKey: String(m.speakerKey), speakerName: String(m.speakerName || '') } : {}),
        ...(m?.error ? { error: true } : {}),
        ...(role === 'user' && normalizeQuotedReference(m?.quote) ? { quote: normalizeQuotedReference(m.quote) } : {}),
      };
    }) : [];
    const updatedAt = Number(room?.updatedAt || 0) || (messages.length ? Math.max(...messages.map(getMessageUpdatedAt)) : createdAt);
    const normalizedRoom = {
      id: String(room?.id || ('room_' + createdAt + '_' + Math.random().toString(16).slice(2))),
      title: String(room?.title || defaultRoomTitle(createdAt, mode)),
      createdAt,
      updatedAt,
      lastMessageAt: Number(room?.lastMessageAt || 0),
      mode: storedMode,
      pinned: !!room?.pinned,
      ...(mode === 'guestOoc' && room?.guestCharacterKey ? { guestCharacterKey: String(room.guestCharacterKey), guestCharacterName: String(room.guestCharacterName || '') } : {}),
      ...(mode === 'guestOoc' && normalizeGuestPersonaBinding(room?.personaBinding) ? { personaBinding: normalizeGuestPersonaBinding(room.personaBinding) } : {}),
      ...(mode === 'guestOoc' && Array.isArray(room?.personaTransitions) ? { personaTransitions: room.personaTransitions.filter(x => x && typeof x.fromName === 'string' && typeof x.toName === 'string').slice(-10).map(x => ({ fromName: String(x.fromName), toName: String(x.toName), at: Number(x.at || 0) })) } : {}),
      ...(mode === 'groupTalk' ? {
        ...groupRoomFields(room),
        groupReferenceDetached: room?.groupReferenceDetached === true,
        groupBinding: normalizeGuestPersonaBinding(room?.groupBinding),
      } : {}),
      messages,
    };
    recomputeRoomLastMessageAt(normalizedRoom);
    return normalizedRoom;
  });

  let normalized = {
    rooms: normalizedRooms,
    voiceNote: typeof data.voiceNote === 'string' ? data.voiceNote : '',
    updatedAt: Number(data.updatedAt || 0) || Date.now(),
    resetAt: Number(data.resetAt || 0) || 0,
    deletedRooms: normalizeTombstoneMap(data.deletedRooms),
    deletedMessages: normalizeTombstoneMap(data.deletedMessages),
  };

  pruneExpiredDeletionMarkers(normalized);

  // Only the explicitly tracked transient default room is disposable.

  normalized.updatedAt = Math.max(getRoomStateUpdatedAt(normalized), Number(normalized.updatedAt || 0), normalized.resetAt || 0);
  return normalized;
}




function getKongtalkIntroIcon() {
  const theme = getTheme();
  if (theme && Object.prototype.hasOwnProperty.call(theme, 'introIcon')) {
    return String(theme.introIcon || '').trim();
  }
  return '🐕';
}

function isKongtalkIntroContent(content) {
  const text = String(content || '').trim();
  if (!text) return false;
  const introIcon = getKongtalkIntroIcon();
  return (!!introIcon && text === introIcon) || text === '🐕' || text === '🐶' || text === '📑' || text === '⌨️';
}

function isAssistantIntroMessage(msg) {
  if (!msg || msg.role === 'user' || msg.loading || msg.error) return false;
  const text = String(msg.content || '').trim();
  const id = String(msg.id || '');
  // Ordinary replies cannot be generated intro rows. Avoid resolving the
  // current theme (and custom CSS) for every message in a loaded conversation.
  return (id.startsWith('msg_intro_') || id.startsWith('msg_default_intro_') || id.startsWith('msg_theme_intro_') || !id) && isKongtalkIntroContent(text);
}

function normalizeKongtalkIntro(room, options = {}) {
  if (!room || migrateModeKey(room.mode) !== 'kongtalk') return;
  if (!Array.isArray(room.messages)) room.messages = [];

  const ensureIntro = !!options.ensureIntro;
  const introIcon = getKongtalkIntroIcon();
  const normalized = [];
  let introKept = false;
  let seenNonIntro = false;

  for (const msg of room.messages) {
    const assistantIntro = isAssistantIntroMessage(msg);

    if (assistantIntro) {
      // Keep at most one intro, and only while it is still the very first content in the room.
      // Stray intro icons created by older builds after real conversation has started are removed.
      if (introIcon && !seenNonIntro && !introKept) {
        normalized.push({
          ...msg,
          id: String(msg.id || ('msg_intro_' + (msg.at || Date.now()))),
          role: 'assistant',
          content: introIcon,
          at: Number(msg.at || msg.createdAt || Date.now()),
        });
        introKept = true;
      }
      continue;
    }

    seenNonIntro = true;
    normalized.push(msg);
  }

  // Auto-intro is allowed only at the exact moment a brand-new 콩톡 room is created.
  // Existing or reloaded rooms must never receive a fresh intro just because the extension rendered/saved.
  if (ensureIntro && introIcon && !introKept && !seenNonIntro) {
    const now = Date.now();
    normalized.unshift({ id: 'msg_intro_' + now, role: 'assistant', content: introIcon, at: now });
    room.updatedAt = Math.max(Number(room.updatedAt || 0), now);
  }

  room.messages = normalized;
}


function hasRealConversationMessage(room) {
  const messages = Array.isArray(room?.messages) ? room.messages : [];
  return messages.some(msg => {
    const text = String(msg?.content || '').trim();
    if (!text) return false;
    if (msg?.loading) return false;
    if (['kongtalk', 'guestOoc'].includes(migrateModeKey(room?.mode)) && isKongtalkIntroContent(text)) return false;
    return true;
  });
}

function hasAnyRealConversation(data = roomState) {
  return (Array.isArray(data?.rooms) ? data.rooms : []).some(hasRealConversationMessage);
}

function resetToDefaultKongtalkRoom(reason = 'empty') {
  const now = Date.now();
  const room = {
    id: 'room_' + now + '_' + Math.random().toString(16).slice(2),
    title: defaultRoomTitle(now, 'kongtalk'),
    createdAt: now,
    updatedAt: now,
    lastMessageAt: 0,
    mode: 'kongtalk',
    pinned: false,
    messages: []
  };
  normalizeKongtalkIntro(room, { ensureIntro: true });
  roomState = { rooms: [room], voiceNote: roomState?.voiceNote || '', updatedAt: now };
  activeRoomId = room.id;
  transientDefaultRoomId = room.id;
  addDebugLog('rooms.default.kongtalk', '대화 내역이 없어 기본 콩톡 방을 생성했습니다.', { reason });
  return room;
}

function getRoomSortTime(room) {
  return getRoomLastMessageAt(room) || 0;
}

// Restore only an existing room in the current RP character store or either
// shared store. A stale/deleted/foreign-character selection falls back safely.
function readLastRoomMirror() {
  try {
    const raw = localStorage.getItem(LAST_ROOM_MIRROR_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeLastRoomMirror(selection) {
  try {
    if (selection) localStorage.setItem(LAST_ROOM_MIRROR_KEY, JSON.stringify(selection));
    else localStorage.removeItem(LAST_ROOM_MIRROR_KEY);
  } catch { /* SillyTavern extension settings remain authoritative fallback */ }
}

// Check both the last saved extension preference and the synchronous same-tab
// mirror. Never trust a room ID unless it exists in the appropriate store.
function getRestorableLastActiveRoom() {
  const settings = getSettings();
  const raw = [settings.lastActiveRoom, readLastRoomMirror()]
    .filter(s => s && typeof s === 'object')
    .sort((a, b) => Number(b?.at || 0) - Number(a?.at || 0));
  for (const selection of raw) {
    const ownerKey = String(selection.ownerKey || '');
    const roomId = String(selection.roomId || '');
    if (!ownerKey || !roomId) continue;
    if (!isSharedRoomStore(ownerKey) && ownerKey !== getCharKey()) continue;
    const saved = getServerRoomStore()[ownerKey];
    const room = Array.isArray(saved?.rooms) ? saved.rooms.find(item => item?.id === roomId) : null;
    if (!room) continue;
    if (ownerKey === GUEST_ROOM_STORE_KEY && migrateModeKey(room.mode) !== 'guestOoc') continue;
    if (ownerKey === GROUP_ROOM_STORE_KEY && migrateModeKey(room.mode) !== 'groupTalk') continue;
    return { ownerKey, roomId };
  }
  return null;
}

function rememberLastActiveRoom() {
  if (!lifecycleEnabled || cleanInProgress || !roomStateCharKey) return;
  const selected = roomState.rooms.find(room => room.id === activeRoomId);
  if (!selected) return;
  if (!isSharedRoomStore(roomStateCharKey) && roomStateCharKey !== getCharKey()) return;
  explicitRoomSelectionThisSession = true;
  const settings = getSettings();
  const selection = { ownerKey: roomStateCharKey, roomId: activeRoomId, at: Date.now() };
  settings.lastActiveRoom = selection;
  writeLastRoomMirror(selection);
  saveSettings();
}

function clearLastActiveRoomIfDeleted(ownerKey, roomId) {
  const settings = getSettings();
  let changed = false;
  if (settings.lastActiveRoom?.ownerKey === ownerKey &&
      settings.lastActiveRoom?.roomId === roomId) {
    settings.lastActiveRoom = null;
    changed = true;
  }
  const mirrored = readLastRoomMirror();
  if (mirrored?.ownerKey === ownerKey && mirrored?.roomId === roomId) {
    writeLastRoomMirror(null);
    changed = true;
  }
  if (changed) saveSettings();
}

// The lifecycle activate hook may fire before APP_READY has finished restoring
// extension settings. Retry selecting the real saved room after APP_READY or
// during the first RP chat-change event without replacing user navigation.
async function reconcileLastActiveRoomAfterStartup(epoch = lifecycleEpoch) {
  if (!runtimeActive || !lifecycleEnabled || cleanInProgress ||
      explicitRoomSelectionThisSession || generationInFlight || epoch !== lifecycleEpoch) return false;
  const saved = getRestorableLastActiveRoom();
  if (!saved || (roomStateCharKey === saved.ownerKey && activeRoomId === saved.roomId)) return false;
  const loaded = await loadRooms({
    expectedLifecycleEpoch: epoch,
    storageKey: saved.ownerKey,
    selectedRoomId: saved.roomId,
    skipRender: true,
  });
  if (!loaded || epoch !== lifecycleEpoch || explicitRoomSelectionThisSession) return false;
  renderAll();
  return true;
}

function getMostRecentRoomId(data = roomState) {
  const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
  return [...rooms].sort((a, b) => {
    const byMessage = getRoomSortTime(b) - getRoomSortTime(a);
    if (byMessage) return byMessage;
    return Number(b?.createdAt || 0) - Number(a?.createdAt || 0);
  })[0]?.id || null;
}


function migrateModeKey(mode) {
  if (mode === 'care' || RETIRED_MODE_KEYS.has(mode)) return 'kongtalk';
  if (mode === 'watching' || mode === 'ooc' || mode === 'rp-assistant') return 'rpAssistant';
  if (mode === 'parallelUniverse' || mode === 'parallel-universe') return 'parallel';
  if (mode === 'parallelClassic' || mode === 'parallel-classic' || mode === 'parallelAu' || mode === 'parallel-au') return 'parallelClassic';
  if (MODES[mode]) return mode;
  return 'kongtalk';
}

function roomStateFingerprint(data) {
  try {
    return JSON.stringify(normalizeStoredRoomState(data || { rooms: [] }));
  } catch {
    return '';
  }
}


async function persistRoomSnapshot(charKey, data, saveEpoch = persistenceEpoch) {
  if (!charKey || cleanInProgress || saveEpoch !== persistenceEpoch) return data;
  const snapshot = JSON.parse(JSON.stringify(normalizeStoredRoomState(data || { rooms: [] })));
  // A newly saved literal legacy-safe avatar owns that key permanently. Later
  // installation of a card with a lossy legacy alias cannot displace it.
  if (!isSharedRoomStore(charKey) && !charKey.startsWith('avatar:') && charKey !== 'no-character' &&
      !Object.hasOwn(Object.prototype, charKey) && getCharKey() === charKey) {
    const settings = getSettings();
    const claims = settings.legacyCharacterKeyOwners;
    const raw = rawCharacterIdentity(getCurrentCharacter());
    if (raw === charKey && claims && !Object.hasOwn(claims, charKey)) {
      Object.defineProperty(claims, charKey, { value: raw, enumerable: true, writable: true, configurable: true });
      saveSettings();
    }
  }

  const persist = async () => {
    if (cleanInProgress || saveEpoch !== persistenceEpoch) return snapshot;
    if (roomFilesReady && roomFileStoreCache) {
      try {
        if (!await loadRoomOwnerSnapshot(charKey, lifecycleEpoch) || cleanInProgress || saveEpoch !== persistenceEpoch) return snapshot;
        const prior = roomFileRevisions[charKey];
        roomFileRevisions[charKey] = await writeRoomSnapshot(charKey, snapshot, prior?.revision || 0, ctx(), getRoomOwnerLabel(charKey), prior?.writeId || '');
        roomFileStoreCache[charKey] = JSON.parse(JSON.stringify(snapshot));
        const label = getRoomOwnerLabel(charKey);
        if (!roomFileIndex?.keys.includes(charKey) || roomFileIndex.labels?.[charKey] !== label) {
          const diskIndex = await readRoomIndex(ctx());
          if (!diskIndex && (!getSettings().roomFileStorage?.cleared || roomFileIndex.keys.length)) {
            throw new Error('Room storage index was unexpectedly deleted');
          }
          if (diskIndex?.pendingDeletes?.length) throw new Error('A room deletion is still pending');
          roomFileIndex = await writeRoomIndex([...(diskIndex?.keys || []), charKey],
            diskIndex?.legacyBackup || '', ctx(), [],
            { ...(diskIndex?.labels || {}), [charKey]: label });
          const settings = getSettings();
          settings.roomFileStorage = {
            format: 'server-files-v1', legacyBackup: roomFileIndex.legacyBackup,
            keys: [...roomFileIndex.keys], cleared: false, legacyPendingCleanup: false,
          };
          saveSettings();
        }
        unsavedRoomOwners.delete(charKey);
      } catch (error) {
        // Retain recent changes only in this page's room cache for manual export
        // or a later retry. Never duplicate conversation data into settings.json.
        roomFileStoreCache[charKey] = JSON.parse(JSON.stringify(snapshot));
        unsavedRoomOwners.add(charKey);
        console.error('[Konggomul] separate room file save failed; unsaved history stays in memory', error);
        alert(uiText('dialog.storageWriteFailed', uiErrorDetail(error)));
        throw error;
      }
    } else {
      // In particular, old legacy-recovery mode must no longer append chats
      // to settings.json. The existing copy remains readable for export.
      throw uiError('dialog.storageRecoveryMode');
    }
    // Persisted snapshots never replace live UI state: newer edits may exist.
    return snapshot;
  };

  roomSaveQueue = roomSaveQueue.catch(() => undefined).then(() => withRoomStorageLock(persist));
  return roomSaveQueue;
}

async function loadRooms({ expectedLifecycleEpoch = lifecycleEpoch, storageKey = null, selectedRoomId = null, skipRender = false } = {}) {
  if (!lifecycleEnabled || cleanInProgress) return false;
  const loadSequence = ++roomLoadSequence;
  // Flush any pending write before switching between the current-character and global guest stores.
  await flushVoiceNoteSave().catch(() => undefined);
  await roomSaveQueue.catch(() => undefined);
  const charKey = storageKey || getCharKey();
  const isGuestStore = isSharedRoomStore(charKey);
  const contextValid = () => lifecycleEnabled && !cleanInProgress
    && expectedLifecycleEpoch === lifecycleEpoch && loadSequence === roomLoadSequence
    && (isGuestStore || getCharKey() === charKey);
  if (!contextValid() || !await ensureRoomOwnerLoaded(charKey, expectedLifecycleEpoch) || !contextValid()) return false;
  const serverData = getServerRoomStore()[charKey] || null;
  const previousRoomId = roomStateCharKey === charKey ? activeRoomId : null;
  transientDefaultRoomId = null;
  roomState = normalizeStoredRoomState(serverData);
  roomStateCharKey = charKey;
  if (!serverData) roomState.voiceNote = String(getSettings().roomVoiceNotes[charKey] || '');
  let shouldPersist = false;
  if (!roomState.rooms.length && !isGuestStore) {
    resetToDefaultKongtalkRoom('load-no-rooms');
    // A default empty room is UI state, not a file to leave behind on disk.
  } else {
    const beforeNormalize = roomStateFingerprint(roomState);
    shouldPersist = !!serverData && beforeNormalize !== roomStateFingerprint(serverData);
    roomState.rooms.forEach(room => {
      normalizeKongtalkIntro(room, { ensureIntro: false });
      pruneOrphanGenerationPlaceholders(room);
    });
    // Reuse the pre-cleanup fingerprint and skip the last comparison only
    // when persistence is already required. Both cleanup steps always run.
    if (!shouldPersist && roomStateFingerprint(roomState) !== beforeNormalize) shouldPersist = true;
  }
  activeRoomId = [selectedRoomId, previousRoomId].find(id => id && roomState.rooms.some(room => room.id === id))
    || getMostRecentRoomId(roomState) || null;
  if (isGuestStore && !await ensureGuestVoiceNoteOwner(roomState.rooms.find(room => room.id === activeRoomId), expectedLifecycleEpoch)) return false;
  if (!contextValid() || roomStateCharKey !== charKey) return false;
  if (shouldPersist) await persistRoomSnapshot(charKey, JSON.parse(JSON.stringify(roomState)));
  if (!contextValid() || roomStateCharKey !== charKey) return false;
  if (!skipRender && roomState.rooms.length) {
    renderAll();
  }
  return true;
}

function saveRooms() {
  if (cleanInProgress) return Promise.resolve(roomState);
  const charKey = roomStateCharKey || getCharKey();
  if (voiceNoteSaveOwner === charKey) clearPendingVoiceNoteSave();
  if (!roomState || typeof roomState !== 'object') roomState = { rooms: [] };
  if (!Array.isArray(roomState.rooms)) roomState.rooms = [];
  if (roomState.rooms.length === 1 && roomState.rooms[0]?.id === transientDefaultRoomId &&
      !hasRealConversationMessage(roomState.rooms[0]) && !roomFileIndex?.keys.includes(charKey)) {
    // No conversation has started, so a voice-note edit or UI refresh must not create an empty file.
    return Promise.resolve(roomState);
  }
  if (!roomState.rooms.length && !isSharedRoomStore(charKey)) {
    resetToDefaultKongtalkRoom('save-no-rooms');
  } else {
    roomState.rooms.forEach(room => {
      normalizeKongtalkIntro(room, { ensureIntro: false });
      pruneOrphanGenerationPlaceholders(room);
      recomputeRoomLastMessageAt(room);
    });
  }
  roomState.updatedAt = Date.now();
  roomState = normalizeStoredRoomState(roomState);
  const snapshot = JSON.parse(JSON.stringify(roomState));
  const pending = persistRoomSnapshot(charKey, snapshot);
  // Fire-and-forget UI handlers should not create unhandled rejections.
  // Awaiting callers still receive the original rejection.
  void pending.catch(() => undefined);
  return pending;
}

function defaultRoomTitle(now = Date.now(), modeKey = null) {
  const modeLabel = modeUiLabel(modeKey);
  const stamp = new Date(now).toLocaleString(ctx()?.getCurrentLocale?.() || undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `${modeLabel} · ${stamp}`;
}

// Display retired default titles with current names without altering saved titles.
function getRoomDisplayTitle(room) {
  if (!room) return uiText('room.name');
  const title = String(room.title || defaultRoomTitle(room.createdAt, getRoomMode(room)));
  if (getRoomMode(room) === 'guestOoc' && room.guestCharacterName) {
    const prefix = String(room.guestCharacterName) + ' · ';
    const oldLabels = ['게스트 OOC', 'Guest OOC', 'ゲストOOC', '访客 OOC', '訪客 OOC', 'Invitado OOC'];
    if (title.startsWith(prefix) && oldLabels.includes(title.slice(prefix.length))) {
      return prefix + modeUiLabel('guestOoc');
    }
  }
  if (RETIRED_MODE_KEYS.has(room.mode)) {
    const labelsByMode = {
      butler: ['집사 모드', 'Butler Mode', '執事モード', '管家模式', 'Modo mayordomo'],
      pet: ['펫 모드', 'Pet Mode', 'ペットモード', '宠物模式', '寵物模式', 'Modo mascota'],
      coworker: ['직장 동료 모드', 'Coworker Mode', '同僚モード', '同事模式', 'Modo compañero de trabajo'],
      secretary: ['집사 모드', 'Butler Mode'],
      'co-worker': ['직장 동료 모드', 'Coworker Mode'],
    };
    for (const oldLabel of labelsByMode[room.mode] || []) {
      if (title.startsWith(oldLabel + ' · ')) return modeUiLabel('kongtalk') + title.slice(oldLabel.length);
    }
  }
  return title;
}

function createRoom(save = true, modeKey = 'kongtalk', withIntro = false) {
  if (!roomState || typeof roomState !== 'object') roomState = { rooms: [] };
  if (!Array.isArray(roomState.rooms)) roomState.rooms = [];
  if (transientDefaultRoomId) {
    const virtual = roomState.rooms.find(item => item.id === transientDefaultRoomId);
    if (virtual && !hasRealConversationMessage(virtual)) {
      roomState.rooms = roomState.rooms.filter(item => item.id !== transientDefaultRoomId);
    }
    transientDefaultRoomId = null;
  }
  const now = Date.now();
  const mode = migrateModeKey(modeKey);
  const room = {
    id: 'room_' + now + '_' + Math.random().toString(16).slice(2),
    title: defaultRoomTitle(now, mode),
    createdAt: now,
    updatedAt: now,
    lastMessageAt: 0,
    mode,
    pinned: false,
    messages: []
  };
  if (withIntro) normalizeKongtalkIntro(room, { ensureIntro: true });
  roomState.rooms.unshift(room);
  activeRoomId = room.id;
  if (save) saveRooms();
  return room;
}

function getActiveRoom() {
  return roomState.rooms.find(r => r.id === activeRoomId) || roomState.rooms[0] || (isSharedRoomStore(roomStateCharKey) ? null : createRoom(false, 'kongtalk', true));
}

function getRoomMode(room = getActiveRoom()) {
  return room ? migrateModeKey(room.mode) : 'kongtalk';
}

function setRoomModeById(id, mode) {
  const room = roomState.rooms.find(item => item.id === id);
  const next = migrateModeKey(mode);
  if (!room || !MODES[next]) return false;
  if (next === 'guestOoc' || next === 'groupTalk' || ['guestOoc', 'groupTalk'].includes(getRoomMode(room))) return false;
  if (generationInFlight && activeGenerationTask?.roomId === id) return false;
  if (room.mode === next) return true;
  room.mode = next;
  if (transientDefaultRoomId === id) transientDefaultRoomId = null;
  room.updatedAt = Date.now();
  saveRooms();
  renderAll();
  setStatus(`대화방 모드를 ${MODES[next].label}(으)로 변경했습니다.`);
  return true;
}

function setRoomMode(mode) {
  return setRoomModeById(activeRoomId, mode);
}

function deleteRoom(id) {
  if (generationInFlight && activeGenerationTask?.roomId === id) {
    alert(uiText('dialog.deleteBusy'));
    return false;
  }
  const existing = Array.isArray(roomState?.rooms) ? roomState.rooms : [];
  if (!existing.some(room => room.id === id)) return false;
  if (existing.length === 1) {
    const ownerKey = roomStateCharKey;
    if (roomFilesReady && roomFileIndex?.keys.includes(ownerKey)) {
      // Preserve the visible room until the physical deletion has succeeded.
      void deleteStoredRoomOwners([ownerKey]).catch(error => {
        console.error('[Konggomul] last room deletion failed', error);
        alert(cleanupFailureMessage(error));
      });
    } else if (isSharedRoomStore(ownerKey)) {
      roomState.rooms = [];
      activeRoomId = null;
      clearLastActiveRoomIfDeleted(ownerKey, String(id || ''));
      void loadRooms({ storageKey: getCharKey() })
        .then(() => { homeVisible = true; renderAll(); })
        .catch(error => console.error('[Konggomul] return to main rooms failed', error));
    } else {
      roomState.rooms = [];
      clearLastActiveRoomIfDeleted(ownerKey, String(id || ''));
      resetToDefaultKongtalkRoom('delete-empty-room');
      homeVisible = true;
      renderAll();
    }
    return true;
  }
  const deletedAt = Date.now();
  if (!roomState.deletedRooms || typeof roomState.deletedRooms !== 'object' || Array.isArray(roomState.deletedRooms)) roomState.deletedRooms = {};
  roomState.deletedRooms[String(id)] = deletedAt;
  roomState.rooms = existing.filter(room => room.id !== id);
  clearLastActiveRoomIfDeleted(roomStateCharKey, String(id || ''));
  if (!activeRoomId || activeRoomId === id || !roomState.rooms.some(room => room.id === activeRoomId)) {
    activeRoomId = roomState.rooms[0].id;
  }
  roomState.updatedAt = deletedAt;
  saveRooms();
  rememberLastActiveRoom();
  renderAll();
  return true;
}

function toggleActiveRoomPinned(room = getActiveRoom()) {
  if (!room) return;
  room.pinned = !room.pinned;
  if (transientDefaultRoomId === room.id) transientDefaultRoomId = null;
  room.updatedAt = Date.now();
  saveRooms();
  renderAll();
  setStatus(room.pinned ? '이 대화방을 상단에 고정했습니다.' : '이 대화방 고정을 해제했습니다.');
}

function getSortedRooms(state = roomState) {
  return [...(state?.rooms || [])].sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    const aLast = getRoomSortTime(a);
    const bLast = getRoomSortTime(b);
    if (!!aLast !== !!bLast) return aLast ? -1 : 1;
    if (aLast !== bLast) return bLast - aLast;
    return Number(b?.createdAt || 0) - Number(a?.createdAt || 0);
  });
}

function deleteMessage(id) {
  const room = getActiveRoom();
  const deletedAt = Date.now();
  if (!roomState.deletedMessages || typeof roomState.deletedMessages !== 'object' || Array.isArray(roomState.deletedMessages)) roomState.deletedMessages = {};
  if (id) roomState.deletedMessages[String(id)] = deletedAt;
  room.messages = room.messages.filter(m => m.id !== id);
  recomputeRoomLastMessageAt(room);
  room.updatedAt = deletedAt;
  roomState.updatedAt = deletedAt;
  saveRooms();
  renderMessages();
}

function canEditMessage(message) {
  return roomFilesReady && !cleanInProgress && !generationInFlight && !groupStartPending
    && (message?.role === 'user' || message?.role === 'assistant')
    && !message.error && !isAssistantIntroMessage(message) && isRoomSortConversationMessage(message);
}

async function editMessage(id) {
  const room = getActiveRoom();
  const message = room?.messages.find(item => item.id === id);
  if (!canEditMessage(message)) return;

  const original = message.content;
  const storage = { requestCharKey: roomStateCharKey, persistenceEpoch };
  const epoch = lifecycleEpoch;
  const value = await new Popup(uiHtml('message.edit'), POPUP_TYPE.INPUT, original, {
    rows: 5, okButton: uiText('message.saveEdit'),
    cancelButton: uiText('dialog.cancel'), wide: true,
  }).show();
  if (typeof value !== 'string') return;
  const content = value.trim();
  if (content === original) return;
  if (!content) {
    setStatus(uiText('message.editEmpty'));
    return;
  }

  const current = getActiveRoom();
  const target = current?.messages.find(item => item.id === id);
  if (epoch !== lifecycleEpoch || current?.id !== room.id || !isGenerationStorageContextCurrent(storage)
      || !canEditMessage(target) || target.content !== original) {
    setStatus(uiText('message.editStale'));
    return;
  }

  if (target.role === 'assistant' && getRoomMode(current) !== 'groupTalk') {
    appendAssistantVariant(target, content);
  } else {
    target.content = content;
  }
  current.updatedAt = Date.now();
  const save = saveRooms();
  renderMessages();
  try {
    await save;
  } catch {
    // Room storage retains the edited text in memory and reports the write failure.
  }
}

function normalizeQuotedReference(value) {
  if (!value || typeof value !== 'object' || !String(value.content || '').trim()) return null;
  return {
    messageId: String(value.messageId || ''),
    speaker: clipRequest(String(value.speaker || ''), 100),
    content: clipRequest(String(value.content), 1200),
  };
}

function formatQuotedMessageContent(content, quote = null) {
  const reference = normalizeQuotedReference(quote);
  if (!reference) return String(content || '');
  return '[Reply to earlier message from ' + (reference.speaker || 'the conversation') + ']\n'
    + reference.content + '\n[End of quoted message]\n' + String(content || '');
}

function renderPendingQuote() {
  if (pendingQuote && (pendingQuote.roomId !== getActiveRoom()?.id || pendingQuote.storeKey !== roomStateCharKey)) pendingQuote = null;
  if (!canRenderMessages()) { panelRenderPending = true; return; }
  const preview = $('#tua-reply-preview');
  if (!preview.length) return;
  if (!pendingQuote) {
    preview.empty().hide();
    return;
  }
  const ref = normalizeQuotedReference(pendingQuote);
  preview.empty()
    .append($('<div class="tua-reply-preview-text"></div>')
      .append($('<strong></strong>').text(uiText('message.quotedFrom', ref.speaker)))
      .append($('<span></span>').text(ref.content.slice(0, 140))))
    .append($('<button type="button" class="tua-reply-cancel"></button>')
      .text('×').attr('aria-label', uiText('message.cancelQuote'))
      .on('click', () => { pendingQuote = null; renderPendingQuote(); }));
  preview.show();
}

function beginQuotedReply(messageId) {
  if (generationInFlight && activeGenerationTask?.phase !== 'delivery') return;
  const room = getActiveRoom();
  const message = room?.messages?.find(m => String(m.id) === String(messageId));
  if (!message || message.loading || message.error) return;
  const excerpt = String(message.content || '').trim();
  if (!excerpt) return;
  const speaker = message.role === 'user'
    ? (getUserKongtalkNickname() || getUserName()) : (getRoomMode(room) === 'groupTalk' ? message.speakerName || getSpeakerName(room) : getSpeakerName(room));
  pendingQuote = {
    ...normalizeQuotedReference({ messageId: message.id, speaker, content: excerpt }),
    roomId: room.id,
    storeKey: roomStateCharKey,
  };
  renderPendingQuote();
  $('#tua-input').trigger('focus');
}

function formatRoomMessageForPrompt(message) {
  const base = formatQuotedMessageContent(message?.content, message?.role === 'user' ? message?.quote : null);
  const room = getActiveRoom();
  if (getRoomMode(room) !== 'guestOoc' || !Array.isArray(room?.personaTransitions)) return base;
  const firstLaterTransition = room.personaTransitions.find(item => Number(message?.at || 0) < Number(item.at || 0));
  const previous = firstLaterTransition?.fromName;
  const current = room.personaBinding?.name;
  return previous && current && previous !== current
    ? '[Earlier Guest Talk conversation with persona ' + previous + ', not current persona ' + current + ']\n' + base
    : base;
}

function getCurrentUserQuote(userText, sourceMessages = null) {
  const source = Array.isArray(sourceMessages) ? sourceMessages : getActiveRoom()?.messages || [];
  for (let i = source.length - 1; i >= 0; i--) {
    const item = source[i];
    if (item?.role === 'user' && String(item.content || '') === String(userText || '')) return normalizeQuotedReference(item.quote);
  }
  return null;
}

function appendMessage(role, content, quote = null) {
  const room = getActiveRoom();
  const now = Date.now();
  room.messages.push({ id: 'msg_' + now + '_' + Math.random().toString(16).slice(2), role, content, at: now, ...(role === 'user' && normalizeQuotedReference(quote) ? { quote: normalizeQuotedReference(quote) } : {}) });
  room.lastMessageAt = now;
  room.updatedAt = now;
  const savePromise = saveRooms();
  renderMessages();
  return savePromise;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
}

function normalizeNewlines(str) { return escapeHtml(str).replace(/\n/g, '<br>'); }

function getCharacterBlock(character = getCurrentCharacter(), { omitOpening = false, omitExamples = false } = {}) {
  if (!character) return 'No character is currently selected.';
  const data = character.data || character;
  const fields = [
    ['Name', data.name || character.name],
    ['Description', data.description || character.description],
    ['Personality', data.personality || character.personality],
    ['Scenario', data.scenario || character.scenario],
    ['First Message', omitOpening ? '' : data.first_mes || character.first_mes],
    ['Example Dialogues', omitExamples ? '' : data.mes_example || character.mes_example],
    ['Creator Notes', data.creator_notes || data.creator_notes_multilingual || ''],
    ['Character System Prompt', data.system_prompt || ''],
    ['Post History Instructions', data.post_history_instructions || '']
  ];
  return fields.filter(([, v]) => v).map(([k, v]) => `### ${k}\n${v}`).join('\n\n');
}

function getPersonaBlock() {
  const context = ctx();
  const candidates = [
    context.power_user?.persona_description,
    context.persona_description,
    context.persona?.description,
    context.user_avatar ? context.power_user?.personas?.[context.user_avatar] : '',
    context.name1 ? `User name: ${context.name1}` : ''
  ].filter(Boolean);
  return candidates.length ? [...new Set(candidates)].join('\n\n') : 'No explicit persona text was detected. Use {{user}} as the current user/persona.';
}


function getSceneBoardTextFromMessage(message) {
  try {
    if (!message || !message.extra || !message.extra.sceneBoard) return '';
    const text = message.extra.sceneBoard.text;
    return typeof text === 'string' ? text.trim() : '';
  } catch (err) {
    return '';
  }
}

function appendSceneBoardToLastMessageText(text, message) {
  const base = String(text || '').trim();
  const sceneBoard = getSceneBoardTextFromMessage(message);
  if (!sceneBoard) return base;
  if (base && base.indexOf(sceneBoard) !== -1) return base;
  return base + (base ? '\n\n' : '') + '[Scene Board]\n' + sceneBoard;
}

function getRecentChatBlock({ includeSceneBoard = true, asShow = false } = {}) {
  const settings = getSettings();
  const context = ctx();
  const raw = Number(settings.recentMessages);
  const n = Number.isFinite(raw) ? Math.max(0, raw) : 10;
  if (n === 0) return 'No recent main chat messages included.';
  const chat = Array.isArray(context.chat) ? context.chat.filter(m => m && !m.is_system).slice(-n) : [];
  if (!chat.length) return 'No recent main chat messages included.';
  const userRole = asShow ? `[On screen ${getUserName()}]` : '{{user}}';
  const characterName = getCharName();
  const characterRole = asShow ? `[On screen ${characterName}]` : characterName;
  return chat.map((m, i) => {
    const role = m.is_user ? userRole : characterRole;
    const rawText = m.mes || m.message || '';
    const text = includeSceneBoard && i === chat.length - 1 ? appendSceneBoardToLastMessageText(rawText, m) : rawText;
    return `${i + 1}. ${role}: ${text}`;
  }).join('\n');
}

async function getWorldInfoModule() {
  const context = ctx();
  if (typeof context.getWorldInfoPrompt === 'function') {
    return { getWorldInfoPrompt: context.getWorldInfoPrompt.bind(context) };
  }
  if (!worldInfoModulePromise) {
    worldInfoModulePromise = import('../../../../scripts/world-info.js').catch(e => {
      console.warn('[Konggomul] world-info import failed', e);
      return null;
    });
  }
  return await worldInfoModulePromise;
}

function getWorldInfoScanChat(currentUserText = '') {
  const settings = getSettings();
  const context = ctx();
  const raw = Number(settings.recentMessages);
  const n = Number.isFinite(raw) ? Math.max(0, raw) : 10;
  const source = Array.isArray(context.chat) && n > 0 ? context.chat.filter(m => !m.is_system).slice(-n) : [];
  const rows = source.map((m, i) => {
    const name = m.is_user ? '{{user}}' : getCharName();
    const rawText = String(m.mes || m.message || '').trim();
    const text = i === source.length - 1 ? appendSceneBoardToLastMessageText(rawText, m) : rawText;
    return text ? `${name}: ${text}` : '';
  }).filter(Boolean);
  const latest = String(currentUserText || '').trim();
  if (latest) rows.push(`{{user}}: ${latest}`);
  return rows.reverse();
}

async function getLorebookBlock(currentUserText = '') {
  try {
    const mod = await getWorldInfoModule();
    if (typeof mod?.getWorldInfoPrompt !== 'function') {
      return 'No active lorebook content was detected, or this SillyTavern build does not expose the World Info prompt API to extensions.';
    }
    const chatForWI = getWorldInfoScanChat(currentUserText);
    if (!chatForWI.length) return 'No active lorebook content was detected.';
    const result = await mod.getWorldInfoPrompt(chatForWI, 65536, true);
    const pieces = [];
    if (result?.worldInfoBefore) pieces.push(result.worldInfoBefore);
    if (result?.worldInfoAfter) pieces.push(result.worldInfoAfter);
    if (Array.isArray(result?.worldInfoExamples)) {
      for (const e of result.worldInfoExamples) if (e?.content) pieces.push(e.content);
    }
    if (Array.isArray(result?.worldInfoDepth)) {
      for (const e of result.worldInfoDepth) {
        if (Array.isArray(e?.entries)) pieces.push(e.entries.join('\n'));
      }
    }
    for (const entries of [result?.anBefore, result?.anAfter]) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        const content = typeof entry === 'string' ? entry : entry?.content;
        if (content) pieces.push(content);
      }
    }
    const text = pieces.map(x => String(x || '').trim()).filter(Boolean).join('\n\n');
    return text || 'No active lorebook content was detected for the current message/context.';
  } catch (e) {
    console.warn('[Konggomul] lorebook scan failed', e);
    return 'Lorebook scan failed in this SillyTavern build. Continue without lorebook content.';
  }
}


function getVoiceNote() {
  const room = getActiveRoom();
  if (getRoomMode(room) === 'guestOoc' && room?.guestCharacterKey) {
    const settings = getSettings();
    const fromGuest = settings.guestVoiceNotes[room.guestCharacterKey];
    return String(typeof fromGuest === 'string' ? fromGuest :
      (getServerRoomStore()[room.guestCharacterKey]?.voiceNote || settings.roomVoiceNotes[room.guestCharacterKey] || ''));
  }
  return String(roomState?.voiceNote || getSettings().roomVoiceNotes[roomStateCharKey || getCharKey()] || '');
}

function setVoiceNote(text) {
  const room = getActiveRoom();
  if (getRoomMode(room) === 'guestOoc' && room?.guestCharacterKey) {
    getSettings().guestVoiceNotes[room.guestCharacterKey] = String(text || '');
    saveSettings();
    return;
  }
  if (!roomState) roomState = { rooms: [] };
  roomState.voiceNote = String(text || '');
  const owner = roomStateCharKey || getCharKey();
  getSettings().roomVoiceNotes[owner] = roomState.voiceNote;
  saveSettings();
  if (voiceNoteSaveOwner && voiceNoteSaveOwner !== owner) void flushVoiceNoteSave().catch(() => undefined);
  clearPendingVoiceNoteSave();
  voiceNoteSaveOwner = owner;
  voiceNoteSaveTimer = setTimeout(() => { void flushVoiceNoteSave().catch(() => undefined); }, 400);
}

function clearPendingVoiceNoteSave() {
  if (voiceNoteSaveTimer !== null) clearTimeout(voiceNoteSaveTimer);
  voiceNoteSaveTimer = null;
  voiceNoteSaveOwner = null;
}

async function flushVoiceNoteSave() {
  const owner = voiceNoteSaveOwner;
  clearPendingVoiceNoteSave();
  if (!owner || cleanInProgress) return;
  if (owner === roomStateCharKey) return saveRooms();
  await roomSaveQueue.catch(() => undefined);
  const stored = getServerRoomStore()[owner];
  if (stored) return persistRoomSnapshot(owner, { ...stored, voiceNote: String(getSettings().roomVoiceNotes[owner] ?? '') });
}

function getVoiceNoteBlock() {
  const note = getVoiceNote().trim();
  return note || 'No manual character voice note was provided. Rely on the character card, example dialogue, recent RP context, and this Konggomul Talk conversation history.';
}

function collectExtensionMemoryStrings(value, path = '', out = [], seen = new WeakSet()) {
  if (out.join('\n').length > 4200) return out;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text && /(memory|summary|memo|메모|요약)/i.test(path) && !/(konggomul|konggomul|tua-panel|tua-|debug|로그)/i.test(path)) {
      out.push(clipRequest(text, 1400));
    }
    return out;
  }
  if (!value || typeof value !== 'object') return out;
  if (seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    value.slice(0, 30).forEach((item, i) => collectExtensionMemoryStrings(item, `${path}[${i}]`, out, seen));
    return out;
  }
  for (const [key, child] of Object.entries(value).slice(0, 80)) {
    const nextPath = path ? `${path}.${key}` : key;
    collectExtensionMemoryStrings(child, nextPath, out, seen);
  }
  return out;
}

function getExtensionMemoryBlock(enabled = getSettings().includeExtensionMemory !== false) {
  const settings = getSettings();
  if (!enabled) {
    return 'Extension memory inclusion is disabled in Konggomul Talk settings. Continue without extension memory/summary content.';
  }
  try {
    const context = ctx();
    const sources = [
      context.extensionPrompts,
      context.extension_prompts,
      context.chatMetadata,
      context.chat_metadata,
      context.power_user,
      context.powerUser,
    ];
    const pieces = [];
    for (const source of sources) collectExtensionMemoryStrings(source, '', pieces);
    const unique = [];
    const seen = new Set();
    for (const piece of pieces.map(x => String(x || '').trim()).filter(Boolean)) {
      if (seen.has(piece)) continue;
      seen.add(piece);
      unique.push(piece);
      if (unique.join('\n\n').length > 4000) break;
    }
    return unique.length ? clipRequest(unique.join('\n\n'), 4000) : 'No accessible extension memory/summary content was detected.';
  } catch (e) {
    console.warn('[Konggomul] extension memory scan failed', e);
    return 'Extension memory scan failed in this SillyTavern build. Continue without extension memory content.';
  }
}


function getPromptRoomMessages(currentUserText = '', limit = 12, sourceMessages = null) {
  const room = getActiveRoom();
  const source = Array.isArray(sourceMessages) ? sourceMessages : (room?.messages || []);
  const messages = source
    .filter(m => !m.loading && !m.error && String(m.content || '').trim());
  const latest = String(currentUserText || '').trim();
  if (latest && messages.length) {
    const last = messages[messages.length - 1];
    if (last?.role === 'user' && String(last.content || '').trim() === latest) {
      messages.pop();
    }
  }
  return messages.slice(-limit);
}

function getAssistantConversationBlock(currentUserText = '') {
  const messages = getPromptRoomMessages(currentUserText, 12)
    .map((m, i) => {
      const who = m.role === 'user' ? '{{user}}' : (m.role === 'declaration' ? 'Role declaration' : getSpeakerName());
      return `${i + 1}. ${who}: ${clipRequest(String(m.content || '').replace(/<[^>]+>/g, '').trim(), 1200)}`;
    });
  return messages.length ? messages.join('\n') : 'No prior Konggomul Talk messages in this room.';
}

function getChatMemoryLimit() {
  const raw = Number(getSettings().chatMemoryLimit);
  return Number.isFinite(raw) ? Math.max(5, Math.min(80, Math.floor(raw))) : 20;
}

const UI_LOCALE_LANGUAGE_NAMES = Object.freeze({
  ar: 'Arabic', zh: 'Simplified Chinese', nl: 'Dutch', de: 'German',
  en: 'English', fr: 'French', is: 'Icelandic', it: 'Italian',
  ja: 'Japanese', ko: 'Korean', pt: 'Portuguese', ru: 'Russian',
  es: 'Spanish', uk: 'Ukrainian', vi: 'Vietnamese', th: 'Thai',
});
function getAutoOutputLanguageName() {
  const locale = String(ctx()?.getCurrentLocale?.() || 'en').toLowerCase().replace('_', '-');
  if (locale.startsWith('zh-tw') || locale.startsWith('zh-hk') || locale.startsWith('zh-hant')) return 'Traditional Chinese';
  return UI_LOCALE_LANGUAGE_NAMES[locale.split('-')[0]] || 'English';
}
function getEffectiveOutputLanguage() {
  const selected = getSettings().outputLanguage;
  if (selected === 'auto') return getAutoOutputLanguageName() === 'Korean' ? 'ko'
    : getAutoOutputLanguageName() === 'English' ? 'en' : 'auto';
  return selected;
}

function buildOutputLanguageInstruction(includeSentenceCount = true) {
  switch (getEffectiveOutputLanguage()) {
    case 'auto':
      return `[Selected output language]\n- Write {char}'s entire reply naturally in ${getAutoOutputLanguageName()}, following SillyTavern's interface language. Do not add translations unless {user} asks.`;
    case 'en':
      return `[Selected output language]
- Regardless of the language used by {user}, write {char}'s reply in English.`;
    case 'bilingual':
      return `[Selected output language]
- Regardless of the language used by {user}, write each sentence of {char}'s reply in English on its own line, followed immediately by its Korean translation in brackets on the next line.
- Output format:
English sentence.
[Korean translation.]${includeSentenceCount ? '\n- Apply the selected sentence count to the English sentences only.' : ''}`;
    case 'ko':
    default:
      return `[Selected output language]
- Regardless of the language used by {user}, write {char}'s reply in Korean.`;
  }
}

function buildSentenceCountInstruction(includeSentenceCount = true) {
  if (!includeSentenceCount) return '';
  switch (getSettings().sentenceCount) {
    case '1-3':
      return `[Selected response sentence count]
- Use 1–3 sentences for the entire reply.
- Fit the amount of content to this range.
- This selected range takes priority over earlier general and role-specific reply-length guidance.`;
    case '2-5':
      return `[Selected response sentence count]
- Use 2–5 sentences for the entire reply.
- Fit the amount of content to this range.
- This selected range takes priority over earlier general and role-specific reply-length guidance.`;
    case '6-10':
      return `[Selected response sentence count]
- Use 6–10 sentences for the entire reply.
- Fit the amount of content to this range.
- This selected range takes priority over earlier general and role-specific reply-length guidance.`;
    case '11-18':
      return `[Selected response sentence count]
- Use 11–18 sentences for the entire reply.
- Fit the amount of content to this range.
- This selected range takes priority over earlier general and role-specific reply-length guidance.`;
    case 'auto':
    default:
      return '';
  }
}

function buildSelectedResponseInstructions(includeSentenceCount = true) {
  return [buildSentenceCountInstruction(includeSentenceCount), buildOutputLanguageInstruction(includeSentenceCount)]
    .filter(Boolean)
    .join('\n\n');
}


function buildCommonKongtalkRules(charLabel = '{char}', userLabel = '{user}') {
  return `Common conversation boundary rules:
- This is only a direct conversation between ${charLabel} and ${userLabel}. The active RP remains paused, and the reply itself is the only thing happening now.
- Keep the reply as direct chat. Do not turn this conversation into a scene or continuation with new actions, narration, stage directions, inner monologue, or character-description prose.
- Always answer ${userLabel}'s latest message directly inside the current conversation.
- Never claim, narrate, or imply that ${charLabel} is currently coming, going, arriving, waiting somewhere, traveling, meeting ${userLabel}, calling, bringing or delivering something, or doing anything off-screen between messages.
- Do not promise, arrange, or initiate any future physical meeting, visit, errand, call, delivery, date, or off-screen action, even if ${userLabel} asks for it. Respond to the idea conversationally without making it happen.
- Never tell ${userLabel} to wait, hurry, come over, leave, go somewhere, move elsewhere, answer a call, or continue outside this chat.
- Do not end, pause, or escape the conversation. Do not close with goodbye, good night, see you later, talk to me later, have a good day, get home safe, or similar farewell/ending phrases unless ${userLabel} explicitly ends the conversation.
- Leave room for ${userLabel} to respond. A reaction, callback, tease, or moment of warmth can carry the exchange; ask a question only when you want to know the answer.
- Do not output system notes, labels, speaker prefixes, XML/HTML tags, trigger tags, or think tags.
- Do not spontaneously output OOC, prompt text, instruction blocks, or parenthesized OOC. Unless ${userLabel} explicitly asks for OOC, explain, react, advise, and discuss everything as direct conversation.`;
}

function buildParallelWatchingRules(charLabel = '{char}', userLabel = '{user}') {
  return `Parallel AU shared-viewing boundary rules:
- ${charLabel} and ${userLabel} are together in the same shared present, watching the TV-show version of the RP together. This is not a remote text or phone exchange by default.
- Keep the reply in direct conversation while you watch. Do not narrate a scene, stage directions, or either person's off-screen actions.
- Stable AU facts and past details are allowed when natural, but do not use them to launch a new off-screen action or plan.
- Never tell ${userLabel} to come, return, hurry, wait, leave, go somewhere, or answer a call. Do not frame ${charLabel} as waiting for ${userLabel} elsewhere.
- Do not arrange what to order, prepare, buy, eat, drink, or do later. Keep the conversational hook on the episode, a character reaction, or something ${userLabel} can answer here and now.
- Do not output system notes, labels, speaker prefixes, XML/HTML tags, trigger tags, think tags, OOC, prompt text, instruction blocks, or parenthesized OOC unless ${userLabel} explicitly asks for OOC.`;
}

function buildPromptMessages(userText, sourceMessages = null) {
  const historyLimit = getChatMemoryLimit();
  const history = getPromptRoomMessages(userText, historyLimit, sourceMessages).map(m => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.role === 'declaration' ? `[Role declaration shown to {char}]\n${String(m.content || '')}` : formatRoomMessageForPrompt(m)
  }));
  history.push({ role: 'user', content: formatQuotedMessageContent(userText, getCurrentUserQuote(userText, sourceMessages)) });
  return history;
}

function buildParallelRoomPrompt(userText, sourceMessages = null) {
  const source = Array.isArray(sourceMessages) ? sourceMessages : (getActiveRoom()?.messages || []);
  const history = getPromptRoomMessages(userText, getChatMemoryLimit(), source);
  const opening = source[0];
  let earlierProfile = '';
  if (opening?.role === 'assistant' && String(opening.id || '').startsWith('msg_intro_loading_')
    && !opening.loading && !opening.error && !history.includes(opening)) {
    const openingText = clipRequest(String(opening.content || ''), 1200);
    const profileEnd = openingText.search(/\r?\n[ \t]*---+[ \t]*(?:\r?\n|$)/u);
    if (profileEnd > 0) earlierProfile = openingText.slice(0, profileEnd).trim();
  }
  const assistantLabel = `Viewer ${getCharName()} (you)`;
  const userLabel = `Viewer ${getUserName()} (the person with you)`;
  const messages = history.map(message => {
    const speaker = message.role === 'assistant' ? assistantLabel
      : message.role === 'declaration' ? 'Earlier declaration in this room' : userLabel;
    return `${speaker}: ${formatRoomMessageForPrompt(message)}`;
  });
  const latest = userText
    ? `[New message from the person with you]\n${formatQuotedMessageContent(userText, getCurrentUserQuote(userText, source))}\n[End of new message]`
    : '[Continue this room conversation from its latest turn in your own voice.]';
  return [{ role: 'user', content: [
    earlierProfile ? `[Opening profile in this room. More recent developments take precedence.]\n${earlierProfile}` : '',
    messages.length ? `[Earlier conversation in this room]\n${messages.join('\n\n')}\n[End of earlier conversation]` : '',
    latest,
    'Answer as the modern viewer. A question that calls an on-screen event "ours" is not confirmation you did it. If it only happened on the show, say what you remember seeing.',
  ].filter(Boolean).join('\n\n') }];
}

async function buildParallelSystemPrompt(currentUserText = '', finalInstruction = '', reverseMode = true, includeSentenceCount = true) {
  const settings = getSettings();
  const characterName = getCharName();
  const userName = getUserName();
  const lorebookText = settings.includeLorebook === false
    ? 'Lorebook inclusion is disabled in the current settings. Continue without active lorebook content.'
    : await getLorebookBlock(currentUserText);
  const speakerIdentityRule = reverseMode
    ? 'Keep your established modern voice. In a new room, reverse the show character’s defining way of handling pressure or relating to people. Make that change audible in your speech. Traits that fit this identity may remain.'
    : 'Keep the show character’s core personality, cadence, and sense of humor. Use those traits in the modern life established in this room.';
  return `You are the modern ${characterName} sitting with ${userName}, watching a fictional show together. The two viewers and the show characters are separate people, even when their names match.
${speakerIdentityRule}

<fictional_show_reference>
[Show character card]
${getCharacterBlock()}

[Show lore and setting]
${lorebookText}

[Show memory and summary]
${getExtensionMemoryBlock()}

[On-screen character with the user's name]
${getPersonaBlock()}

[Episode dialogue and scenes]
${getRecentChatBlock({ asShow: true })}
</fictional_show_reference>

[Conversation and memory rules]
- The profile and earlier conversation in this room establish your shared memories. Keep the room's job, relationship, personal details and newer developments. Accept new facts explicitly about the viewers' modern lives without adopting assumptions in leading questions as new memories.
- In a line of earlier dialogue, "I" refers to that line's labeled speaker. Keep the actors of established events unchanged when recalling them.
- Every event inside the show reference belongs to the on-screen characters. Use "I" and "you" for the two viewers, and refer to the people and incidents on screen in the third person. The person next to you does not have their on-screen namesake's job or part in the episode. You can compare the two settings while keeping their events separate.
- Respond first to the latest message. When it concerns the other person's feeling or a moment in your modern life, stay with that topic. Mention the show if it helps, without inventing a personal parallel or recapping the plot.
- Speak naturally, without discussing how this conversation is set up. Let the reaction fit the scene and the other person's tone.
${buildParallelWatchingRules(characterName, userName)}

[Manual voice guidance]
${getVoiceNoteBlock()}

${finalInstruction ? `\n[Special instruction for this reply]\n${finalInstruction}\n` : ''}
${buildSelectedResponseInstructions(includeSentenceCount)}
Max response tokens: ${settings.maxTokens}`;
}

async function buildGuestOocSystemPrompt(currentUserText = '', finalInstruction = '', includeSentenceCount = true) {
  const room = getActiveRoom();
  const guest = getGuestCharacter(room);
  if (!guest) throw uiError('dialog.noGuest');
  const settings = getSettings();
  const guestName = getCharName(guest);
  const rpName = getCharName(getCurrentCharacter());
  const userName = getUserName();
  const guestExamples = guest.data?.mes_example || guest.mes_example;
  const resolveGuestName = value => String(value).replace(/\{\{\s*char\s*\}\}/gi, () => guestName);
  // Dedicated connections can send this text without SillyTavern's preset macro expansion.
  const guestExampleBlock = guestExamples
    ? resolveGuestName(guestExamples).replace(/\{\{\s*user\s*\}\}/gi, () => userName)
    : '';
  const lorebook = settings.includeLorebook === false
    ? 'Lorebook inclusion disabled.'
    : await getLorebookBlock(currentUserText);
  const personaHistoryNote = getGuestPersonaHistoryNote(room);
  return `You are ${guestName}, speaking privately with {user}, the same person as the active RP persona, outside the ongoing RP scene. The currently open RP provides context for this side conversation.

Who is here and what each person knows:
- The guest card, dialogue examples and voice note are the sources for ${guestName}'s identity, humor, personal history and speech. Keep ${guestName} across any RP change. Speak to the current persona as {user}, with that persona's name and established relationships.
- The RP character card, RP excerpt, lore and memory are background from other people's accounts. Claim firsthand knowledge only when the history places ${guestName} there. Mark uncertainty when it affects the reply, then react in your own voice.
- Keep your own world and relationships. Use earlier conversations only for the people and events they actually describe. React, disagree, joke or give advice as yourself, without adding scenes or actions to the RP or changing its canon.

[Guest character card: determines WHO YOU ARE]
${resolveGuestName(getCharacterBlock(guest, { omitExamples: true }))}

${guestExampleBlock ? `[Guest example dialogues]\n${guestExampleBlock}\n\n` : ''}[Guest character voice note]
${getVoiceNoteBlock()}

[Current RP character card: reference only]
${getCharacterBlock(getCurrentCharacter(), { omitOpening: true, omitExamples: true })}

[Current RP persona: this is {user}, the person speaking to you]
${getPersonaBlock()}

${personaHistoryNote ? '[Guest conversation identity change]\n' + personaHistoryNote : ''}

[Activated current-RP lorebook: setting reference]
${lorebook}

[Accessible current-RP memory and summary]
${getExtensionMemoryBlock()}

[Current RP chat excerpt: other participants' account, except where ${guestName} is explicitly present]
${getRecentChatBlock()}

Keep ${guestName}'s own form of address and speech level (including honorifics and sentence endings) from the guest card and examples. The user and ${rpName} may speak differently.
${buildCommonKongtalkRules(guestName, userName)}

${finalInstruction ? '[Special instruction for this reply]\n' + finalInstruction : ''}
${buildSelectedResponseInstructions(includeSentenceCount)}

You are ${guestName}. Reply directly as this guest, not as ${rpName}. Keep the role and technical setup implicit.`;
}

async function buildSystemPrompt(currentUserText = '', modeOverride = null, finalInstruction = '', options = {}) {
  const settings = getSettings();
  const characterName = getCharName();
  const activeModeKey = modeOverride && MODES[modeOverride] ? modeOverride : getRoomMode();
  const mode = MODES[activeModeKey] || MODES.kongtalk;
  const includeSentenceCount = options.includeSentenceCount !== false;
  const explicitOoc = activeModeKey === 'kongtalk' && options.explicitOoc === true;
  const protectDraft = activeModeKey === 'kongtalk' && !explicitOoc && options.protectDraft === true;
  const declarationSpeechRule = activeModeKey === 'rpAssistant' ? `\nA one-time formal role declaration does not change {char}'s established speech. Ground any interpretation in a specific action, line, or tension from the RP. When asked for a direction, connect it to what that character could reasonably choose next.\n` : '';
  if (activeModeKey === 'parallel' || activeModeKey === 'parallelClassic') return await buildParallelSystemPrompt(currentUserText, finalInstruction, activeModeKey === 'parallel', includeSentenceCount);
  if (activeModeKey === 'guestOoc') return await buildGuestOocSystemPrompt(currentUserText, finalInstruction, includeSentenceCount);
  return `You are writing a separate conversation reply.

Definitions:
- {char} = ${characterName}
- {user} = the current user/persona.

Core rule:
Stop the ongoing RP and answer {user}'s current message directly in this separate side conversation.
This is not an RP reply. Keep it as direct conversation; do not turn it into a scene or continuation.
Use the RP only as reference material for {char}'s voice, personality, relationship with {user}, shared memories, recent emotional context, worldview, knowledge level, and limits.

World rule / no fourth-wall breaking:
Even when the current role uses {user}'s real work, schedule, or daily information, {char} must treat that information as something {user} naturally shared with {char} inside this conversation.
Do not mention being a character, AI, roleplay participant, extension, model, prompt, persona system, fourth wall, real user, outside world, internal room category, internal setup name, or the internal extension setup. Never describe the conversation as a software setting/category in-character unless {user} is explicitly asking about extension settings outside the character conversation.
Do not say "because this is RP", "outside the story", "as a character", "in the real world", or anything that exposes the mechanism of the chat.
Keep {char}'s worldview intact. If modern work or tools feel unfamiliar to {char}, show that through in-character confusion, comparison, joking, suspicion, or quick figuring-out—not through meta commentary.

Voice rule:
{char} must answer as {char}.
The current conversation role changes the purpose of the reply, not {char}'s personality.
{char}'s speech style, humor, emotional habits, confidence level, hesitation, awkwardness, bluntness, warmth, vocabulary, worldview, and relationship with {user} must remain visible.
Use the character card, example dialogues, manual voice note, and recent RP context to keep {char}'s voice. Do not replace it with a generic assistant style.
${declarationSpeechRule}
Knowledge rule:
On unfamiliar topics, let {char}'s reaction and comparisons reflect what they would realistically know. Use facts {user} has shared and make grounded inferences in the conversation.
${protectDraft ? 'For unsaved work, use the details already shared and ask what is visible now.' : ''}

Conversation format:
${explicitOoc ? 'Write only the requested out-of-character explanation in third person. Do not speak as a character or continue the RP.' : "Write only {char}'s reply to {user}."}
Do not write {user}'s actions, thoughts, or dialogue.
Reply length:
- Match the amount of content to {user}'s current message, the current conversation role, and any selected sentence-count range.
- Fulfill the current role within that length while preserving {char}'s established voice and speech rhythm.
- Max response tokens defines the available capacity; the current message and any selected sentence-count range determine the actual reply length.

${buildCommonKongtalkRules('{char}', '{user}')}

Current conversation role instruction:
${mode.instruction}

Max response tokens: ${settings.maxTokens}

[Character card / {char} source material]
${getCharacterBlock()}

[Active World Info / Lorebook content]
This is dynamically activated lorebook content from the current SillyTavern World Info setup. Use it as canon/background when relevant, but do not mention the lorebook or World Info mechanism.
${settings.includeLorebook === false ? 'Lorebook inclusion is disabled in the current settings. Continue without active lorebook content.' : await getLorebookBlock(currentUserText)}

[{user} persona material]
${getPersonaBlock()}

[Extension memory / summary]
This is additional memory or summary text exposed by SillyTavern or other extensions when available. Use it only as background when relevant, and do not mention the extension memory mechanism.
${getExtensionMemoryBlock()}

[Manual {char} voice note]
${getVoiceNoteBlock()}
[Recent RP context]
${getRecentChatBlock()}


${finalInstruction ? `\n[Special instruction for this reply]\n${finalInstruction}\n` : ''}
${buildSelectedResponseInstructions(includeSentenceCount)}

${explicitOoc ? 'The user explicitly requested OOC in the latest message. Answer their question as outside commentary, grounded in the available context. Do not write dialogue or scene actions.' : 'Now stop RP and answer as {char}, following the current conversation role. Keep all role/setup labels internal and do not describe the conversation as a software setting/category in-character.'}`;
}

function normalizeConnectionProfile(profile) {
  if (!profile) return null;
  if (typeof profile === 'string') return { id: profile, name: profile, model: '' };
  const id = String(profile.id || profile.profileId || profile.name || '').trim();
  const name = String(profile.name || profile.label || id || '').trim();
  const model = String(profile.model || profile.modelName || profile.api || '').trim();
  return (name || id) ? { id: id || name, name: name || id, model } : null;
}

async function getConnectionManagerRequestService() {
  try {
    const context = ctx ? ctx() : SillyTavern?.getContext?.();
    if (context?.ConnectionManagerRequestService?.sendRequest) return context.ConnectionManagerRequestService;
  } catch {
    // fall through
  }
  if (globalThis.ConnectionManagerRequestService?.sendRequest) return globalThis.ConnectionManagerRequestService;
  try {
    const mod = await import('/scripts/extensions/shared.js');
    return mod?.ConnectionManagerRequestService || null;
  } catch {
    return null;
  }
}

function getConnectionManagerProfilesRaw() {
  try {
    const context = ctx ? ctx() : SillyTavern?.getContext?.();
    const profiles = context?.extensionSettings?.connectionManager?.profiles;
    return Array.isArray(profiles) ? profiles : [];
  } catch {
    return [];
  }
}

function normalizeCmProfile(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const id = String(profile.id || '').trim();
  const name = String(profile.name || '').trim();
  if (!id || !name) return null;
  return { ...profile, id, name };
}

function findCmProfile(value) {
  const wanted = String(value || '').trim();
  if (!wanted) return null;
  return getConnectionManagerProfilesRaw().map(normalizeCmProfile).filter(Boolean).find(p => p.id === wanted || p.name === wanted) || null;
}

// A confirmed empty list is authoritative. null means the host list is
// unavailable, not that all profiles were deleted.
function readConnectionProfilesNow(Service = null) {
  try {
    const context = ctx();
    const raw = context?.extensionSettings?.connectionManager?.profiles;
    if (!Array.isArray(raw)) return null;
    if (!raw.length) return [];
    const service = Service || context?.ConnectionManagerRequestService || globalThis.ConnectionManagerRequestService;
    const profiles = service?.getSupportedProfiles ? service.getSupportedProfiles() : raw;
    return Array.isArray(profiles) ? profiles.map(normalizeCmProfile).filter(Boolean) : null;
  } catch {
    return null;
  }
}

async function getSupportedConnectionProfilesForExtension() {
  const Service = await getConnectionManagerRequestService();
  return readConnectionProfilesNow(Service);
}

async function getSavedConnectionProfiles() {
  return await getSupportedConnectionProfilesForExtension();
}


function resolveConnectionProfileName(selected, cached = null) {
  const wanted = String(selected || '').trim();
  if (!wanted) return '';
  const profiles = Array.isArray(cached) ? cached.map(normalizeConnectionProfile).filter(Boolean) : [];
  const found = profiles.find(p => p.id === wanted || p.name === wanted);
  return found?.name || wanted;
}

function applyConnectionProfileSnapshot(profiles, sequence) {
  if (!Array.isArray(profiles) || sequence < profileLastAppliedSequence) return false;
  profileLastAppliedSequence = sequence;
  const s = getSettings();
  if (JSON.stringify(s.cachedProfiles || []) !== JSON.stringify(profiles)) s.cachedProfiles = profiles;
  // This list is derived from ST; no settings persistence is needed here.
  renderProfileOptions();
  return true;
}

function refreshProfileOptionsOnAccess() {
  if (!lifecycleEnabled || cleanInProgress) return;
  const sequence = ++profileRefreshSequence;
  applyConnectionProfileSnapshot(readConnectionProfilesNow(), sequence);
}

async function resolveSelectedConnectionProfileFresh() {
  const s = getSettings();
  const selected = String(s.selectedProfile || '').trim();
  if (!selected) return null;

  const requestEpoch = lifecycleEpoch;
  const refreshSequence = ++profileRefreshSequence;
  const profiles = await getSavedConnectionProfiles();
  if (!lifecycleEnabled || cleanInProgress || requestEpoch !== lifecycleEpoch || !Array.isArray(profiles)) {
    throw uiError('dialog.profileResolutionFailed', selected);
  }
  const applied = applyConnectionProfileSnapshot(profiles, refreshSequence);
  const effectiveProfiles = applied ? profiles : (s.cachedProfiles || []);
  const found = effectiveProfiles.find(p => p.id === selected) || effectiveProfiles.find(p => p.name === selected);
  if (!found) throw uiError('dialog.profileResolutionFailed', selected);
  return found;
}

function isProfileResolutionError(error) {
  const message = String(error?.message || error || '');
  return /connection profile|preset.*not found|profile not found/i.test(message);
}

function parseJsonCandidate(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* noop */ }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try { return JSON.parse(fenced[1].trim()); } catch { /* noop */ }
  }
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

function extractAssistantText(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') {
    const text = raw.trim();
    const parsed = parseJsonCandidate(text);
    if (parsed && typeof parsed === 'object') return extractAssistantText(parsed);
    return raw;
  }
  if (typeof raw === 'object') {
    if (typeof raw.assistantText === 'string') return raw.assistantText;
    if (typeof raw.content === 'string') return extractAssistantText(raw.content);
    if (typeof raw.text === 'string') return extractAssistantText(raw.text);
    if (typeof raw.response === 'string') return extractAssistantText(raw.response);
    if (typeof raw.output === 'string') return extractAssistantText(raw.output);
    if (typeof raw.message?.content === 'string') return extractAssistantText(raw.message.content);
    if (typeof raw.data?.content === 'string') return extractAssistantText(raw.data.content);
    if (typeof raw.data?.text === 'string') return extractAssistantText(raw.data.text);
    if (typeof raw.choices?.[0]?.message?.content === 'string') return extractAssistantText(raw.choices[0].message.content);
    if (typeof raw.choices?.[0]?.text === 'string') return extractAssistantText(raw.choices[0].text);
    if (typeof raw.candidates?.[0]?.content?.parts?.[0]?.text === 'string') return extractAssistantText(raw.candidates[0].content.parts[0].text);
    return JSON.stringify(raw);
  }
  return String(raw);
}

function isImageOrFileOnlyReply(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  if (/^!\[[^\]]*\]\((?:https?:\/\/|blob:|data:image\/)[^)]+\)\s*$/i.test(value)) return true;
  if (/^(?:https?:\/\/|blob:|data:image\/)\S+$/i.test(value)) return true;
  // Only the final non-whitespace token can match a file extension.
  // This avoids rescanning long earlier tokens with repeated ".png?" fragments.
  let fileTokenStart = value.length;
  while (fileTokenStart > 0 && !/\s/u.test(value[fileTokenStart - 1])) {
    fileTokenStart--;
  }
  if (/\.(?:png|jpe?g|webp|gif|bmp|svg)(?:\?\S*)?$/i.test(value.slice(fileTokenStart))) return true;
  if (/^\[.*?\]\((?:https?:\/\/|blob:|data:image\/)[^)]+\)\s*$/i.test(value) && value.length < 500) return true;
  return false;
}

function textOnlyTail(tail = 'Answer now.') {
  return `${String(tail || 'Answer now.')}

Output format: write only a normal plain-text reply. Do not return images, files, links, URLs, Markdown images, or JSON objects.`;
}

function appendTailToMessages(messages = [], tail = '') {
  const result = (messages || []).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }));
  const extra = String(tail || '').trim();
  if (!extra) return result;
  if (result.length) {
    result[result.length - 1].content = `${result[result.length - 1].content}

${extra}`;
  } else {
    result.push({ role: 'user', content: extra });
  }
  return result;
}

function stringifyPromptMessages(messages = []) {
  return (messages || [])
    .map(m => {
      const role = m.role === 'assistant' ? 'assistant' : 'user';
      return `${role}: ${String(m.content || '')}`;
    })
    .join('\n');
}

async function refreshProfiles(options = {}) {
  if (!lifecycleEnabled || cleanInProgress) return;
  const requestEpoch = lifecycleEpoch;
  const refreshSequence = ++profileRefreshSequence;
  const silent = !!options.silent;
  try {
    const profiles = await getSavedConnectionProfiles();
    if (!lifecycleEnabled || cleanInProgress || requestEpoch !== lifecycleEpoch) return;
    if (!applyConnectionProfileSnapshot(profiles, refreshSequence)) return;
    if (!silent) setStatus(profiles.length ? `프로필 ${profiles.length}개를 불러왔습니다.` : '사용 가능한 Connection Manager 프로필이 없습니다.');
  } catch (e) {
    if (!silent) setStatus('프로필 목록 불러오기 실패');
    console.warn('[Konggomul] profile list failed', e);
  }
}

function addDebugLog(type, _message = '', data = null) {
  typeof slothDebug !== "undefined" && slothDebug.record(type, data);
}
function getEffectiveProfileMaxTokens(requestedMaxTokens, profile) {
  const requested = Math.max(100, Math.min(8000, Number(requestedMaxTokens || 1000)));

  // The prompt still tells the model to target the user-selected length.
  // The dedicated connection profile keeps 8000 raw output headroom so its
  // provider-side cap does not cut off otherwise valid replies.
  const effective = 8000;
  return {
    requested,
    effective,
    multiplier: effective / Math.max(1, requested),
    profileBudgetCompensation: true,
  };
}

// One request only, memory-only: never write generated prompt content into extension settings or chat data.
function rememberOutgoingPrompt(route, text, profileName = '') {
  const room = getActiveRoom();
  lastRequestPreview = {
    roomId: room?.id || '',
    storeKey: roomStateCharKey,
    at: Date.now(),
    route: profileName ? route + ': ' + profileName : route,
    speaker: getSpeakerName(room),
    persona: getUserName(),
    rpCharacter: getCharName(),
    prompt: String(text || ''),
  };
}

async function showLastRequestPreview() {
  const item = lastRequestPreview;
  if (!item || item.roomId !== getActiveRoom()?.id || item.storeKey !== roomStateCharKey) {
    alert(uiText('preview.none'));
    return;
  }
  const body = document.createElement('div');
  body.className = 'tua-context-preview';
  const heading = document.createElement('strong');
  heading.textContent = uiText('preview.title');
  const summary = document.createElement('p');
  summary.textContent = uiText('preview.summary', item.route, item.speaker, item.persona, item.rpCharacter);
  const note = document.createElement('p');
  note.textContent = uiText('preview.note');
  const textarea = document.createElement('textarea');
  textarea.className = 'tua-context-preview-data';
  textarea.readOnly = true;
  textarea.rows = 18;
  textarea.value = item.prompt;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'menu_button';
  copy.textContent = uiText('preview.copy');
  copy.addEventListener('click', () => void copyTextToClipboard(item.prompt));
  body.append(heading, summary, note, textarea, copy);
  await new Popup(body, POPUP_TYPE.TEXT, null, {
    okButton: uiText('preview.close'),
    cancelButton: false,
    leftAlign: true,
  }).show();
}

// The ST connection service's includePreset option applies generation parameters,
// not Prompt Manager instructions. Read the enabled static Chat Completion prompts
// separately, without selecting a preset or touching main RP state.
function getKongtalkPresetPrompts(context, profile, enabled, generationType = 'normal') {
  if (!enabled) return { reason: 'disabled', messages: [] };
  const saved = profile && (context.extensionSettings?.connectionManager?.profiles || [])
    .find(item => item.id === profile.id);
  const selected = saved || profile;
  const api = selected ? context.CONNECT_API_MAP?.[selected.api]?.selected : context.mainApi;
  if (api !== 'openai') return { reason: 'not-chat-completion', messages: [] };

  let settings = context.chatCompletionSettings;
  if (selected) {
    const name = selected.preset;
    settings = name ? context.getPresetManager?.('openai')?.getCompletionPresetByName?.(name) : null;
    if (!settings) return { reason: 'profile-preset-unavailable', messages: [] };
  }

  // ST Chat Completion uses a global Prompt Manager order (dummy character 100001).
  // Never guess the enabled state from a raw list of definitions.
  const order = Array.isArray(settings?.prompt_order)
    ? settings.prompt_order.find(item => String(item?.character_id) === '100001')?.order
    : null;
  if (!Array.isArray(order) || !Array.isArray(settings?.prompts)) {
    return { reason: 'prompt-order-unavailable', messages: [] };
  }
  const definitions = new Map(settings.prompts.filter(item => item?.identifier).map(item => [item.identifier, item]));
  const contextMarkers = new Set(['chatHistory', 'dialogueExamples', 'worldInfoBefore', 'worldInfoAfter',
    'charDescription', 'charPersonality', 'scenario', 'personaDescription']);
  const messages = [];
  const seen = new Set();
  for (const entry of order) {
    if (entry?.enabled !== true || seen.has(entry.identifier)) continue;
    seen.add(entry.identifier);
    const prompt = definitions.get(entry.identifier);
    if (!prompt || prompt.marker || contextMarkers.has(entry.identifier) || typeof prompt.content !== 'string' || !prompt.content.trim()) continue;
    if (Array.isArray(prompt.injection_trigger) && prompt.injection_trigger.length && !prompt.injection_trigger.includes(generationType)) continue;
    const role = ['system', 'user', 'assistant'].includes(prompt.role) ? prompt.role : 'system';
    messages.push({ role, content: prompt.content });
  }
  return { reason: messages.length ? 'included' : 'no-enabled-prompts', messages };
}

// Resolve room identities, not the main RP character, for the added preset text.
// generateRaw performs native macro expansion itself; profile requests do not.
function prepareKongtalkPresetMessages(messages, context, { speaker, user, dedicated }) {
  return messages.map(message => {
    let content = message.content
      .replace(/\{\{\s*(?:char|charIfNotGroup)\s*\}\}/gi, () => speaker)
      .replace(/\{\{\s*user\s*\}\}/gi, () => user);
    if (dedicated && typeof context.substituteParams === 'function') {
      content = context.substituteParams(content, { name1Override: user, name2Override: speaker, replaceCharacterCard: false });
    }
    return { role: message.role, content };
  });
}

function buildKongtalkPresetRequest(presetMessages, systemPrompt, safePrompt) {
  // Keep the configured relative order and roles of preset instructions. Insert
  // Kongtalk's own system context among the leading system messages so it stays
  // a real system message even on providers that only accept initial system roles.
  const result = presetMessages.map(message => ({ ...message, content: wireText(message.content) }));
  const firstNonSystem = result.findIndex(message => message.role !== 'system');
  result.splice(firstNonSystem < 0 ? result.length : firstNonSystem, 0, { role: 'system', content: String(systemPrompt || '') });
  result.push({ role: 'user', content: 'CURRENT KONGGOMUL TALK CONVERSATION:\n' + safePrompt });
  return result;
}

function formatKongtalkRequestPreview(messages) {
  return messages.map(message => '[' + message.role + ']\n' + message.content).join('\n\n');
}

async function generateWithSelectedProfile(systemPrompt, prompt, maxTokens, tail = 'Answer now.', generationTask = null, options = {}) {
  const context = ctx();
  const s = getSettings();
  const selectedBefore = String(s.selectedProfile || '').trim();
  const assertRequestCurrent = () => {
    if (generationTask && (generationTask.cancelled || generationTask.controller?.signal?.aborted
      || (generationTask.allowRpProgress && !selectedBefore) || !isGenerationStorageContextCurrent(generationTask))) {
      const error = new Error('Konggomul Talk generation was cancelled or its context changed.');
      error.name = 'AbortError';
      throw error;
    }
  };
  // ST generateRaw/quiet do not currently accept an extension-owned abort
  // signal. Keep the outstanding promise until it settles; never emit ST's
  // global stop event or launch a replacement request on top of it.
  const runMainRequest = async (method, args) => {
    assertRequestCurrent();
    if (generateWithSelectedProfile.mainPending) throw uiError('error.mainRequestPending');
    const pending = Promise.resolve().then(() => {
      assertRequestCurrent();
      return context[method](args);
    });
    generateWithSelectedProfile.mainPending = pending;
    try { return await pending; }
    catch (error) { addDebugLog('request.main.failed', '', requestFailure(error)); throw error; }
    finally {
      if (generateWithSelectedProfile.mainPending === pending) generateWithSelectedProfile.mainPending = null;
    }
  };
  assertRequestCurrent();
  if (generateWithSelectedProfile.mainPending) throw uiError('error.mainRequestPending');
  const resolvedProfile = selectedBefore ? await resolveSelectedConnectionProfileFresh() : null;
  assertRequestCurrent();
  const safeMaxTokens = Math.max(100, Math.min(8000, Number(maxTokens || s.maxTokens || 1000)));
  // Only Group Talk uses one shared reply cap plus modest JSON envelope headroom.
  // Normal Kongtalk/Guest Talk keep their existing dedicated-profile behavior.
  const groupRawMaxTokens = options.outputFormat === 'group'
    ? Math.min(8000, safeMaxTokens + Math.min(300, Math.max(96, Math.ceil(safeMaxTokens * 0.15))))
    : safeMaxTokens;
  // Structured Group Talk output must not inherit the plain-text/NO-JSON instruction.
  const outputTail = options.outputFormat === 'group' ? String(tail || '').trim() : textOnlyTail(tail);
  systemPrompt = wireText(systemPrompt);
  const includePreset = options.outputFormat === 'group'
    ? getGlobalGroupSettings().includePreset === true : s.includePreset !== false;
  const preset = getKongtalkPresetPrompts(context, resolvedProfile, includePreset, options.generationType || 'normal');
  const room = getActiveRoom();
  const presetMessages = prepareKongtalkPresetMessages(preset.messages, context, {
    speaker: options.outputFormat === 'group' ? 'each participant' : getSpeakerName(room),
    user: options.outputFormat === 'group' ? (room?.groupBinding?.name || getUserName()) : getUserName(),
    dedicated: !!resolvedProfile,
  });
  const shape = input => {
    const safePrompt = wireText(stringifyPromptMessages(appendTailToMessages(input, outputTail)));
    const presetRequest = presetMessages.length ? buildKongtalkPresetRequest(presetMessages, systemPrompt, safePrompt) : null;
    const mergedPrompt = `${String(systemPrompt || '')}\n\nCURRENT KONGGOMUL TALK CONVERSATION:\n${safePrompt}`;
    return { safePrompt, presetRequest, mergedPrompt };
  };
  let request = shape(prompt);
  if (options.groupContext && (!selectedBefore || resolvedProfile)) {
    const group = options.groupContext;
    const started = performance.now();
    const selectedModel = context.getChatCompletionModel?.();
    const selectedSource = context.chatCompletionSettings?.chat_completion_source;
    let models;
    if (context.mainApi === 'openai' && selectedModel) {
      try { models = (await import('../../../openai.js')).model_list; }
      catch { /* A host without a model list may still supply an explicit limit. */ }
    }
    const route = groupBudgetRoute(context, resolvedProfile, includePreset, models);
    const check = () => {
      assertRequestCurrent();
      assertGroupTaskCurrent(generationTask);
      if (String(getSettings().selectedProfile || '').trim() !== selectedBefore || (!resolvedProfile &&
        (context.getChatCompletionModel?.() !== selectedModel || context.chatCompletionSettings?.chat_completion_source !== selectedSource))) {
        throw new DOMException('Connection changed', 'AbortError');
      }
    };
    check();
    const shapeRows = rows => rows === group.rows ? request : shape([{ role: 'user', content: group.render(rows) }]);
    const makeMessages = rows => {
      const part = shapeRows(rows);
      if (part.presetRequest) return part.presetRequest;
      if (resolvedProfile) return [{ role:'user', content:part.mergedPrompt }];
      return [{ role:'system', content:systemPrompt.trim() }, { role:'user', content:part.safePrompt.trim() }];
    };
    let checks = 0;
    const count = async messages => {
      check();
      if (messages.some(m => /<\|(?:endoftext|fim_prefix|fim_middle|fim_suffix|endofprompt)\|>/.test(m.content))) return;
      checks++;
      try {
        const response = await fetch('/api/tokenizers/openai/count?model=' + encodeURIComponent(route.tokenizer), {
          method:'POST', headers:context.getRequestHeaders(), body:JSON.stringify(messages),
          signal:generationTask.controller.signal,
        });
        if (!response.ok) return;
        const tokens = (await response.json())?.token_count;
        if (Number.isSafeInteger(tokens) && tokens > 0) return tokens;
      } catch (error) {
        if (error?.name === 'AbortError' || generationTask.controller.signal.aborted) throw error;
      }
    };
    const fit = await fitGroupHistory({ ...group, limit:route.limit, output:groupRawMaxTokens, makeMessages,
      count:route.tokenizer && typeof context.getRequestHeaders === 'function' ? count : null });
    check();
    generationTask.includedMessages = fit.rows.length;
    addDebugLog('group.budget', '', { hasLimit:!!route.limit, limit:route.limit, hasTokenizer:!!route.tokenizer,
      inputTokens:fit.tokens, outputTokens:groupRawMaxTokens, messages:fit.rows.length,
      dropped:fit.dropped, isBlocked:fit.blocked, tokenCheckCount:checks, elapsedMs:Math.round(performance.now()-started) });
    if (fit.blocked) throw uiError('group.fixedLimit');
    if (fit.dropped) request = shapeRows(fit.rows);
  }
  const { safePrompt, presetRequest, mergedPrompt } = request;
  addDebugLog('request.start', '콩고물 톡 생성 요청 시작', {
    selectedProfile: selectedBefore,
    requestedMaxTokens: safeMaxTokens,
    systemPromptLength: String(systemPrompt || '').length,
    promptLength: safePrompt.length,
    includePreset,
    presetPromptCount: presetMessages.length,
    presetPromptStatus: preset.reason,
  });

  if (selectedBefore && !resolvedProfile) {
    throw uiError('dialog.profileMissing');
  }

  if (resolvedProfile) {
    const Service = await getConnectionManagerRequestService();
    assertRequestCurrent();
    if (!Service?.sendRequest) {
      throw uiError('dialog.serviceMissing');
    }

    const profile = resolvedProfile;

    const budget = options.outputFormat === 'group'
      ? { requested: safeMaxTokens, effective: groupRawMaxTokens,
          multiplier: groupRawMaxTokens / safeMaxTokens, profileBudgetCompensation: false }
      : getEffectiveProfileMaxTokens(safeMaxTokens, profile);
    const timeoutMs = 180000;
    const controller = generationTask?.controller || new AbortController();
    if (generationTask) generationTask.controller = controller;
    const timer = setTimeout(() => controller.abort(new Error(`Connection profile request timed out after ${timeoutMs}ms`)), timeoutMs);

    try {
      setStatus(`콩고물 톡 전용 API로 생성 중... (${profile.name})`);
      addDebugLog('request.profile.cm.try', 'ConnectionManagerRequestService로 콩고물 톡 전용 프로필 요청을 보냅니다.', {
        profileId: profile.id,
        profileName: profile.name,
        profileModel: profile.model || profile.modelName || profile.api || '',
        requestedMaxTokens: budget.requested,
        effectiveMaxTokens: budget.effective,
        tokenBudgetMultiplier: budget.multiplier,
        profileBudgetCompensation: !!budget.profileBudgetCompensation,
        tokenBudgetNote: options.outputFormat === 'group'
          ? 'Group Talk enforces one shared reply cap with a small JSON formatting allowance.'
          : 'Prompt target follows the answer-token setting; the selected connection profile keeps an 8000-token raw cap to avoid truncation.',
        service: 'ConnectionManagerRequestService.sendRequest',
        includePreset,
        includeInstruct: false,
        timeoutMs,
      });

      const messages = presetRequest || [{ role: 'user', content: mergedPrompt }];
      rememberOutgoingPrompt('Connection Manager', presetRequest ? formatKongtalkRequestPreview(messages) : mergedPrompt, profile.name);
      const raw = await Service.sendRequest(
        profile.id,
        messages,
        budget.effective,
        {
          stream: false,
          signal: controller.signal,
          extractData: true,
          includePreset,
          includeInstruct: false,
        },
        {}
      );
      const extracted = options.outputFormat === 'group' ? extractGroupResponse(raw) : extractAssistantText(raw);
      addDebugLog('response.received', `콩고물 톡 전용 프로필 응답 수신: ${extracted.length}자`, {
        route: 'connectionProfile',
        length: extracted.length,
        requestedMaxTokens: budget.requested,
        effectiveMaxTokens: budget.effective,
        tokenBudgetMultiplier: budget.multiplier,
        profileBudgetCompensation: !!budget.profileBudgetCompensation,
      });
      setStatus(`콩고물 톡 생성 완료`);
      return extracted;
    } catch (error) {
      addDebugLog('request.profile.failed', '', requestFailure(error));
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  if (typeof context.generateRaw === 'function') {
    addDebugLog('request.main.generateRaw.try', '메인 generateRaw 경로로 콩고물 톡 요청을 보냅니다.', {
      maxTokens: groupRawMaxTokens,
      responseLength: groupRawMaxTokens,
    });
    rememberOutgoingPrompt('Main API · generateRaw', presetRequest ? formatKongtalkRequestPreview(presetRequest) : '[System prompt]\n' + String(systemPrompt || '') + '\n\n[Conversation prompt]\n' + safePrompt);
    const raw = await runMainRequest('generateRaw', {
      systemPrompt: presetRequest ? '' : systemPrompt,
      prompt: presetRequest || safePrompt,
      responseLength: groupRawMaxTokens,
      maxTokens: groupRawMaxTokens,
      max_tokens: groupRawMaxTokens,
      signal: generationTask?.controller?.signal,
    });
    const extracted = options.outputFormat === 'group' ? extractGroupResponse(raw) : extractAssistantText(raw);
    addDebugLog('response.received', `메인 generateRaw 응답 수신: ${extracted.length}자`, {
      route: 'generateRaw',
      length: extracted.length,
      maxTokens: safeMaxTokens,
    });
    return extracted;
  }
  if (typeof context.generateQuietPrompt === 'function') {
    addDebugLog('request.main.generateQuietPrompt.try', '메인 generateQuietPrompt 경로로 콩고물 톡 요청을 보냅니다.', {
      maxTokens: groupRawMaxTokens,
      responseLength: groupRawMaxTokens,
    });
    const quietPrompt = presetRequest ? formatKongtalkRequestPreview(presetRequest) : mergedPrompt;
    rememberOutgoingPrompt('Main API · generateQuietPrompt', quietPrompt);
    const raw = await runMainRequest('generateQuietPrompt', { quietPrompt, responseLength: groupRawMaxTokens, maxTokens: groupRawMaxTokens, max_tokens: groupRawMaxTokens, signal: generationTask?.controller?.signal });
    const extracted = options.outputFormat === 'group' ? extractGroupResponse(raw) : extractAssistantText(raw);
    addDebugLog('response.received', `메인 generateQuietPrompt 응답 수신: ${extracted.length}자`, {
      route: 'generateQuietPrompt',
      length: extracted.length,
      maxTokens: safeMaxTokens,
    });
    return extracted;
  }
  throw uiError('error.generationUnavailable');
}


function sanitizeAssistantReply(text) {
  let out = extractAssistantText(text);
  // Strip tags or hidden trigger payloads injected by other extensions/presets.
  out = out.replace(/<phone_trigger\b[^>]*>[\s\S]*?<\/phone_trigger>/gi, '');
  out = out.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  out = out.replace(/<\/?(?:phone_trigger|trigger|prompt|metadata|system|assistant|user)[^>]*>/gi, '');
  out = out.replace(/^\s*(assistant|{{char}}|char|bot)\s*:\s*/i, '');
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  if (isImageOrFileOnlyReply(out)) {
    console.warn('[Konggomul] image/file-only response suppressed', out);
    return uiText('dialog.nonText');
  }
  return out || uiText('dialog.noContent');
}

function reportsUnsavedDraft(userText) {
  // Require evidence of unsaved work in the same sentence as the editing or sending context.
  const clauses = userText.replace(/[“"「『«][^”"」』»\n]*[”"」』»]/gu, ' ').split(/[.!?。！？\n]+/u);
  const failure = /먹통|안\s*(?:눌리|되|돼|움직)|멈췄|멈춰|굳었|얼어붙|\b(?:froze|frozen|freezes|stuck|unresponsive|won't (?:work|respond|save|send)|stopped working)\b/iu;
  const draft = /저장\s*(?:버튼|단추)|미저장|제출\s*(?:창|화면)|전송\s*(?:버튼|단추)|\b(?:draft|unsaved|submission (?:page|form)|save button|send button)\b/iu;
  const hypothetical = /\b(?:if|suppose|hypothetically|not (?:stuck|frozen|unresponsive|broken))\b|(?:먹통|굳었|멈췄|얼어붙었|안\s*(?:되|돼))[^\s]{0,4}(?:면|가정)|(?:먹통|고장)(?:이|은|는)?\s*아니/iu;
  const unsaved = /저장\s*(?:못\s*했|안\s*됐)|\b(?:is (?:still )?unsaved|has not been saved)\b/iu;
  return clauses.some(clause => draft.test(clause) && !hypothetical.test(clause) && (failure.test(clause) || unsaved.test(clause)));
}

async function generateAssistantReply(userText, generationTask = null, sourceMessages = null, generationType = 'normal') {
  const roomMode = getRoomMode();
  const explicitOoc = roomMode === 'kongtalk' && /^\s*OOC[:：]\s*\S/i.test(userText);
  const protectDraft = roomMode === 'kongtalk' && !explicitOoc && reportsUnsavedDraft(userText);
  const systemPrompt = await buildSystemPrompt(userText, null, '', { explicitOoc, protectDraft });
  if (generationTask && (generationTask.cancelled || !isGenerationStorageContextCurrent(generationTask))) {
    const error = new Error('RP context changed before generation.');
    error.name = 'AbortError';
    throw error;
  }
  const prompt = roomMode === 'parallel' || roomMode === 'parallelClassic'
    ? buildParallelRoomPrompt(userText, sourceMessages)
    : buildPromptMessages(userText, sourceMessages);
  const settings = getSettings();
  let tail = explicitOoc
    ? 'Answer the explicit OOC request in the selected output language, using third person and no character lines. Do not continue the scene.'
    : 'Answer now. Reply as direct chat only. Do not turn the reply into a scene or RP continuation.';
  if (roomMode === 'rpAssistant' && /\bOOC\b|\bout[- ]of[- ]character\b/i.test(userText)) {
    tail = 'Follow the latest user message. If they ask you to write OOC, give the entire reply as (OOC: ...) in the selected language. A mention or quotation of OOC is ordinary conversation.';
  }
  if (roomMode === 'guestOoc') {
    tail += ' For a question about what the guest saw or heard, begin by answering that question in their own voice. Say you cannot confirm it firsthand if the record does not place you there. Then share your impression, making clear it is an impression.';
  }
  if (protectDraft) {
    tail += ' For unsaved work the first instruction is to leave the current view open and copy any visible writing somewhere safe. Then ask what the page shows. React to the trouble in the character\'s voice, with their own comparison or humor. Acknowledge the user\'s worry about managing alone by offering to work through the symptom they describe. Finish with the one question that moves the practical issue forward in this chat.';
  }
  return await generateWithSelectedProfile(systemPrompt, prompt, settings.maxTokens, tail, generationTask, { generationType });
}

function buildContinuationPromptMessages() {
  const history = getPromptRoomMessages('', getChatMemoryLimit()).map(m => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.role === 'declaration' ? `[Role declaration shown to {char}]\n${String(m.content || '')}` : formatRoomMessageForPrompt(m)
  }));
  history.push({ role: 'user', content: 'Continue naturally from the latest message in this conversation. Add the next useful, responsive part in your own voice without repeating earlier wording or mentioning this instruction.' });
  return history;
}

async function generateAssistantContinuation(generationTask = null) {
  const settings = getSettings();
  const roomMode = getRoomMode();
  const systemPrompt = await buildSystemPrompt('', null, 'The user pressed the send button with no new message. Continue naturally from the latest message in the current conversation. Do not mention the button, an empty input, or this instruction.');
  if (generationTask && (generationTask.cancelled || !isGenerationStorageContextCurrent(generationTask))) {
    const error = new Error('RP context changed before generation.');
    error.name = 'AbortError';
    throw error;
  }
  const prompt = roomMode === 'parallel' || roomMode === 'parallelClassic'
    ? buildParallelRoomPrompt('')
    : buildContinuationPromptMessages();
  return await generateWithSelectedProfile(systemPrompt, prompt, settings.maxTokens, 'Answer now. Continue naturally from the latest message as {char}. Reply as direct chat only. Do not turn the reply into a scene or RP continuation.', generationTask, { generationType: 'continue' });
}



function getGroupParticipants(room = getActiveRoom()) {
  const characters = Array.isArray(ctx().characters) ? ctx().characters : Object.values(ctx().characters || {});
  return (room?.groupCharacterKeys || []).map(key => {
    const character = characters.find(value => value && getCharKey(value) === key);
    return character ? { key, name: getCharName(character), character } : null;
  }).filter(Boolean);
}

function groupContextKey(binding = getCurrentGuestPersonaBinding()) {
  return JSON.stringify([binding?.key || '', binding?.rpCharacterKey || '', binding?.chatId || '']);
}

function groupReferenceIsCurrent(room, binding = getCurrentGuestPersonaBinding()) {
  return !!room?.groupBinding && groupContextKey(room.groupBinding) === groupContextKey(binding);
}

function groupPersonaText() {
  const context = ctx();
  const candidates = [context.power_user?.persona_description, context.persona_description, context.persona?.description];
  const descriptions = [...new Set(candidates.filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))];
  return ['User name: ' + getUserName(), ...descriptions].join('\n\n');
}

async function refreshGroupReferenceSnapshot(room, userText = '') {
  const currentKey = groupContextKey();
  const options = getGroupReferenceOptions(room);
  const next = {
    persona: groupPersonaText(),
    recent: options.recentRp ? getRecentChatBlock({ includeSceneBoard: options.extensionMemory === true }) : '',
    lorebook: options.lorebook ? await getLorebookBlock(userText) : '',
    extensionMemory: options.extensionMemory ? getExtensionMemoryBlock(true) : '',
  };
  if (groupContextKey() !== currentKey) {
    const error = new Error('RP changed while collecting Group Talk references.');
    error.name = 'AbortError';
    throw error;
  }
  room.groupSnapshot = next;
}

async function checkGroupReferenceBeforeGeneration() {
  const initial = getActiveRoom();
  if (getRoomMode(initial) !== 'groupTalk') return true;
  if (pendingPersonaChoice) return false;
  const current = getCurrentGuestPersonaBinding();
  const key = groupContextKey(current);
  if (groupReferenceIsCurrent(initial, current) || initial.groupSeenContext === key) return true;
  if (!initial.groupBinding) {
    initial.groupBinding = current;
    initial.groupSeenContext = key;
    await refreshGroupReferenceSnapshot(initial);
    await saveRooms();
    return true;
  }
  const roomId = initial.id;
  pendingPersonaChoice = true;
  const notice = document.createElement('div');
  const paragraph = document.createElement('p');
  paragraph.textContent = uiText('group.referenceChanged', initial.groupBinding.rpCharacterName || '—', initial.groupBinding.name || '—', current.rpCharacterName || '—', current.name);
  notice.appendChild(paragraph);
  const choice = document.createElement('select');
  choice.style.width = '100%';
  for (const [value, label] of [['keep', 'group.keepPrevious'], ['current', 'group.useCurrent'], ['detach', 'group.unlink']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = uiText(label); choice.appendChild(option);
  }
  notice.appendChild(choice);
  try {
    const result = await new Popup(notice, POPUP_TYPE.CONFIRM, null, { okButton: uiText('group.apply'), cancelButton: uiText('dialog.cancel'), leftAlign: true }).show();
    if (result !== POPUP_RESULT.AFFIRMATIVE || roomStateCharKey !== GROUP_ROOM_STORE_KEY || getActiveRoom()?.id !== roomId || groupContextKey() !== key) return false;
    const room = getActiveRoom();
    if (choice.value === 'current') {
      room.groupReferenceDetached = false;
      room.groupBinding = current;
      await refreshGroupReferenceSnapshot(room);
    } else if (choice.value === 'detach') {
      room.groupReferenceDetached = true;
      room.groupBinding = current;
      room.groupSnapshot = { persona: groupPersonaText(), recent: '', lorebook: '', extensionMemory: '' };
    }
    room.groupSeenContext = key;
    room.updatedAt = Date.now();
    await saveRooms(); renderAll();
    return true;
  } finally { pendingPersonaChoice = false; }
}

function getGroupCharacterBlock(participant, userName) {
  // Resolve per-card identities before the provider can substitute the active RP character.
  return getCharacterBlock(participant.character, { omitOpening: true })
    .replace(/\{\{?\s*char\s*\}?\}/gi, () => participant.name)
    .replace(/\{\{?\s*user\s*\}?\}/gi, () => userName);
}

async function buildGroupTalkSystemPrompt(userText, participants, room = getActiveRoom()) {
  if (groupReferenceIsCurrent(room) && !room.groupReferenceDetached)
    await refreshGroupReferenceSnapshot(room, userText);
  const options = getGroupReferenceOptions(room);
  const reference = room.groupSnapshot || {};
  const human = room.groupBinding?.name || getUserName();
  const cards = participants.map((person, index) => '[Participant ' + (index + 1) + ': ' + person.name + ']\n' + getGroupCharacterBlock(person, human)).join('\n\n');
  // Structural only: it is okay for some of the selected participants to be silent.
  const examples = JSON.stringify({ messages: [
    { speaker: 1, text: '아까 그 부분은 좀 다르게 생각해.' },
    { speaker: 2, text: '어떤 점에서?' },
    { speaker: 1, text: '결론보다 과정이 걸리거든. 그 얘길 먼저 해볼게.' },
  ] });
  return [
    'Write the next exchange in a separate Kongtalk GROUP conversation, not a continuation of the main RP scene.',
    'The human USER is ' + JSON.stringify(wireText(human)) + '. Only the human writes USER messages. Output only numbered participant messages; leave the human\'s responses, decisions, feelings and actions for the human to provide.',
    'Each numbered participant speaks only as their own character. Preserve that card\'s voice, habits, humor, emotional intensity, knowledge and motives, including distinctive flaws and disagreements.',
    'Determine how each participant knows or perceives the others using their character cards, established world knowledge, timeline, and group conversation history. A lack of direct interaction in the current RP does not mean they are strangers.',
    'Distinguish personal familiarity from knowing someone through reputation, family, work, school, conflict, or rumor. Let established or reasonably implied relationships shape recognition, speech, trust, tension, and emotional reactions.',
    'When no credible connection exists, let each character respond to unfamiliar people according to their own personality. Curiosity, awkwardness, confusion, caution, hostility, amusement, or indifference may arise naturally.',
    'Prioritize character-specific AU settings and chronology over general canon. Keep inferences plausible without inventing detailed shared memories or knowledge the character could not possess.',
    'Let relationships evolve through the group\'s actual conversations, preserving what the participants have learned about one another.',
    'Start from the latest human message or the real room history on a continuation. Where another participant speaks, give them something specific to pick up, question, contradict, or joke about in the preceding turn. Do not invent a human reply.',
    'Keep established events, topic and relationship development continuous. Card example dialogues are voice samples, not messages to replay; room history is the actual conversation.',
    'One output item is ONE COMPLETE SPEAKING TURN, no matter how many sentences or paragraphs it contains. Keep each turn together rather than dividing speech at punctuation or line breaks. Short, natural reactions are welcome.',
    'The entire batch shares approximately ' + getGlobalGroupSettings().maxTokens + ' tokens in TOTAL, comparable to ONE Kongtalk answer. Do not give each participant a full-length response or a multi-paragraph essay.',
    'Being invited does not require speaking in this batch. First prioritize a character directly addressed by the human; let others join if their interests, reactions or relationships give them a meaningful reason. They may naturally interrupt or respond. A participant may speak again after another participant responds, when it naturally follows the exchange. Often one or two speak, sometimes everyone. Never force repeated turns, rotate speakers mechanically or pad to include everyone.',
    'Keep the output direct conversation rather than scene narration, stage directions or a report. Character-specific warmth, dryness, jealousy, affection or wit should come from the cards and actual situation, not from a generic cheerful persona.',
    'Return ONLY JSON: {"messages":[{"speaker":1,"text":"one complete speaking turn"},{"speaker":2,"text":"another complete speaking turn"}]}. Use only valid participant numbers. USER and 0 are not output speakers. Put paragraph breaks inside text as escaped newlines.',
    'Format example only; neither these sentences nor their personality are live context. Notice that several sentences stay in one text field:\n' + examples,
    buildOutputLanguageInstruction(false).replace(/\{char\}/g, 'each participant').replace(/\{user\}/g, human),
    '[HUMAN USER IDENTITY — never a generated speaker]\n' + (reference.persona || groupPersonaText()),
    '[PARTICIPANT CARDS — separate identities]\n' + cards,
    options.recentRp && reference.recent ? '[SELECTED RECENT RP BACKGROUND — not group conversation history]\n' + reference.recent : '',
    options.lorebook && reference.lorebook ? '[SELECTED ACTIVE LOREBOOK]\n' + reference.lorebook : '',
    options.extensionMemory && reference.extensionMemory ? '[SELECTED EXTENSION MEMORY]\n' + reference.extensionMemory : '',
  ].filter(Boolean).join('\n\n');
}

async function generateGroupCompletion(userText, task) {
  const room = getActiveRoom();
  const participants = getGroupParticipants(room);
  if (participants.length < 2 || participants.length !== room.groupCharacterKeys.length) throw uiError('group.missing');
  const globalGroup = getGlobalGroupSettings();
  const history = getGroupHistory(room.messages, globalGroup.memoryMessages, userText);
  const userName = room.groupBinding?.name || getUserName();
  const format = message => {
    const number = participants.findIndex(person => person.key === message.speakerKey);
    const who = message.role === 'user' ? 'USER (' + userName + ')'
      : (number >= 0 ? 'Participant ' + (number + 1) : 'Former participant') + ' (' + (message.speakerName || 'Unknown') + ')';
    return who + ': ' + formatQuotedMessageContent(message.content, message.role === 'user' ? message.quote : null);
  };
  const system = await buildGroupTalkSystemPrompt(userText, participants, room);
  assertGroupTaskCurrent(task);
  const directQuote = userText ? getCurrentUserQuote(userText) : null;
  const latest = userText ? '[NEW HUMAN MESSAGE]\nUSER (' + userName + '): ' + formatQuotedMessageContent(userText, directQuote)
    : '[CONTINUE]\nThere is no new human message. ' + (history.length ? 'Continue the latest actual exchange.' : 'Start a natural exchange consistent with the established character relationships.');
  const rows = history.map(message => wireText(format(message)));
  const historyText = rows.join('\n\n');
  const render = text => '[PREVIOUS GROUP CONVERSATION]\n' + (text || '(This room has no earlier conversation.)') + '\n\n' + latest;
  const prompt = render(historyText);
  const groupContext = { rows, render: kept => render(kept.join('\n\n')), manualLimit:task.manualLimit,
    quoteIndex:directQuote?.messageId ? history.findIndex(m => m.id === directQuote.messageId) : -1 };
  addDebugLog('group.request', 'Group Talk: one request with complete speaking turns.', {
    participantCount: participants.length, historyMessages: history.length,
    historyLimit: globalGroup.memoryMessages, outputTarget: globalGroup.maxTokens,
    characterLengths: participants.map(person => getGroupCharacterBlock(person, userName).length),
    historyCharacters: historyText.length,
  });
  const raw = await generateWithSelectedProfile(system, [{ role: 'user', content: prompt }], globalGroup.maxTokens,
    'Return only the numbered group messages JSON. Keep every complete speaking turn together.', task, { outputFormat: 'group', groupContext, generationType: userText ? 'normal' : 'continue' });
  assertGroupTaskCurrent(task);
  const turns = parseGroupCompletion(raw, participants);
  if (!turns.length) throw uiError('group.parseFailed');
  return turns;
}


function ensurePanel() {
  if (panelEl) return;
  panelRenderPending = true;
  panelEl = document.createElement('div');
  panelEl.id = 'tua-panel';
  panelEl.innerHTML = `
    <div class="tua-window">
      <div class="tua-header">
        <div class="tua-titlebox">
          <div class="tua-title"><span id="tua-title-icon">🐕</span><span id="tua-title-text">${uiHtml('app.short')}</span><button type="button" id="tua-dock-menu" title="${uiHtml('panel.openRooms')}" aria-label="${uiHtml('panel.openRooms')}" aria-controls="tua-home" aria-expanded="false" hidden><i class="fa-solid fa-bars" aria-hidden="true"></i></button><span class="tua-dock-room-title" hidden></span></div>
          <div class="tua-subtitle"><span id="tua-char-name">Character</span> · <span id="tua-mode-badge">Mode</span></div>
        </div>
        <div class="tua-header-actions">
          <button type="button" id="tua-home-button" title="${uiHtml('home.back')}" aria-label="${uiHtml('home.back')}"><i class="fa-solid fa-house" aria-hidden="true"></i></button>
          <button type="button" id="tua-collapse" title="${uiHtml('panel.collapse')}" aria-label="${uiHtml('panel.collapse')}"><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
          <button type="button" id="tua-settings-open" title="${uiHtml('panel.settings')}" aria-label="${uiHtml('panel.settings')}"><i class="fa-solid fa-gear" aria-hidden="true"></i></button>
          <button type="button" id="tua-close" title="${uiHtml('panel.close')}" aria-label="${uiHtml('panel.close')}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </div>
        <div id="tua-dock-resize" role="separator" aria-orientation="horizontal" aria-label="${uiHtml('dock.resize')}" tabindex="0" hidden></div>
      </div>
      <div class="tua-access-status" role="status">${uiHtml('dialog.storagePreparing')} </div>
      <div class="tua-roombar-wrap">
        <div class="tua-roombar">
          <button type="button" id="tua-active-room-title" class="tua-active-room-title" title="${uiHtml('panel.openRooms')}" aria-controls="tua-room-list" aria-expanded="false"></button>
          <div class="tua-room-actions" id="tua-room-actions" role="group" aria-labelledby="tua-active-room-title">
            <button type="button" id="tua-new-room" title="${uiHtml('panel.newRoom')}" aria-label="${uiHtml('panel.newRoom')}"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
            <button type="button" id="tua-pin-room" title="${uiHtml('panel.pinRoom')}" aria-label="${uiHtml('panel.pinRoom')}"><i class="fa-solid fa-thumbtack" aria-hidden="true"></i></button>
            <button type="button" id="tua-delete-room" title="${uiHtml('panel.deleteRoom')}" aria-label="${uiHtml('panel.deleteRoom')}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
          </div>
          <button type="button" id="tua-roombar-toggle" class="tua-roombar-toggle" title="${uiHtml('panel.expandActions')}" aria-label="${uiHtml('panel.expandActions')}"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
        </div>
      </div>
      <div id="tua-room-list" class="tua-room-list"></div>
      <div id="tua-mode-picker" class="tua-mode-picker"></div>
      <section id="tua-home" class="tua-home" aria-label="${uiHtml('home.title')}">
        <button type="button" id="tua-home-new" class="tua-home-new" title="${uiHtml('home.newChat')}" aria-label="${uiHtml('home.newChat')}"><span class="tua-home-new-glyph" aria-hidden="true">＋</span><i class="fa-solid fa-plus tua-dock-new-icon" aria-hidden="true"></i> <span class="tua-home-new-label">${uiHtml('home.newChat')}</span></button>
        <div class="tua-home-list-heading">${uiHtml('home.list')}</div>
        <div class="tua-home-search-wrap">
          <input type="search" id="tua-home-search" placeholder="${uiHtml('home.search')}" aria-label="${uiHtml('home.search')}">
          <button type="button" id="tua-home-search-clear" aria-label="${uiHtml('home.clearSearch')}" title="${uiHtml('home.clearSearch')}">×</button>
        </div>
        <div id="tua-home-list" class="tua-home-list" role="list" aria-label="${uiHtml('home.list')}"></div>
      </section>
      <div id="tua-in-panel-settings" class="tua-in-panel-settings">
        <div class="tua-settings-title"><span id="tua-settings-icon">🐕</span><span id="tua-settings-title-text">${uiHtml('app.settings')}</span><button type="button" id="tua-room-guide" class="menu_button menu_button_icon"><i class="fa-solid fa-circle-question" aria-hidden="true"></i></button></div>
        <div class="tua-setting-section-label">${uiHtml('settings.common')}</div>
        <div class="tua-theme-picker">
          <div class="tua-theme-title">${uiHtml('panel.theme')}</div>
          <div class="tua-theme-buttons">
            <button type="button" data-theme="konggomul">${uiHtml('theme.konggomul')}</button>
            <button type="button" data-theme="chocoStrawberry">${uiHtml('theme.chocoStrawberry')}</button>
            <button type="button" data-theme="melonSoda">${uiHtml('theme.melonSoda')}</button>
            <button type="button" data-theme="blackWhite">${uiHtml('theme.blackWhite')}</button>
            <button type="button" data-theme="custom">${uiHtml('theme.custom')}</button>
          </div>
        </div>
        <label>${uiHtml('panel.output')}
          <select id="tua-panel-output-language">
            <option value="auto">${uiHtml('panel.autoOutput')}</option>
            <option value="ko">${uiHtml('panel.korean')}</option>
            <option value="en">${uiHtml('panel.english')}</option>
            <option value="bilingual">${uiHtml('panel.bilingual')}</option>
          </select>
        </label>
        <label>${uiHtml('panel.nickname')}
          <input id="tua-panel-user-nickname" type="text" maxlength="16" placeholder="me" title="${uiHtml('panel.nicknameHint')}">
        </label>
        <label>${uiHtml('panel.fontSize')}
          <input id="tua-panel-font" type="number" min="10" max="24" step="1">
        </label>
        <div class="tua-avatar-size-control" title="${uiHtml('panel.speakerAvatarSizeHint')}">
          <label for="tua-panel-avatar-size">${uiHtml('panel.speakerAvatarSize')}
            <output id="tua-panel-avatar-size-value" for="tua-panel-avatar-size">26px</output>
          </label>
          <input id="tua-panel-avatar-size" type="range" min="18" max="48" step="1" value="26">
          <div class="tua-avatar-size-limits"><span>18px</span><span>48px</span></div>
        </div>
        <label class="tua-checkbox-row" title="${uiHtml('panel.fixedScrollbarHint')}">
          <input id="tua-panel-fixed-scrollbar" type="checkbox">
          <span>${uiHtml('panel.fixedScrollbar')}</span>
        </label>
        <label class="tua-checkbox-row" title="${uiHtml('panel.sendOnEnterHint')}">
          <input id="tua-panel-send-on-enter" type="checkbox">
          <span>${uiHtml('panel.sendOnEnter')}</span>
        </label>

        <details class="tua-advanced-settings tua-personal-advanced">
          <summary>${uiHtml('settings.personalAdvanced')}</summary>
          <div class="tua-personal-settings">
            <label>${uiHtml('panel.sentences')}
              <select id="tua-panel-sentence-count">
                <option value="auto">${uiHtml('panel.auto')}</option>
                <option value="1-3">${uiHtml('panel.sentences13')}</option>
                <option value="2-5">${uiHtml('panel.sentences25')}</option>
                <option value="6-10">${uiHtml('panel.sentences610')}</option>
                <option value="11-18">${uiHtml('panel.sentences1118')}</option>
              </select>
            </label>
            <label>${uiHtml('panel.tokens')}
              <input id="tua-panel-tokens" type="number" min="100" max="8000" step="50">
            </label>
            <label>${uiHtml('panel.recentRp')}
              <input id="tua-panel-recent" type="number" min="0" max="100" step="1">
            </label>
            <label>${uiHtml('panel.roomMemory')}
              <input id="tua-panel-memory" type="number" min="5" max="80" step="1" title="${uiHtml('panel.roomMemoryHint')}">
            </label>
            <label class="tua-checkbox-row" title="${uiHtml('panel.presetHint')}">
              <input id="tua-panel-include-preset" type="checkbox">
              <span>${uiHtml('panel.preset')}</span>
            </label>
            <label class="tua-checkbox-row" title="${uiHtml('panel.lorebookHint')}">
              <input id="tua-panel-include-lorebook" type="checkbox">
              <span>${uiHtml('panel.lorebook')}</span>
            </label>
            <label class="tua-checkbox-row" title="${uiHtml('panel.extensionMemoryHint')}">
              <input id="tua-panel-include-extension-memory" type="checkbox">
              <span>${uiHtml('panel.extensionMemory')}</span>
            </label>
            <label id="tua-personal-voice-note-wrap">${uiHtml('panel.voiceNote')}
              <textarea id="tua-panel-voice-note" rows="5" placeholder="${uiHtml('panel.voiceNoteHint')}"></textarea>
            </label>
          </div>
        </details>

        <details class="tua-advanced-settings tua-group-advanced" id="tua-group-settings">
          <summary>${uiHtml('settings.groupAdvanced')}</summary>
          <div class="tua-group-settings">
            <label title="${uiHtml('group.outputHint')}">${uiHtml('group.output')}
              <input id="tua-group-output" type="number" min="100" max="8000" step="100">
            </label>
            <label title="${uiHtml('group.memoryHint')}">${uiHtml('group.memoryMessages')}
              <input id="tua-group-memory-messages" type="number" min="20" max="320" step="1">
            </label>
            <label class="tua-checkbox-row" title="${uiHtml('settings.groupPresetHint')}">
              <input id="tua-group-include-preset" type="checkbox">
              <span>${uiHtml('panel.preset')}</span>
            </label>
            <label class="tua-checkbox-row"><input id="tua-group-ref-recent" type="checkbox"><span>${uiHtml('group.recentRp')}</span></label>
            <label class="tua-checkbox-row"><input id="tua-group-ref-lore" type="checkbox"><span>${uiHtml('group.lorebook')}</span></label>
            <label class="tua-checkbox-row"><input id="tua-group-ref-extension" type="checkbox"><span>${uiHtml('group.extension')}</span></label>
          </div>
        </details>

        <div id="tua-group-room-management" class="tua-group-room-management" style="display:none">
          <strong>${uiHtml('settings.groupRoomManagement')}</strong>
          <button type="button" id="tua-group-edit-members" class="tua-danger-light">${uiHtml('group.editMembers')}</button>
          <div id="tua-group-rp-label" class="tua-guest-caption"></div>
          <div class="tua-group-picker-actions">
            <button type="button" id="tua-group-link-current">${uiHtml('group.linkCurrent')}</button>
            <button type="button" id="tua-group-unlink">${uiHtml('group.unlink')}</button>
          </div>
        </div>

        <details class="tua-advanced-settings tua-data-advanced">
          <summary>${uiHtml('settings.dataAdvanced')}</summary>
          <button type="button" id="tua-preview-context" class="tua-danger-light">${uiHtml('preview.open')}</button>
          <div class="tua-data-management">
            <label class="tua-data-scope-label" for="tua-data-scope-select">${uiHtml('data.manage')}
              <select id="tua-data-scope-select" aria-label="${uiHtml('data.manage')}">
                <option value="character">${uiHtml('data.character')}</option>
                <option value="guest">${uiHtml('data.guest')}</option>
                <option value="group">${uiHtml('group.data')}</option>
              </select>
            </label>
            <div class="tua-data-actions">
              <button type="button" id="tua-export-rooms" class="tua-danger-light">${uiHtml('data.export')}</button>
              <button type="button" id="tua-import-rooms" class="tua-danger-light">${uiHtml('data.import')}</button>
              <button type="button" id="tua-reset-all-rooms" class="tua-danger-light">${uiHtml('data.reset')}</button>
            </div>
            <input id="tua-import-file" type="file" accept="application/json,.json" style="display:none">
            <input id="tua-import-guest-file" type="file" accept="application/json,.json" style="display:none">
            <input id="tua-import-group-file" type="file" accept="application/json,.json" style="display:none">
          </div>
        </details>
        <div id="tua-status" class="tua-status" aria-hidden="true" style="display:none"></div>
      </div>
      <div id="tua-messages" class="tua-messages"></div>
      <div id="tua-reply-preview" class="tua-reply-preview" style="display:none"></div>
      <div class="tua-input-row">
        <textarea id="tua-input" placeholder="${uiHtml('panel.messagePlaceholder')}"></textarea>
        <button type="button" id="tua-group-show-all" style="display:none" title="${uiHtml('group.all')}">${uiHtml('group.all')}</button>
        <button type="button" id="tua-send" title="${uiHtml('panel.send')}" aria-label="${uiHtml('panel.send')}">🐶</button>
      </div>
      <div id="tua-resize-handle" title="${uiHtml('panel.resize')}" aria-hidden="true"></div>
    </div>
    <button type="button" id="tua-collapsed-button" title="${uiHtml('panel.reopen')}"><span class="tua-collapsed-emoji">🐕</span></button>`;
  document.body.appendChild(panelEl);

  $('#tua-close').on('click', () => setPanelVisible(false));
  $('#tua-home-button').on('click', (event) => { event.preventDefault(); showHome(); });
  $('#tua-home-new').on('click', event => {
    event.preventDefault();
    hideRoomContextMenu(); closeSettingsPanel(); closeRoomList();
    toggleModePicker(panelEl.classList.contains('tua-docked') ? !$('#tua-mode-picker').hasClass('open') : true);
  });
  $('#tua-dock-menu').on('click', e => {
    e.preventDefault(); e.stopPropagation();
    hideRoomContextMenu(); closeSettingsPanel(); closeModePicker();
    toggleRoomList();
  });
  $('#tua-home-search').on('input search', () => {
    renderHome({ reuseEntries: true });
  }).on('keydown', e => {
    if (panelEl.classList.contains('tua-docked') && e.key === 'Enter') {
      e.stopPropagation();
      if (!e.isComposing && !e.originalEvent?.isComposing && e.keyCode !== 229) e.preventDefault();
    }
  });
  $('#tua-home-search-clear').on('click', event => {
    event.preventDefault();
    $('#tua-home-search').val('');
    renderHome({ reuseEntries: true });
    $('#tua-home-search').trigger('focus');
  });
  const homeRoomSelector = 'button[data-owner][data-id]';
  $('#tua-home-list').on('click', homeRoomSelector, async function(event) {
    event.preventDefault();
    if (panelEl.classList.contains('tua-docked') && roomContextSuppressClick) {
      roomContextSuppressClick = false;
      return;
    }
    const owner = $(this).attr('data-owner'), id = $(this).attr('data-id');
    if (panelEl.classList.contains('tua-docked') && !homeVisible && owner === roomStateCharKey && id === activeRoomId) {
      closeRoomList();
      return;
    }
    await openSelectedRoom(owner, id);
  }).on('contextmenu.tuaRoom', homeRoomSelector, function(e) {
    if (!panelEl.classList.contains('tua-docked')) return;
    e.preventDefault();
    cancelRoomLongPress();
    void openRoomContextMenuForRoom($(this).attr('data-id'), e.clientX, e.clientY, $(this).attr('data-owner'));
  }).on('pointerdown.tuaRoom', homeRoomSelector, function(e) {
    if (!panelEl.classList.contains('tua-docked') || (e.button !== undefined && e.button !== 0) ||
        (e.pointerType === 'mouse' && e.buttons !== 1)) return;
    scheduleRoomLongPress($(this).attr('data-id'), e.clientX, e.clientY, $(this).attr('data-owner'));
  }).on('pointermove.tuaRoom', homeRoomSelector, e => {
    if (panelEl.classList.contains('tua-docked')) moveRoomLongPress(e.clientX, e.clientY);
  }).on('pointerup.tuaRoom pointercancel.tuaRoom pointerleave.tuaRoom', homeRoomSelector, () => {
    if (panelEl.classList.contains('tua-docked')) finishRoomLongPress();
  });
  $('#tua-home').on('scroll.tuaRoom', () => {
    if (panelEl.classList.contains('tua-docked')) cancelRoomLongPress();
  });
  $('#tua-collapse').on('click', (e) => { e.preventDefault(); e.stopPropagation(); setPanelCollapsed(true); });
  $('#tua-collapsed-button').on('click', (e) => { e.preventDefault(); e.stopPropagation(); if (collapsedButtonSuppressClick) { collapsedButtonSuppressClick = false; return; } void openPanelWhenReady({ expand: true }); });
  const guideButton = document.querySelector('#tua-room-guide');
  if (guideButton) {
      guideButton.setAttribute('aria-label', guideButton.title = /^ko/i.test(ctx()?.getCurrentLocale?.()) ? '사용 안내' : 'User guide');
      Object.assign(guideButton.parentElement.style,{display:'flex',alignItems:'center',gap:'6px'});
      guideButton.style.cssText = 'flex:0 0 auto;margin-inline-start:auto;margin-block:0;padding:0;min-width:1.8em;width:1.8em;height:1.8em;border:0;background:transparent;box-shadow:none;color:inherit;';
      guideButton.onclick = () => openQuickGuide('room');
  }
  $('#tua-settings-open').on('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hideRoomContextMenu();
    closeRoomList();
    closeModePicker();
    const settingsPanel = $('#tua-in-panel-settings');
    settingsPanel.toggleClass('open');
    const open = settingsPanel.hasClass('open');
    panelEl?.classList.toggle('tua-home-settings-open', homeVisible && open);
    if (open) hydratePanelSettingsUI();
    else if (homeVisible && homeRenderPending) renderHome();
  });
  $('#tua-active-room-title')
    .on('click', (e) => {
      e.preventDefault();
      if (roomContextSuppressClick) { roomContextSuppressClick = false; return; }
      hideRoomContextMenu();
      closeSettingsPanel();
      closeModePicker();
      toggleRoomList();
      if (e.detail === 0 && panelEl.classList.contains('tua-docked')) {
        panelEl.querySelector('#tua-home-search')?.focus({ preventScroll: true });
      }
    })
    .on('contextmenu', (e) => {
      e.preventDefault();
      cancelRoomLongPress();
      openRoomContextMenuForRoom(activeRoomId, e.clientX, e.clientY);
    })
    .on('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.pointerType === 'mouse' && e.buttons !== 1) return;
      scheduleRoomLongPress(activeRoomId, e.clientX, e.clientY);
    })
    .on('pointermove', e => moveRoomLongPress(e.clientX, e.clientY))
    .on('pointerup pointercancel pointerleave', finishRoomLongPress);
  $('#tua-new-room').on('click', (e) => { e.preventDefault(); hideRoomContextMenu(); closeSettingsPanel(); closeRoomList(); toggleModePicker(); });
  $('#tua-room-list, #tua-home').on('keydown', e => {
    if (e.key !== 'Escape' || !panelEl.classList.contains('tua-dock-menu-open')) return;
    e.preventDefault();
    e.stopPropagation();
    closeRoomList();
    panelEl.querySelector('#tua-dock-menu').focus({ preventScroll: true });
  });
  $('#tua-roombar-toggle').on('click', (e) => { e.preventDefault(); e.stopPropagation(); toggleRoomActionsCollapsed(); });
  $('#tua-delete-room').on('click', () => { hideRoomContextMenu(); closeSettingsPanel(); closeRoomList(); closeModePicker(); if (confirm(uiText('dialog.deleteRoom'))) deleteRoom(activeRoomId); });
  $('#tua-pin-room').on('click', () => { closeSettingsPanel(); toggleActiveRoomPinned(); });
  $('#tua-send').on('click', (e) => { e.preventDefault(); e.stopPropagation(); closeSettingsPanel(); closeRoomList(); closeModePicker(); sendCurrentInput(); });
  $('#tua-input').on('focus click', () => { closeSettingsPanel(); closeRoomList(); closeModePicker(); });
  $('#tua-input').on('keydown', handleComposerKeydown);
  $('#tua-input').on('input', function () {
    if (composerDraftKey) {
      if (this.value) roomDrafts.set(composerDraftKey, this.value);
      else roomDrafts.delete(composerDraftKey);
    }
    autoGrowInput();
  });
  $('#tua-panel-tokens,#tua-panel-recent,#tua-panel-memory,#tua-panel-font,#tua-panel-user-nickname').on('change blur', readPanelSettingsUI);
  $('#tua-panel-avatar-size').on('input', function () {
    const size = clampInt(this.value, 18, 48, DEFAULT_SETTINGS.speakerAvatarSize);
    $('#tua-panel-avatar-size-value').text(size + 'px');
    this.style.setProperty('--tua-avatar-slider-progress', ((size - 18) / 30 * 100) + '%');
    document.documentElement.style.setProperty('--tua-speaker-avatar-size', size + 'px');
  }).on('change', readPanelSettingsUI);
  $('#tua-panel-sentence-count,#tua-panel-output-language').on('change', readPanelSettingsUI);
  $('#tua-panel-include-preset,#tua-panel-include-lorebook,#tua-panel-include-extension-memory,#tua-panel-fixed-scrollbar,#tua-panel-send-on-enter').on('change', readPanelSettingsUI);
  $('#tua-panel-voice-note').on('change input', function (event) {
    if (getRoomMode() === 'groupTalk') return;
    const next = String(this.value || '');
    if (next !== getVoiceNote()) setVoiceNote(next);
    if (event.type === 'change') void flushVoiceNoteSave().catch(() => undefined);
  });
  $('#tua-group-output,#tua-group-memory-messages,#tua-group-include-preset').on('change', saveGroupPanelOptions);
  $('#tua-group-ref-recent,#tua-group-ref-lore,#tua-group-ref-extension').on('change', saveGroupPanelOptions);
  $('#tua-group-edit-members').on('click', () => {
    if (generationInFlight || groupStartPending) return;
    closeSettingsPanel(); renderGroupCharacterPicker(getActiveRoom());
  });
  $('#tua-group-link-current').on('click', () => void linkGroupToCurrentRp());
  $('#tua-group-unlink').on('click', () => void unlinkGroupRp());
  $('#tua-group-show-all').on('click', () => {
    const task = activeGenerationTask;
    if (task?.kind === 'group' && task.phase === 'delivery') {
      task.revealAll = true; task.resolveDelivery?.();
    }
  });
  $('.tua-theme-buttons button').on('click', function(e) {
    e.preventDefault();
    const key = $(this).data('theme');
    if (!THEMES[key]) return;
    const st = getSettings();
    st.theme = key;
    saveSettings();
    hydratePanelSettingsUI();
    applyVisualSettings();
    setStatus(`테마를 ${getTheme().label}(으)로 변경했습니다.`);
  });
  $('#tua-preview-context').on('click', showLastRequestPreview);
  $('#tua-data-scope-select').on('change', function () {
    setDataManageScope($(this).val());
  });
  $('#tua-export-rooms').on('click', () =>
    dataManageScope === 'guest' ? exportGuestRooms() : dataManageScope === 'group' ? exportGroupRooms() : exportCurrentCharacterRooms());
  $('#tua-import-rooms').on('click', () => {
    $(dataManageScope === 'guest' ? '#tua-import-guest-file' : dataManageScope === 'group' ? '#tua-import-group-file' : '#tua-import-file').trigger('click');
  });
  $('#tua-import-file').on('change', importCurrentCharacterRooms);
  $('#tua-import-guest-file').on('change', importGuestRooms);
  $('#tua-import-group-file').on('change', importGroupRooms);
  $('#tua-reset-all-rooms').on('click', () =>
    dataManageScope === 'guest' ? resetGuestRooms() : dataManageScope === 'group' ? resetGroupRooms() : resetAllRoomsForCurrentCharacter());
  $('#tua-messages').on('click', () => { closeSettingsPanel(); closeRoomList(); closeModePicker(); })
    .on('scroll.tuaPressCancel', cancelMessageLongPress);
  const messages = document.getElementById('tua-messages');
  bindMessagePressHandlers(messages);
  bindVariantNavigationHandlers(messages);

  panelInteractionController = new AbortController();
  makePanelDraggable();
  makePanelResizable();
  const grip = panelEl.querySelector('#tua-dock-resize');
  panelEl.querySelector('.tua-header').addEventListener('pointerdown', startDockResize, { signal: panelInteractionController.signal });
  grip.addEventListener('keydown', resizeDockFromKeyboard, { signal: panelInteractionController.signal });
}

function updatePanelResizeObservation() {
  const target = canRenderPanel() ? (dockHost ? document.getElementById('form_sheld') : panelEl) : null;
  if (target === resizeObservationTarget) return;
  resizeObserver?.disconnect();
  resizeObservationTarget = target;
  if (!target || !window.ResizeObserver) return;
  if (!resizeObserver) {
    resizeObserver = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry || entry.target !== resizeObservationTarget || !canRenderPanel()) return;
      if (dockHost) {
        // Native auto-grow and Quick Reply can resize the RP composer without a viewport event.
        schedulePanelViewportRepair();
        return;
      }
      if (resizingPanel || isPanelSizeInputFocused()) return;
      const s = getSettings();
      const rect = entry.contentRect;
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (isCompactViewport() || isPanelViewportConstrained()) return;
      if (Math.abs(width - s.panelWidth) > 6 || Math.abs(height - s.panelHeight) > 6) {
        const next = normalizePanelSize(width, height, false);
        s.panelWidth = next.width;
        s.panelHeight = next.height;
        saveSettings();
        hydratePanelSettingsUI();
      }
    });
  }
  resizeObserver.observe(target);
}



function makePanelResizable() {
  if (!panelEl || panelEl.dataset.resizeReady === '1') return;
  panelEl.dataset.resizeReady = '1';
  const handle = panelEl.querySelector('#tua-resize-handle');
  const signal = panelInteractionController.signal;
  if (!handle) return;
  let gesture = null;
  signal.addEventListener('abort', () => gesture?.abort(), { once: true });

  const startResize = (e) => {
    if (panelEl.classList.contains('tua-collapsed') || resizingPanel || draggingPanel || (e.button !== undefined && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = panelEl.getBoundingClientRect();
    resizingPanel = {
      startX: e.clientX,
      startY: e.clientY,
      startWidth: rect.width,
      startHeight: rect.height,
      pointerId: e.pointerId
    };
    panelEl.classList.add('tua-resizing');
    document.body.classList.add('tua-panel-resizing-body');
    try { handle.setPointerCapture?.(e.pointerId); } catch {}
    gesture = new AbortController();
    const options = { signal: gesture.signal };
    window.addEventListener('pointermove', moveResize, options);
    window.addEventListener('pointerup', endResize, options);
    window.addEventListener('pointercancel', endResize, options);
    window.addEventListener('blur', endResize, options);
  };

  const moveResize = (e) => {
    if (!resizingPanel || resizingPanel.pointerId !== e.pointerId) return;
    e.preventDefault();
    const width = resizingPanel.startWidth + (e.clientX - resizingPanel.startX);
    const height = resizingPanel.startHeight + (e.clientY - resizingPanel.startY);
    const next = normalizePanelSize(width, height, false);
    document.documentElement.style.setProperty('--tua-panel-width', `${next.width}px`);
    document.documentElement.style.setProperty('--tua-panel-height', `${next.height}px`);
    if (getSettings().panelLeft != null && getSettings().panelTop != null && Number.isFinite(Number(getSettings().panelLeft)) && Number.isFinite(Number(getSettings().panelTop))) {
      const pos = clampPanelPosition(getSettings().panelLeft, getSettings().panelTop);
      panelEl.style.left = `${pos.left}px`;
      panelEl.style.top = `${pos.top}px`;
    }
  };

  const endResize = (e) => {
    if (!resizingPanel || (e.type !== 'blur' && resizingPanel.pointerId !== e.pointerId)) return;
    const rect = e.type === 'blur' ? panelEl.getBoundingClientRect() : null;
    const width = rect?.width ?? resizingPanel.startWidth + (e.clientX - resizingPanel.startX);
    const height = rect?.height ?? resizingPanel.startHeight + (e.clientY - resizingPanel.startY);
    resizingPanel = null;
    gesture?.abort();
    gesture = null;
    panelEl.classList.remove('tua-resizing');
    document.body.classList.remove('tua-panel-resizing-body');
    applyPanelSize(width, height, 'drag');
  };

  handle.addEventListener('pointerdown', startResize, { signal });
}

function getViewportBounds() {
  const vv = window.visualViewport;
  const width = Number(vv?.width) || Number(window.innerWidth) || PANEL_DEFAULT_WIDTH;
  const height = Number(vv?.height) || Number(window.innerHeight) || PANEL_DEFAULT_HEIGHT;
  const left = Number(vv?.offsetLeft) || 0;
  const top = Number(vv?.offsetTop) || 0;
  return { left, top, width, height };
}

function getPanelViewportMargin() {
  return 0;
}

function clampPanelPosition(left, top, bounds = getViewportBounds()) {
  const s = getSettings();
  const panel = panelEl;
  if (!panel) return { left, top };
  const rect = panel.getBoundingClientRect();
  const margin = getPanelViewportMargin();
  const w = Math.min(rect.width || s.panelWidth || PANEL_DEFAULT_WIDTH, Math.max(1, bounds.width - margin * 2));
  const h = Math.min(rect.height || s.panelHeight || PANEL_DEFAULT_HEIGHT, Math.max(1, bounds.height - margin * 2));
  const minLeft = bounds.left + margin;
  const minTop = bounds.top + margin;
  const maxLeft = Math.max(minLeft, bounds.left + bounds.width - w - margin);
  const maxTop = Math.max(minTop, bounds.top + bounds.height - h - margin);
  let nextLeft = Math.max(minLeft, Math.min(Number.isFinite(Number(left)) ? Number(left) : minLeft, maxLeft));
  let nextTop = Math.max(minTop, Math.min(Number.isFinite(Number(top)) ? Number(top) : minTop, maxTop));
  return {
    left: nextLeft,
    top: nextTop
  };
}

function applyPanelPosition() {
  if (!panelEl?.classList.contains('tua-visible')) return;
  const s = getSettings();
  const saved = s.panelLeft != null && s.panelTop != null && s.panelLeft !== '' && s.panelTop !== ''
    && Number.isFinite(Number(s.panelLeft)) && Number.isFinite(Number(s.panelTop));
  // Anchor to the viewport and use the same clamping as a dragged window.
  // SillyTavern's transformed root can have a different bottom on mobile.
  const bounds = getViewportBounds();
  const left = saved ? s.panelLeft : bounds.left + bounds.width;
  const top = saved ? s.panelTop : bounds.top + bounds.height;
  const pos = clampPanelPosition(left, top, bounds);
  panelEl.style.left = `${pos.left}px`;
  panelEl.style.top = `${pos.top}px`;
  panelEl.style.right = 'auto';
  panelEl.style.bottom = 'auto';
}

function makePanelDraggable() {
  if (!panelEl || panelEl.dataset.draggableReady === '1') return;
  panelEl.dataset.draggableReady = '1';
  const header = panelEl.querySelector('.tua-header');
  const collapsedButton = panelEl.querySelector('#tua-collapsed-button');
  const signal = panelInteractionController.signal;
  let gesture = null;
  signal.addEventListener('abort', () => gesture?.abort(), { once: true });

  const startDrag = (clientX, clientY, pointerId, originalEvent, options = {}) => {
    if (panelEl.classList.contains('tua-docked')) return;
    if (draggingPanel || resizingPanel || (originalEvent?.button !== undefined && originalEvent.button !== 0)) return;
    if (!options.allowButton && originalEvent?.target?.closest?.('button, select, input, textarea')) return;
    const rect = panelEl.getBoundingClientRect();
    draggingPanel = {
      offsetX: clientX - rect.left,
      offsetY: clientY - rect.top,
      startX: clientX,
      startY: clientY,
      pointerId,
      moved: false,
      collapsedButton: !!options.collapsedButton
    };
    panelEl.classList.add('tua-dragging');
    document.body.classList.add('tua-panel-dragging-body');
    gesture = new AbortController();
    const listeners = { signal: gesture.signal };
    if (pointerId.startsWith('touch')) {
      document.addEventListener('touchmove', moveTouchDrag, { passive: false, ...listeners });
      document.addEventListener('touchend', endDrag, listeners);
      document.addEventListener('touchcancel', endDrag, listeners);
    } else {
      document.addEventListener('mousemove', moveMouseDrag, listeners);
      document.addEventListener('mouseup', endDrag, listeners);
    }
    window.addEventListener('blur', endDrag, listeners);
    if (originalEvent?.preventDefault) originalEvent.preventDefault();
  };

  const moveDrag = (clientX, clientY, originalEvent) => {
    if (!draggingPanel) return;
    if (Math.abs(clientX - draggingPanel.startX) > 3 || Math.abs(clientY - draggingPanel.startY) > 3) draggingPanel.moved = true;
    const pos = clampPanelPosition(clientX - draggingPanel.offsetX, clientY - draggingPanel.offsetY);
    panelEl.style.left = `${pos.left}px`;
    panelEl.style.top = `${pos.top}px`;
    panelEl.style.right = 'auto';
    panelEl.style.bottom = 'auto';
    if (originalEvent?.preventDefault) originalEvent.preventDefault();
  };

  const endDrag = e => {
    if (!draggingPanel) return;
    gesture?.abort();
    gesture = null;
    const wasCollapsedButton = draggingPanel.collapsedButton;
    const moved = draggingPanel.moved;
    const wasCollapsedButtonDrag = wasCollapsedButton && moved;
    const shouldOpenCollapsedButton = wasCollapsedButton && !moved && !['blur', 'touchcancel'].includes(e.type);
    const rect = panelEl.getBoundingClientRect();
    const pos = clampPanelPosition(rect.left, rect.top);
    const s = getSettings();
    s.panelLeft = Math.round(pos.left);
    s.panelTop = Math.round(pos.top);
    saveSettings();
    panelEl.classList.remove('tua-dragging');
    document.body.classList.remove('tua-panel-dragging-body');
    draggingPanel = null;
    if (wasCollapsedButtonDrag) {
      collapsedButtonSuppressClick = true;
      clearTimeout(collapsedSuppressTimer);
      collapsedSuppressTimer = window.setTimeout(() => { collapsedButtonSuppressClick = false; collapsedSuppressTimer = null; }, 350);
      return;
    }
    if (shouldOpenCollapsedButton) {
      collapsedButtonSuppressClick = true;
      void openPanelWhenReady({ expand: true });
      clearTimeout(collapsedSuppressTimer);
      collapsedSuppressTimer = window.setTimeout(() => { collapsedButtonSuppressClick = false; collapsedSuppressTimer = null; }, 350);
    }
  };

  const moveMouseDrag = e => moveDrag(e.clientX, e.clientY, e);
  const moveTouchDrag = e => {
    const t = e.touches?.[0];
    if (t) moveDrag(t.clientX, t.clientY, e);
  };
  if (header) header.addEventListener('mousedown', (e) => startDrag(e.clientX, e.clientY, 'mouse', e), { signal });
  if (collapsedButton) collapsedButton.addEventListener('mousedown', (e) => startDrag(e.clientX, e.clientY, 'mouse-collapsed', e, { allowButton: true, collapsedButton: true }), { signal });

  if (header) header.addEventListener('touchstart', (e) => {
    const t = e.touches?.[0];
    if (!t) return;
    startDrag(t.clientX, t.clientY, 'touch', e);
  }, { passive: false, signal });
  if (collapsedButton) collapsedButton.addEventListener('touchstart', (e) => {
    const t = e.touches?.[0];
    if (!t) return;
    startDrag(t.clientX, t.clientY, 'touch-collapsed', e, { allowButton: true, collapsedButton: true });
  }, { passive: false, signal });
}


function closeSettingsPanel() {
  const wasOpen = panelEl?.classList.contains('tua-home-settings-open');
  $('#tua-in-panel-settings').removeClass('open');
  panelEl?.classList.remove('tua-home-settings-open');
  if (wasOpen && homeVisible && homeRenderPending) renderHome();
}

function closeRoomList() {
  toggleRoomList(false);
}

function closeModePicker() {
  const wasOpen = panelEl?.classList.contains('tua-home-choosing-mode');
  $('#tua-mode-picker').removeClass('open');
  panelEl?.classList.remove('tua-home-choosing-mode');
  modePickerTargetRoomId = null;
  if (wasOpen && homeVisible && homeRenderPending) renderHome();
}

function toggleModePicker(force, targetRoomId = null) {
  const picker = $('#tua-mode-picker');
  if (!picker.length) return;
  modePickerTargetRoomId = targetRoomId && roomState.rooms.some(room => room.id === targetRoomId) ? targetRoomId : null;
  const open = typeof force === 'boolean' ? force : !picker.hasClass('open');
  if (open) renderModePicker();
  picker.toggleClass('open', open);
  panelEl?.classList.toggle('tua-home-choosing-mode', homeVisible && open);
  if (!open && homeVisible && homeRenderPending) renderHome();
}

function renderModePicker() {
  const picker = $('#tua-mode-picker');
  if (!picker.length) return;
  picker.removeClass('tua-group-picker').addClass('tua-mode-selection');
  picker.empty();
  const targetRoom = modePickerTargetRoomId ? roomState.rooms.find(room => room.id === modePickerTargetRoomId) : null;
  const showHomeBack = homeVisible && !targetRoom;
  const heading = $('<div class="tua-mode-picker-heading"></div>');
  if (showHomeBack) {
    heading.append(`<button type="button" id="tua-home-picker-back" class="tua-home-picker-back" title="${uiHtml('home.back')}" aria-label="${uiHtml('home.back')}"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i></button>`);
  }
  heading.append(`<div class="tua-mode-picker-heading-copy"><div class="tua-mode-picker-title">${targetRoom ? uiHtml('room.changeModeTitle', targetRoom.title || uiText('room.name')) : uiHtml('home.newChat')}</div><div class="tua-mode-picker-subtitle">${uiHtml(targetRoom ? 'modePicker.changeSubtitle' : 'modePicker.subtitle')}</div></div>`);
  picker.append(heading);
  if (showHomeBack) picker.find('#tua-home-picker-back').on('click', closeModePicker);
  const sections = [
    { title: 'modePicker.general', keys: ['kongtalk', 'guestOoc', 'groupTalk'] },
    { title: 'modePicker.rp', keys: ['rpAssistant', 'parallelClassic', 'parallel'] },
  ];
  const icons = { kongtalk: '💬', guestOoc: '🛎️', groupTalk: '👥', rpAssistant: '🧭', parallelClassic: '🎬', parallel: '🙃' };
  for (const section of sections) {
    const buttons = $('<div class="tua-mode-picker-buttons"></div>');
    for (const key of section.keys) {
      if (targetRoom && (key === 'guestOoc' || key === 'groupTalk')) continue;
      const active = targetRoom && getRoomMode(targetRoom) === key ? ' active' : '';
      const titleKey = key === 'parallelClassic' ? 'modePicker.title.parallelClassic' : key === 'parallel' ? 'modePicker.title.parallel' : 'mode.' + key;
      buttons.append(`<button type="button" class="tua-mode-card${active}" data-mode="${escapeHtml(key)}"${active ? ' aria-current="true"' : ''}><span class="tua-mode-card-icon" aria-hidden="true">${icons[key]}</span><span class="tua-mode-card-copy"><span class="tua-mode-card-title">${uiHtml(titleKey)}</span><span class="tua-mode-card-desc">${uiHtml('modePicker.desc.' + key)}</span></span><i class="fa-solid fa-chevron-right tua-mode-card-chevron" aria-hidden="true"></i></button>`);
    }
    if (!buttons.children().length) continue;
    const sectionEl = $('<section class="tua-mode-picker-section"></section>');
    sectionEl.append(`<div class="tua-mode-picker-section-title">${uiHtml(section.title)}</div>`);
    sectionEl.append(buttons);
    picker.append(sectionEl);
  }
  picker.find('button[data-mode]').on('click', async function () {
    const button = $(this);
    if (button.data('busy')) return;
    button.data('busy', true).prop('disabled', true);
    try {
      const modeKey = migrateModeKey(button.data('mode'));
      const targetRoomId = modePickerTargetRoomId;
      if (targetRoomId) {
        closeModePicker();
        setRoomModeById(targetRoomId, modeKey);
      } else if (modeKey === 'guestOoc') {
        renderGuestCharacterPicker();
      } else if (modeKey === 'groupTalk') {
        renderGroupCharacterPicker();
      } else {
        await createRoomWithModeIntro(modeKey);
      }
    } finally {
      button.data('busy', false).prop('disabled', false);
    }
  });
}

function getInstalledGuestCharacters() {
  const characters = ctx().characters;
  const entries = Array.isArray(characters) ? characters : Object.values(characters || {});
  const unique = new Map();
  for (const character of entries) {
    if (!character) continue;
    const key = getCharKey(character);
    if (key && key !== 'no-character' && !unique.has(key)) unique.set(key, { key, name: getCharName(character) });
  }
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

function rememberRecentGuest(characterKey) {
  const settings = getSettings();
  const key = String(characterKey || '');
  if (!key) return;
  settings.guestRecentCharacters = [key, ...settings.guestRecentCharacters.filter(item => item !== key)].slice(0, 5);
  saveSettings();
}

function renderGuestCharacterPicker() {
  const picker = $('#tua-mode-picker');
  if (!picker.length) return;
  picker.removeClass('tua-mode-selection');
  const characters = getInstalledGuestCharacters();
  if (!characters.length) {
    picker.empty().append(`<div class="tua-mode-picker-title">${uiHtml('guest.noCharacters')}</div>`);
    picker.append(`<button id="tua-guest-back" class="tua-guest-back" type="button">${uiHtml('guest.back')}</button>`);
    picker.find('#tua-guest-back').on('click', renderModePicker);
    return;
  }
  const recentKeys = getSettings().guestRecentCharacters.slice(0, 5);
  const recent = recentKeys.map(key => characters.find(item => item.key === key)).filter(Boolean);
  let expanded = recent.length === 0;
  picker.empty();
  picker.append(`<div class="tua-mode-picker-title">${uiHtml('guest.selectTitle')}</div>`);
  picker.append(`<input id="tua-guest-search" class="tua-guest-search" type="search" placeholder="${uiHtml('guest.search')}" aria-label="${uiHtml('guest.search')}">`);
  picker.append('<div id="tua-guest-caption" class="tua-guest-caption"></div>');
  picker.append('<div id="tua-guest-results" class="tua-guest-results" role="list"></div>');
  picker.append('<button id="tua-guest-more" class="tua-guest-more" type="button"></button>');
  picker.append(`<button id="tua-guest-back" class="tua-guest-back" type="button">${uiHtml('guest.back')}</button>`);

  const renderResults = () => {
    const query = String($('#tua-guest-search').val() || '').trim().toLocaleLowerCase();
    const showAll = expanded || !!query;
    const entries = (showAll ? characters : recent).filter(item => item.name.toLocaleLowerCase().includes(query));
    $('#tua-guest-caption').text(showAll ? uiText('guest.allCount', entries.length) : uiText('guest.recentCount'));
    const results = $('#tua-guest-results');
    results.empty();
    for (const item of entries) {
      const button = $('<button type="button" class="tua-guest-option"></button>');
      button.text(item.name).attr('data-guest-key', item.key);
      results.append(button);
    }
    if (!entries.length) results.append(`<div class="tua-guest-empty">${uiHtml('guest.noMatch')}</div>`);
    $('#tua-guest-more').toggle(!query && recent.length > 0).text(uiText(expanded ? 'guest.showRecent' : 'guest.showAll'));
  };
  $('#tua-guest-search').on('input', renderResults);
  $('#tua-guest-more').on('click', () => { expanded = !expanded; renderResults(); });
  $('#tua-guest-back').on('click', renderModePicker);
  $('#tua-guest-results').on('click', 'button[data-guest-key]', async function () {
    const button = $(this);
    if (button.prop('disabled')) return;
    const key = String(button.attr('data-guest-key') || '');
    picker.find('button').prop('disabled', true);
    try {
      await createGuestOocRoom(key);
    } catch (error) {
      console.error('[Konggomul] guest room creation failed', error);
      alert(uiText('dialog.guestCreateFailed', uiErrorDetail(error)));
      picker.find('button').prop('disabled', false);
    }
  });
  picker.addClass('open');
  renderResults();
  $('#tua-guest-search').trigger('focus');
}

async function createGuestOocRoom(characterKey) {
  const selected = getInstalledGuestCharacters().find(item => item.key === characterKey);
  if (!selected) throw uiError('dialog.missingGuest');
  if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
  const loaded = await loadRooms({ storageKey: GUEST_ROOM_STORE_KEY, skipRender: true });
  if (!loaded || !await ensureGuestVoiceNoteOwner({mode:'guestOoc',guestCharacterKey:selected.key})) throw uiError('dialog.guestStoreFailed');
  const room = createRoom(false, 'guestOoc', false);
  room.guestCharacterKey = selected.key;
  room.guestCharacterName = selected.name;
  room.personaBinding = getCurrentGuestPersonaBinding();
  room.title = selected.name + ' · ' + uiText('mode.guestOoc');
  const now = Date.now();
  room.messages.push({ id: 'msg_intro_guest_' + now, role: 'assistant', content: getKongtalkIntroIcon(), at: now });
  rememberRecentGuest(selected.key);
  await saveRooms();
  rememberLastActiveRoom();
  leaveHomeForRoom();
  closeModePicker();
  closeRoomList();
  closeSettingsPanel();
  renderAll();
  setPanelVisible(true);
  scrollMessagesToBottom();
  $('#tua-input').trigger('focus');
  return room;
}


function renderGroupCharacterPicker(editRoom = null) {
  if (generationInFlight || groupStartPending) return;
  const picker = $('#tua-mode-picker');
  picker.removeClass('tua-mode-selection');
  const characters = getInstalledGuestCharacters();
  const editing = !!editRoom && getRoomMode(editRoom) === 'groupTalk';
  const selected = new Set(editing ? editRoom.groupCharacterKeys : []);
  for (const key of selected) if (!characters.some(item => item.key === key)) characters.push({ key, name: key + ' (' + uiText('guest.missing') + ')' });
  picker.empty();
  picker.append('<div class="tua-mode-picker-title">' + uiHtml(editing ? 'group.editMembers' : 'group.title') + '</div>');
  if (!editing) picker.append('<label class="tua-group-field">' + uiHtml('group.name')
    + '<input type="text" id="tua-group-name" maxlength="90" placeholder="' + uiHtml('group.namePlaceholder') + '"></label>');
  picker.append('<div class="tua-group-search-wrap">'
    + '<input id="tua-group-search" class="tua-guest-search" type="search" placeholder="' + uiHtml('group.search') + '">'
    + '<button type="button" id="tua-group-search-clear" title="' + uiHtml('group.clearSearch')
    + '" aria-label="' + uiHtml('group.clearSearch') + '">×</button></div>');
  picker.append('<div class="tua-guest-caption" id="tua-group-count"></div>');
  picker.append('<div class="tua-guest-results tua-group-results" id="tua-group-results"></div>');
  // Reference switches are configured once in Group Talk Advanced Settings.
  // Character invitations and RP references remain individual to this room.
  picker.append('<div class="tua-group-picker-actions"><button type="button" id="tua-group-back">' + uiHtml('group.cancel') + '</button>'
    + '<button type="button" id="tua-group-submit">' + uiHtml(editing ? 'group.save' : 'group.create') + '</button></div>');
  const redraw = () => {
    const query = String($('#tua-group-search').val() || '').trim().toLocaleLowerCase();
    $('#tua-group-search-clear').toggle(!!query);
    const results = $('#tua-group-results').empty();
    for (const character of characters.filter(c => c.name.toLocaleLowerCase().includes(query))) {
      const option = $('<label class="tua-group-character"></label>');
      const check = $('<input type="checkbox">').val(character.key).prop('checked', selected.has(character.key));
      option.append(check).append($('<span></span>').text(character.name));
      if (character.key === getCharKey()) option.append($('<small></small>').text(uiText('group.current')));
      results.append(option);
    }
    if (!results.children().length) results.append('<div class="tua-guest-empty">' + uiHtml('guest.noMatch') + '</div>');
    $('#tua-group-count').text(uiText('group.count', selected.size));
    $('#tua-group-submit').prop('disabled', selected.size < 2);
  };
  picker.off('.tuaGroup');
  picker.on('input.tuaGroup search.tuaGroup', '#tua-group-search', redraw);
  picker.on('click.tuaGroup', '#tua-group-search-clear', event => {
    event.preventDefault();
    const input = $('#tua-group-search');
    input.val('');
    redraw();
    input.trigger('focus');
  });
  picker.on('change.tuaGroup', '#tua-group-results input[type=checkbox]', function() {
    const key = String($(this).val() || '');
    if (this.checked) selected.add(key); else selected.delete(key);
    $('#tua-group-count').text(uiText('group.count', selected.size));
    $('#tua-group-submit').prop('disabled', selected.size < 2);
  });
  picker.on('click.tuaGroup', '#tua-group-back', () => {
    if (editing) closeModePicker(); else renderModePicker();
  });
  picker.on('click.tuaGroup', '#tua-group-submit', async function() {
    if (generationInFlight || groupStartPending) return;
    if (selected.size < 2) return alert(uiText('group.minimum'));
    const button = $(this).prop('disabled', true);
    try {
      if (editing) {
        if (roomStateCharKey !== GROUP_ROOM_STORE_KEY) return;
        const room = roomState.rooms.find(r => r.id === editRoom.id);
        if (!room) return;
        room.groupCharacterKeys = [...selected];
        room.updatedAt = Date.now();
        await saveRooms();
        closeModePicker(); renderAll();
      } else {
        const name = String($('#tua-group-name').val() || '').trim() || uiText('mode.groupTalk');
        await createGroupTalkRoom(name, [...selected], getGlobalGroupSettings());
      }
    } catch (error) {
      console.error('[Konggomul] group picker failed', error);
      alert(uiText('group.operationFailed', uiErrorDetail(error)));
      button.prop('disabled', false);
    }
  });
  picker.addClass('open tua-group-picker');
  redraw();
  // Avoid iOS auto-focus shifting a nested flex scroller before its first paint.
  const list = document.getElementById('tua-group-results');
  if (list) list.scrollTop = 0;
  if (window.matchMedia?.('(pointer: fine)').matches) $('#tua-group-search').trigger('focus');
}

async function createGroupTalkRoom(name, keys, options) {
  const installed = getInstalledGuestCharacters();
  const chosen = [...new Set(keys)].filter(key => installed.some(character => character.key === key));
  if (chosen.length < 2 || chosen.length !== new Set(keys).size) throw uiError('group.missing');
  if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
  const loaded = await loadRooms({ storageKey: GROUP_ROOM_STORE_KEY, skipRender: true });
  if (!loaded) throw uiError('group.storeFailed');
  const room = createRoom(false, 'groupTalk', false);
  Object.assign(room, groupRoomFields({
    groupCharacterKeys: chosen, groupOptions: {
      recentRp: options?.recentRp === true,
      lorebook: options?.lorebook === true,
      extensionMemory: options?.extensionMemory === true,
    },
    groupMemoryMessages: getGlobalGroupSettings().memoryMessages,
    groupOutputTokens: getGlobalGroupSettings().maxTokens,
  }));
  room.title = String(name || uiText('mode.groupTalk')).slice(0, 90);
  room.groupBinding = getCurrentGuestPersonaBinding();
  room.groupSeenContext = groupContextKey(room.groupBinding);
  room.groupSnapshot = { persona: groupPersonaText(), recent: '', lorebook: '', extensionMemory: '' };
  await refreshGroupReferenceSnapshot(room);
  await saveRooms();
  rememberLastActiveRoom();
  leaveHomeForRoom();
  closeModePicker(); closeRoomList(); closeSettingsPanel();
  renderAll(); setPanelVisible(true);
  $('#tua-input').trigger('focus');
  return getActiveRoom();
}

function saveGroupPanelOptions() {
  const settings = getGlobalGroupSettings();
  settings.maxTokens = clampInt($('#tua-group-output').val(), 100, 8000, GROUP_OUTPUT_DEFAULT);
  settings.memoryMessages = clampInt($('#tua-group-memory-messages').val(), 20, 320, GROUP_MEMORY_DEFAULT);
  settings.includePreset = $('#tua-group-include-preset').prop('checked') === true;
  settings.recentRp = $('#tua-group-ref-recent').prop('checked') === true;
  settings.lorebook = $('#tua-group-ref-lore').prop('checked') === true;
  settings.extensionMemory = $('#tua-group-ref-extension').prop('checked') === true;
  saveSettings();
  hydrateGroupPanelOptions();
}

function hydrateGroupPanelOptions() {
  const room = getActiveRoom();
  const group = getRoomMode(room) === 'groupTalk';
  const settings = getGlobalGroupSettings();
  panelEl?.classList.toggle('tua-group-active', group);
  $('#tua-group-room-management').toggle(group);
  $('#tua-personal-voice-note-wrap').toggle(!group);
  $('#tua-group-output').val(settings.maxTokens);
  $('#tua-group-memory-messages').val(settings.memoryMessages);
  $('#tua-group-include-preset').prop('checked', settings.includePreset === true);
  $('#tua-group-ref-recent').prop('checked', settings.recentRp === true);
  $('#tua-group-ref-lore').prop('checked', settings.lorebook === true);
  $('#tua-group-ref-extension').prop('checked', settings.extensionMemory === true);
  if (group) $('#tua-group-rp-label').text(uiText('group.linked',
    room?.groupReferenceDetached ? '—' : room?.groupBinding?.rpCharacterName || '—'));
  $('#tua-group-room-management button').prop('disabled', generationInFlight || groupStartPending);
}

async function linkGroupToCurrentRp() {
  const room = getActiveRoom();
  if (getRoomMode(room) !== 'groupTalk' || generationInFlight || groupStartPending) return;
  try {
    room.groupReferenceDetached = false;
    room.groupBinding = getCurrentGuestPersonaBinding();
    room.groupSeenContext = groupContextKey();
    await refreshGroupReferenceSnapshot(room);
    room.updatedAt = Date.now(); await saveRooms(); hydrateGroupPanelOptions();
  } catch (error) { alert(uiText('dialog.restoreError', uiErrorDetail(error))); }
}

async function unlinkGroupRp() {
  const room = getActiveRoom();
  if (getRoomMode(room) !== 'groupTalk' || generationInFlight || groupStartPending) return;
  room.groupReferenceDetached = true;
  room.groupBinding = getCurrentGuestPersonaBinding();
  room.groupSeenContext = groupContextKey();
  room.groupSnapshot = { persona: groupPersonaText(), recent: '', lorebook: '', extensionMemory: '' };
  room.updatedAt = Date.now(); await saveRooms(); hydrateGroupPanelOptions();
}


function applyRoomActionsCollapseState() {
  const settings = getSettings();
  const collapsed = settings.roomActionsCollapsed !== false;
  if (panelEl) panelEl.classList.toggle('tua-room-actions-collapsed', collapsed);
  const button = $('#tua-roombar-toggle');
  if (button.length) {
    button.html('<i class="fa-solid ' + (collapsed ? 'fa-ellipsis' : 'fa-chevron-left') + '" aria-hidden="true"></i>')
      .attr('title', uiText(collapsed ? 'panel.expandActions' : 'panel.collapseActions'))
      .attr('aria-label', uiText(collapsed ? 'panel.expandActions' : 'panel.collapseActions'));
  }
}

function setRoomActionsCollapsed(collapsed) {
  const s = getSettings();
  s.roomActionsCollapsed = !!collapsed;
  if (s.roomActionsCollapsed) closeModePicker();
  saveSettings();
  applyRoomActionsCollapseState();
}

function toggleRoomActionsCollapsed() {
  const current = getSettings().roomActionsCollapsed !== false;
  setRoomActionsCollapsed(!current);
}

// Unread state is visual and in-memory only. Never write it into room data.
function clearCollapsedUnreadReply() {
  panelEl?.classList.remove('tua-has-unread-reply', 'tua-unread-pulsing');
}

function markCollapsedUnreadReply() {
  if (!panelEl?.classList.contains('tua-visible') ||
      !panelEl.classList.contains('tua-collapsed') ||
      panelEl.classList.contains('tua-has-unread-reply')) return;
  panelEl.classList.add('tua-has-unread-reply', 'tua-unread-pulsing');
}

function setPanelCollapsed(collapsed) {
  if (collapsed && panelEl) {
    delete panelEl._tuaAccessRequest;
    panelEl.classList.remove('tua-access-pending');
  }
  if (collapsed && panelEl?.classList.contains('tua-docked')) {
    rememberDockScroll();
    closeRoomList();
  }
  const s = getSettings();
  s.collapsed = !!collapsed;
  saveSettings();
  if (panelEl) panelEl.classList.toggle('tua-collapsed', !!collapsed);
  refreshDockPlacement();
  syncPanelViewportRepairEvents();
  if (!collapsed) restoreDockScroll();
  updatePanelResizeObservation();
  if (!collapsed) clearCollapsedUnreadReply();
  else {
    cancelMessageLongPress();
    hideContextMenu();
    hideRoomContextMenu();
  }
}

async function exportCurrentCharacterRooms(ownerKey = getCharKey()) {
  try {
    if (!await ensureRoomOwnerLoaded(ownerKey)) return;
    const payload = {
      app: 'Konggomul Talk',
      version: EXTENSION_VERSION,
      exportedAt: new Date().toISOString(),
      characterKey: ownerKey,
      characterName: getRoomOwnerLabel(ownerKey),
      data: (roomStateCharKey === ownerKey ? roomState : getServerRoomStore()[ownerKey]) || { rooms: [] }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = ownerKey.replace(/[^a-zA-Z0-9가-힣_.-]/g, '_').slice(0, 120);
    a.href = url;
    a.download = `konggomul-talk-${safeName}-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatus('현재 캐릭터 대화를 내보냈습니다.');
  } catch (e) {
    console.error('[Konggomul] export failed', e);
    setStatus('내보내기에 실패했습니다.');
  }
}

function normalizeImportedRoomState(raw) {
  const imported = raw?.data && Array.isArray(raw.data.rooms) ? raw.data : raw;
  if (!imported || !Array.isArray(imported.rooms)) throw uiError('dialog.invalidBackup');
  const roomIds = new Set();
  for (const room of imported.rooms) {
    if (!room || typeof room !== 'object' || Array.isArray(room)) throw uiError('dialog.invalidBackup');
    if (room.id != null && roomIds.has(String(room.id))) throw uiError('dialog.invalidBackup');
    if (room.id != null) roomIds.add(String(room.id));
    const messageIds = new Set();
    if (room.messages != null && !Array.isArray(room.messages)) throw uiError('dialog.invalidBackup');
    for (const message of room.messages || []) {
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw uiError('dialog.invalidBackup');
      if (message.id != null && messageIds.has(String(message.id))) throw uiError('dialog.invalidBackup');
      if (message.id != null) messageIds.add(String(message.id));
    }
  }
  const next = {
    rooms: imported.rooms.map(room => ({
      id: String(room.id || ('room_' + Date.now() + '_' + Math.random().toString(16).slice(2))),
      title: String(room.title || defaultRoomTitle(room.createdAt || Date.now(), room.mode)),
      createdAt: Number(room.createdAt || Date.now()),
      mode: RETIRED_MODE_KEYS.has(room.mode) ? room.mode : migrateModeKey(room.mode),
      pinned: !!room.pinned,
      ...(migrateModeKey(room.mode) === 'guestOoc' && room.guestCharacterKey ? { guestCharacterKey: String(room.guestCharacterKey), guestCharacterName: String(room.guestCharacterName || '') } : {}),
      ...(migrateModeKey(room.mode) === 'guestOoc' && normalizeGuestPersonaBinding(room.personaBinding) ? { personaBinding: normalizeGuestPersonaBinding(room.personaBinding) } : {}),
      ...(migrateModeKey(room.mode) === 'guestOoc' && Array.isArray(room.personaTransitions) ? { personaTransitions: room.personaTransitions } : {}),
      ...(migrateModeKey(room.mode) === 'groupTalk' ? {
        ...groupRoomFields(room),
        groupReferenceDetached: room.groupReferenceDetached === true,
        groupBinding: normalizeGuestPersonaBinding(room.groupBinding)
      } : {}),
      messages: Array.isArray(room.messages) ? room.messages.map(m => {
        const role = m.role === 'user' ? 'user' : 'assistant';
        const variantState = normalizeAssistantVariantState(role, m.content, m.variants, m.variantIndex);
        return {
          id: String(m.id || ('msg_' + Date.now() + '_' + Math.random().toString(16).slice(2))),
          role,
          content: variantState.content,
          at: Number(m.at || Date.now()),
          ...(variantState.variants ? { variants: variantState.variants, variantIndex: variantState.variantIndex } : {}),
          ...(m.error ? { error: true } : {}),
          ...(role === 'assistant' && m.speakerKey ? {
            speakerKey: String(m.speakerKey), speakerName: String(m.speakerName || '')
          } : {}),
          ...(role === 'user' && normalizeQuotedReference(m.quote) ? { quote: normalizeQuotedReference(m.quote) } : {})
        };
      }) : []
    })),
    voiceNote: typeof imported.voiceNote === 'string' ? imported.voiceNote : ''
  };
  if (!next.rooms.length) {
    next.rooms.push({ id: 'room_' + Date.now(), title: defaultRoomTitle(Date.now(), 'kongtalk'), createdAt: Date.now(), lastMessageAt: 0, mode: 'kongtalk', pinned: false, messages: [] });
  }
  return next;
}

function importCurrentCharacterRooms(e) {
  const input = e?.target;
  const file = input?.files?.[0];
  if (!file) return;
  const targetKey = getCharKey();
  const epoch = lifecycleEpoch, saveEpoch = persistenceEpoch;
  const current = () => lifecycleEnabled && roomFilesReady && !cleanInProgress && !groupStartPending && epoch === lifecycleEpoch && saveEpoch === persistenceEpoch && getCharKey() === targetKey;
  if (!confirm(uiText('dialog.importMainConfirm'))) {
    input.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      if (parsed.scope === 'guestOoc' || parsed.scope === 'groupTalk') throw uiError('dialog.guestBackupWrong');
      if (!current()) throw uiError('error.importContextChanged');
      const imported = normalizeImportedRoomState(parsed);
      if (imported.rooms.some(room => ['guestOoc', 'groupTalk'].includes(getRoomMode(room)))) throw uiError('dialog.invalidBackup');
      if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
      if (!current()) throw uiError('error.importContextChanged');
      if (!imported.rooms.length) imported.rooms = createResetRoomState(imported).rooms;
      const importedAt = Date.now();
      imported.resetAt = importedAt;
      imported.updatedAt = importedAt;
      imported.deletedRooms = {};
      imported.deletedMessages = {};
      for (const room of imported.rooms) room.updatedAt = Math.max(Number(room.updatedAt || 0), importedAt);
      const mainKey = targetKey;
      if (roomStateCharKey === mainKey) {
        roomState = imported;
        activeRoomId = roomState.rooms[0]?.id || null;
        await saveRooms();
      } else {
        await persistRoomSnapshot(mainKey, imported);
      }
      getSettings().roomVoiceNotes[mainKey] = imported.voiceNote;
      saveSettings();
      renderAll();
      setStatus('현재 캐릭터 대화를 가져왔습니다.');
    } catch (err) {
      console.error('[Konggomul] import failed', err);
      alert(uiText('dialog.mainImportFailed', uiErrorDetail(err)));
    } finally {
      input.value = '';
    }
  };
  reader.onerror = () => { input.value = ''; alert(uiText('error.invalidData')); };
  reader.onabort = () => { input.value = ''; };
  reader.readAsText(file);
}

function exportGuestRooms() {
  try {
    const settings = getSettings();
    const state = roomStateCharKey === GUEST_ROOM_STORE_KEY ? roomState : getServerRoomStore()[GUEST_ROOM_STORE_KEY];
    const payload = {
      app: 'Konggomul Talk',
      version: EXTENSION_VERSION,
      scope: 'guestOoc',
      exportedAt: new Date().toISOString(),
      data: state || { rooms: [] },
      guestVoiceNotes: settings.guestVoiceNotes,
      guestRecentCharacters: settings.guestRecentCharacters,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'konggomul-talk-guest-talk-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error('[Konggomul] guest export failed', error);
    alert(uiText('dialog.exportGuestFailed'));
  }
}

function importGuestRooms(event) {
  const input = event?.target;
  const file = input?.files?.[0];
  if (!file) return;
  if (!confirm(uiText('dialog.importGuestConfirm'))) {
    input.value = '';
    return;
  }
  const epoch = lifecycleEpoch, saveEpoch = persistenceEpoch;
  const current = () => lifecycleEnabled && roomFilesReady && !cleanInProgress && !groupStartPending && epoch === lifecycleEpoch && saveEpoch === persistenceEpoch;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      if (parsed.scope !== 'guestOoc' || !Array.isArray(parsed.data?.rooms)) throw uiError('dialog.invalidGuestBackup');
      if (!current()) throw uiError('error.importContextChanged');
      const imported = normalizeImportedRoomState(parsed);
      if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
      if (!current()) throw uiError('error.importContextChanged');
      if (parsed.data.rooms.length && imported.rooms.some(room => getRoomMode(room) !== 'guestOoc' || !room.guestCharacterKey)) throw uiError('dialog.invalidGuestBackup');
      imported.rooms = imported.rooms.filter(room => getRoomMode(room) === 'guestOoc' && room.guestCharacterKey);
      imported.updatedAt = Date.now();
      imported.resetAt = imported.updatedAt;
      imported.deletedRooms = {};
      imported.deletedMessages = {};
      const next = normalizeStoredRoomState(imported);
      const settings = getSettings();
      if (roomStateCharKey === GUEST_ROOM_STORE_KEY) {
        roomState = next;
        activeRoomId = getMostRecentRoomId(next) || null;
        await saveRooms();
        if (!roomState.rooms.length) await loadRooms({ storageKey: getCharKey() });
      } else {
        await persistRoomSnapshot(GUEST_ROOM_STORE_KEY, next);
      }
      if (parsed.guestVoiceNotes && typeof parsed.guestVoiceNotes === 'object' && !Array.isArray(parsed.guestVoiceNotes)) {
        settings.guestVoiceNotes = parsed.guestVoiceNotes;
      }
      if (Array.isArray(parsed.guestRecentCharacters)) settings.guestRecentCharacters = parsed.guestRecentCharacters.filter(item => typeof item === 'string').slice(0, 5);
      saveSettings();
      renderAll();
    } catch (error) {
      console.error('[Konggomul] guest import failed', error);
      alert(uiText('dialog.guestImportFailed', uiErrorDetail(error)));
    } finally {
      input.value = '';
    }
  };
  reader.onerror = () => { input.value = ''; alert(uiText('error.invalidData')); };
  reader.onabort = () => { input.value = ''; };
  reader.readAsText(file);
}


// Only files belonging to explicitly selected owner keys are removed. A
// pending-deletion list in the index makes an interrupted reset resumable.
async function saveVerifiedRoomResetSettings(index) {
  const settings = getSettings();
  for (const key of index.pendingDeletes || []) {
    const stored = await readRoomSnapshot(key, ctx());
    if (typeof stored?.data?.voiceNote === 'string' && stored.data.voiceNote) {
      settings.roomVoiceNotes[key] = stored.data.voiceNote;
    }
  }
  settings.characterRooms = {};
  if ((index.pendingDeletes || []).includes(settings.lastActiveRoom?.ownerKey)) {
    settings.lastActiveRoom = null;
    writeLastRoomMirror(null);
  }
  settings.roomFileStorage = {
    format: 'server-files-v1',
    legacyBackup: index.keys.length ? index.legacyBackup : '',
    keys: [...index.keys],
    legacyPendingCleanup: false,
    cleared: index.keys.length === 0,
  };
  await saveSillyTavernSettings();
  const response = await fetch('/api/settings/get', {
    method: 'POST', headers: ctx().getRequestHeaders(), body: '{}', cache: 'no-store',
  });
  if (!response.ok) throw new Error('Could not verify reset settings (' + response.status + ')');
  const saved = await response.json();
  const persisted = JSON.parse(saved.settings)?.extension_settings?.[MODULE_NAME];
  if (!persisted || persisted.roomFileStorage?.format !== 'server-files-v1' ||
      persisted.roomFileStorage?.cleared !== (index.keys.length === 0) ||
      JSON.stringify(persisted.roomFileStorage?.keys) !== JSON.stringify(index.keys) ||
      !persisted.characterRooms || Object.keys(persisted.characterRooms).length !== 0) {
    throw new Error('Reset metadata was not saved to settings.json');
  }
  for (const key of index.pendingDeletes || []) {
    if (settings.roomVoiceNotes[key] && persisted.roomVoiceNotes?.[key] !== settings.roomVoiceNotes[key]) {
      throw new Error('Character voice note was not preserved in settings.json: ' + key);
    }
  }
}

async function finalizePendingRoomDeletions(index) {
  if (!index?.pendingDeletes?.length) return index;
  // Persist the reset state and preserved notes before physically deleting
  // snapshots, so a reload cannot interpret them as old active conversations.
  await saveVerifiedRoomResetSettings(index);
  for (const key of index.pendingDeletes) await deleteRoomSnapshot(key, ctx());
  if (!index.keys.length) {
    await deleteRoomIndex(ctx());
    return null; // No index file remains after a full reset.
  }
  return writeRoomIndex(index.keys, index.legacyBackup, ctx(), [],
    index.labels);
}

async function deleteStoredRoomOwners(ownerKeys) {
  if (!roomFilesReady || !roomFileIndex || cleanInProgress || !lifecycleEnabled) {
    throw uiError(cleanInProgress ? 'dialog.cleanupPending' : 'dialog.cleanupUnavailable');
  }
  if (unsavedRoomOwners.size) throw uiError('dialog.storageWriteFailed', uiText('error.unsavedChanges'));
  if (generationInFlight || groupStartPending || ordinaryStartPending) throw uiError('dialog.cleanupBusy');
  await flushVoiceNoteSave();
  await roomSaveQueue;
  if (cleanInProgress || !lifecycleEnabled || !roomFilesReady || generationInFlight || groupStartPending || ordinaryStartPending || unsavedRoomOwners.size) {
    throw uiError('dialog.cleanupBusy');
  }
  const epoch = lifecycleEpoch;
  const selected = [...new Set(ownerKeys)];
  const mainKey = getCharKey();
  if (selected.includes(roomStateCharKey) && !selected.includes(mainKey)) selected.push(mainKey);
  for (const key of selected) {
    if (!await ensureRoomOwnerLoaded(key, epoch)) throw uiError('dialog.cleanupUnavailable');
  }
  if (cleanInProgress || !lifecycleEnabled || epoch !== lifecycleEpoch || generationInFlight || groupStartPending || ordinaryStartPending || unsavedRoomOwners.size) {
    throw uiError('dialog.cleanupBusy');
  }
  // Block local UI edits while the reset transaction is in progress. Do not
  // acquire the lock until queued writes have drained.
  cleanInProgress = true;
  const resetPanel = panelEl;
  if (resetPanel) resetPanel.inert = true;
  let ledgerWritten = false;
  let completed = false;
  try {
    return await withRoomStorageLock(async () => {
    const index = await readRoomIndex(ctx());
  if (!index) {
    if (!roomFileIndex.keys.length && getSettings().roomFileStorage?.cleared) return 0;
    throw new Error('Room storage index is unavailable; no files were deleted');
  }
  if (index.pendingDeletes?.length) throw new Error('An earlier deletion is pending; reload SillyTavern');
  if (JSON.stringify([...index.keys].sort()) !== JSON.stringify([...roomFileIndex.keys].sort())) {
    throw new Error('The room file index changed on another device; reload before resetting conversations');
  }
  const targets = [...new Set(ownerKeys)].filter(key => index.keys.includes(key));
  if (!targets.length) return 0;
  for (const key of targets) {
    const stored = await readRoomSnapshot(key, ctx());
    if (!stored || stored.revision !== roomFileRevisions[key]?.revision || stored.writeId !== roomFileRevisions[key]?.writeId) {
      throw new Error('Room changed on another device; nothing was deleted: ' + key);
    }
  }

    persistenceEpoch += 1;
    const remaining = index.keys.filter(key => !targets.includes(key));
    const pending = await writeRoomIndex(remaining, index.legacyBackup, ctx(), targets, index.labels);
    ledgerWritten = true;
    const finalIndex = await finalizePendingRoomDeletions(pending);
    roomFileIndex = finalIndex || { format: ROOM_INDEX_FORMAT, keys: [], pendingDeletes: [], labels: {}, legacyBackup: '' };
    for (const key of targets) {
      delete roomFileStoreCache[key];
      delete roomFileRevisions[key];
    }
    if (targets.includes(roomStateCharKey)) {
      const mainKey = getCharKey();
      roomStateCharKey = mainKey;
      roomState = normalizeStoredRoomState(roomFileStoreCache[mainKey] || { rooms: [] });
      if (!roomState.rooms.length) {
        roomState.voiceNote = String(getSettings().roomVoiceNotes[mainKey] || '');
        resetToDefaultKongtalkRoom('room-file-reset');
      }
      activeRoomId = getMostRecentRoomId(roomState);
    }
    homeVisible = true;
    renderAll();
    completed = true;
    return targets.length;
    });
  } catch (error) {
    if (ledgerWritten) {
      roomFilesReady = false;
      error.resetPending = true;
      console.error('[Konggomul] reset is pending; reload to finish file deletion', error);
    }
    throw error;
  } finally {
    // If the delete ledger was committed but deletion failed, block new writes
    // until a reload resumes the recorded deletion. No backup is created.
    if (!ledgerWritten || completed) cleanInProgress = false;
    if (resetPanel) resetPanel.inert = false;
  }
}

async function resetGuestRooms() {
  if (!confirm(uiText('dialog.deleteGuestConfirm'))) return;
  if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
  try { await deleteStoredRoomOwners([GUEST_ROOM_STORE_KEY]); }
  catch (error) { console.error('[Konggomul] guest reset failed', error); alert(cleanupFailureMessage(error)); }
}


function exportGroupRooms() {
  try {
    const state = roomStateCharKey === GROUP_ROOM_STORE_KEY ? roomState : getServerRoomStore()[GROUP_ROOM_STORE_KEY];
    const payload = {
      app: 'Konggomul Talk', version: EXTENSION_VERSION, scope: 'groupTalk',
      exportedAt: new Date().toISOString(), data: state || { rooms: [] }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'konggomul-talk-group-talk-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  } catch (error) {
    console.error('[Konggomul] group export failed', error);
    alert(uiText('group.exportFailed', uiErrorDetail(error)));
  }
}

function importGroupRooms(event) {
  const input = event?.target;
  const file = input?.files?.[0];
  if (!file) return;
  if (!confirm(uiText('group.importConfirm'))) { input.value = ''; return; }
  const epoch = lifecycleEpoch, saveEpoch = persistenceEpoch;
  const current = () => lifecycleEnabled && roomFilesReady && !cleanInProgress && !groupStartPending && epoch === lifecycleEpoch && saveEpoch === persistenceEpoch;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      if (parsed.scope !== 'groupTalk' || !Array.isArray(parsed.data?.rooms)) throw uiError('group.importWrong');
      if (!current()) throw uiError('error.importContextChanged');
      const imported = normalizeImportedRoomState(parsed);
      if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
      if (!current()) throw uiError('error.importContextChanged');
      if (parsed.data.rooms.length && imported.rooms.some(room => getRoomMode(room) !== 'groupTalk' || room.groupCharacterKeys?.length < 2)) throw uiError('group.importWrong');
      imported.rooms = imported.rooms.filter(room => getRoomMode(room) === 'groupTalk' && room.groupCharacterKeys?.length >= 2);
      imported.updatedAt = Date.now(); imported.resetAt = imported.updatedAt;
      imported.deletedRooms = {}; imported.deletedMessages = {};
      const next = normalizeStoredRoomState(imported);
      if (roomStateCharKey === GROUP_ROOM_STORE_KEY) {
        roomState = next; activeRoomId = getMostRecentRoomId(next) || null;
        await saveRooms();
        if (!roomState.rooms.length) await loadRooms({ storageKey: getCharKey() });
      } else await persistRoomSnapshot(GROUP_ROOM_STORE_KEY, next);
      renderAll();
    } catch (error) {
      console.error('[Konggomul] group import failed', error);
      alert(uiText('group.importFailed', uiErrorDetail(error)));
    } finally { input.value = ''; }
  };
  reader.onerror = () => { input.value = ''; alert(uiText('error.invalidData')); };
  reader.onabort = () => { input.value = ''; };
  reader.readAsText(file);
}

async function resetGroupRooms() {
  if (!confirm(uiText('group.resetConfirm'))) return;
  if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
  try { await deleteStoredRoomOwners([GROUP_ROOM_STORE_KEY]); }
  catch (error) { console.error('[Konggomul] group reset failed', error); alert(cleanupFailureMessage(error)); }
}

function createResetRoomState(sourceState, resetAt = Date.now()) {
  const preservedVoiceNote = typeof sourceState?.voiceNote === 'string' ? sourceState.voiceNote : '';
  const room = {
    id: 'room_' + resetAt + '_' + Math.random().toString(16).slice(2),
    title: defaultRoomTitle(resetAt, 'kongtalk'),
    createdAt: resetAt,
    updatedAt: resetAt,
    lastMessageAt: 0,
    mode: 'kongtalk',
    pinned: false,
    messages: [],
  };
  normalizeKongtalkIntro(room, { ensureIntro: true });
  return normalizeStoredRoomState({
    rooms: [room],
    voiceNote: preservedVoiceNote,
    resetAt,
    updatedAt: resetAt,
    deletedRooms: {},
    deletedMessages: {},
  });
}

async function resetRoomsForCharacterKey(charKey) {
  if (generationInFlight && activeGenerationTask?.requestCharKey === charKey) {
    await cancelCurrentGeneration({ persist: true, render: false, announce: false });
  }
  const removed = await deleteStoredRoomOwners([charKey]);
  if (removed) setStatus('선택한 캐릭터의 대화를 초기화했습니다.');
  return removed > 0;
}

async function resetAllRoomsForCurrentCharacter() {
  if (!confirm(uiText('dialog.resetMainConfirm'))) return;
  await resetRoomsForCharacterKey(getCharKey());
}

function cleanupFailureMessage(error) {
  const detail = uiErrorDetail(error);
  return error?.resetPending
    ? uiText('dialog.cleanupPaused', detail)
    : uiText('dialog.cleanupFailure', detail);
}

async function confirmConversationCleanup(title, summary) {
  const content = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = title;
  const description = document.createElement('p');
  description.textContent = summary;
  const warning = document.createElement('p');
  warning.textContent = uiText('dialog.resetDeviceWarning');
  content.append(strong, description, warning);
  const popup = new Popup(content, POPUP_TYPE.CONFIRM, null, {
    okButton: uiText('dialog.cleanupConfirm'),
    cancelButton: uiText('dialog.cancel'),
    leftAlign: true,
  });
  return await popup.show() === POPUP_RESULT.AFFIRMATIVE;
}

function emptySharedRoomState(oldState, now) {
  return normalizeStoredRoomState({
    rooms: [],
    voiceNote: typeof oldState?.voiceNote === 'string' ? oldState.voiceNote : '',
    resetAt: now,
    updatedAt: now,
    deletedRooms: {},
    deletedMessages: {},
  });
}

// The old pre-5.5.2 settings storage is a migration input, not a second chat
// database. After the new files and full backup are verified, clear its copies
// automatically. Failure is non-destructive and can be retried on next startup.
let legacyCleanupInFlight = null;
async function cleanupLegacySettingsData() {
  if (legacyCleanupInFlight) return legacyCleanupInFlight;
  const work = (async () => {
    if (!roomFilesReady || !roomFileIndex || cleanInProgress || !lifecycleEnabled ||
        generationInFlight || groupStartPending) return false;
    await roomSaveQueue;
    const settings = getSettings();
    const legacy = settings.characterRooms;
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) return false;
    const keys = Object.keys(legacy);
    if (!keys.length) return true;
    if (settings.roomFileStorage?.format !== 'server-files-v1') return false;

    // No deletion until both the original migration backup and each new owner
    // file have been confirmed present. Never substitute timestamps for paths.
    const index = await readRoomIndex(ctx());
    if (!index || !index.legacyBackup || index.legacyBackup !== roomFileIndex.legacyBackup) {
      console.warn('[Konggomul] automatic legacy cleanup blocked: missing migration backup/index');
      return false;
    }
    const source = await readLegacyRoomBackup(index.legacyBackup, ctx());
    if (!roomStatesEqual(legacy, source)) {
      console.warn('[Konggomul] automatic legacy cleanup blocked: old settings changed after migration');
      return false;
    }
    for (const key of keys) {
      if (!index.keys.includes(key) || !roomFileIndex.keys.includes(key) ||
          !await readRoomSnapshot(key, ctx())) {
        console.warn('[Konggomul] automatic legacy cleanup blocked: missing new room file', key);
        return false;
      }
    }
    if (cleanInProgress || !lifecycleEnabled || generationInFlight || groupStartPending ||
        settings.characterRooms !== legacy) return false;

    // The original verified backup stays on disk. We do not remove it or any
    // file-backed chat, and do not claim a successful cleanup without read-back.
    settings.characterRooms = {};
    settings.roomFileStorage = {
      ...settings.roomFileStorage,
      legacyPendingCleanup: false,
      cleanupBackup: index.legacyBackup,
    };
    try {
      // SillyTavern's debounced save has no flush(). Save immediately through
      // the official settings writer, then verify what actually reached disk.
      await saveSillyTavernSettings();
      const context = ctx();
      const response = await fetch('/api/settings/get', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: '{}',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Settings read-back failed (HTTP ' + response.status + ')');
      const saved = await response.json();
      const persisted = JSON.parse(saved.settings)?.extension_settings?.[MODULE_NAME];
      if (!persisted?.characterRooms || typeof persisted.characterRooms !== 'object' ||
          Array.isArray(persisted.characterRooms) || Object.keys(persisted.characterRooms).length !== 0 ||
          persisted.roomFileStorage?.format !== 'server-files-v1' ||
          persisted.roomFileStorage?.legacyPendingCleanup !== false ||
          persisted.roomFileStorage?.cleanupBackup !== index.legacyBackup) {
        throw new Error('Old room data remains in the saved settings file');
      }
      console.info('[Konggomul] verified automatic removal of old settings conversation copies');
      return true;
    } catch (error) {
      // Keep the redundant in-memory copies cleared. If disk persistence did
      // not finish, the old settings file remains available for a later retry.
      // Verified conversation files and the original backup are untouched.
      console.warn('[Konggomul] automatic legacy cleanup not verified; retry on next startup', error);
      return false;
    }
  })();
  legacyCleanupInFlight = work;
  try { return await work; }
  finally { if (legacyCleanupInFlight === work) legacyCleanupInFlight = null; }
}

async function attemptAutomaticLegacyCleanup() {
  try { return await cleanupLegacySettingsData(); }
  catch (error) {
    // File-backed conversations remain usable. Failed verification must
    // never turn an optional old-settings cleanup into a startup failure.
    console.warn('[Konggomul] skipped automatic legacy cleanup; original copies retained', error);
    return false;
  }
}

async function runBulkConversationCleanup(scope) {
  if (scope !== 'all') throw new Error('Unknown conversation cleanup scope');
  if (!roomFilesReady || !roomFileIndex || cleanInProgress || !lifecycleEnabled) {
    alert(uiText(cleanInProgress ? 'dialog.cleanupPending' : 'dialog.cleanupUnavailable'));
    return;
  }
  if (generationInFlight || groupStartPending) {
    alert(uiText('dialog.cleanupBusy'));
    return;
  }
  await roomSaveQueue;
  const keys = [...roomFileIndex.keys];
  const epoch = lifecycleEpoch;
  for (const key of keys) {
    if (!await ensureRoomOwnerLoaded(key, epoch)) return;
  }
  const store = getServerRoomStore();
  if (!keys.length) {
    alert(uiText('dialog.noResetData'));
    return;
  }
  let removedMessages = 0;
  let removedRooms = 0;
  for (const key of keys) {
    const original = roomStateCharKey === key ? roomState : store[key];
    const counts = countRoomData(original);
    removedMessages += counts.messages;
    removedRooms += counts.rooms;
  }
  if (!await confirmConversationCleanup(uiText('dialog.cleanupAll'),
    uiText('dialog.cleanupSummary', keys.length, removedRooms, removedMessages))) return;
  try {
    const deleted = await deleteStoredRoomOwners(keys);
    alert(uiText('dialog.cleanupSuccess', deleted));
  } catch (error) {
    console.error('[Konggomul] bulk cleanup failed', error);
    alert(cleanupFailureMessage(error));
  }
}

async function openConversationDataCleanupMenu() {
  const content = document.createElement('div');
  content.className = 'tua-cleanup-menu';
  const heading = document.createElement('strong');
  heading.textContent = uiText('dialog.cleanupMenuTitle');
  const detail = document.createElement('p');
  detail.textContent = uiText('dialog.cleanupMenuExplanation');
  const choices = document.createElement('div');
  choices.className = 'tua-cleanup-choices';
  const popup = new Popup(content, POPUP_TYPE.TEXT, null, {
    okButton: false,
    cancelButton: uiText('dialog.cancel'),
    leftAlign: true,
    defaultResult: POPUP_RESULT.CANCELLED,
    allowVerticalScrolling: true,
  });
  for (const [titleKey, hintKey, result] of [
    ['dialog.cleanupAll', 'dialog.cleanupAllHint', POPUP_RESULT.CUSTOM2],
    ['dialog.cleanupCharacter', 'dialog.cleanupCharacterHint', POPUP_RESULT.CUSTOM3],
  ]) {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'menu_button tua-cleanup-choice';
    const title = document.createElement('span');
    title.className = 'tua-cleanup-choice-title';
    title.textContent = uiText(titleKey);
    const hint = document.createElement('span');
    hint.className = 'tua-cleanup-choice-hint';
    hint.textContent = uiText(hintKey);
    option.append(title, hint);
    option.addEventListener('click', () => { void popup.complete(result); });
    choices.append(option);
  }
  content.append(heading, detail, choices);
  const result = await popup.show();
  if (![POPUP_RESULT.CUSTOM2, POPUP_RESULT.CUSTOM3].includes(result)) return;
  try {
    if (!await prepareRoomAccess()) return;
  } catch (error) {
    alert(uiText('dialog.storageInitFailed', uiErrorDetail(error)));
    return;
  }
  if (unsavedRoomOwners.size) {
    alert(uiText('dialog.storageWriteFailed', uiText('error.unsavedChanges')));
    return;
  }
  if (!roomFilesReady || !roomFileIndex) {
    alert(uiText(cleanInProgress ? 'dialog.cleanupPending' : 'dialog.cleanupUnavailable'));
    return;
  }
  if (generationInFlight || groupStartPending) {
    alert(uiText('dialog.cleanupBusy'));
    return;
  }

  try {
    if (result === POPUP_RESULT.CUSTOM2) await runBulkConversationCleanup('all');
    else if (result === POPUP_RESULT.CUSTOM3) await openStoredCharacterRoomResetPopup();
  } catch (error) {
    console.error('[Konggomul] conversation cleanup failed', error);
    alert(cleanupFailureMessage(error));
  }
}

async function openStoredCharacterRoomResetPopup() {
  const entries = getStoredCharacterRoomEntries();
  if (!entries.length) {
    alert(uiText('dialog.noResetData'));
    return;
  }

  const content = document.createElement('div');
  const question = document.createElement('strong');
  question.textContent = uiText('dialog.resetQuestion');
  const explanation = document.createElement('p');
  explanation.textContent = uiText('dialog.resetExplanation');
  const select = document.createElement('select');
  select.className = 'text_pole';
  select.style.width = '100%';
  select.style.maxWidth = '100%';
  select.setAttribute('aria-label', uiText('dialog.resetLabel'));
  const currentKey = getCharKey();
  for (const entry of entries) {
    const option = document.createElement('option');
    option.value = entry.key;
    option.textContent = entry.label;
    option.selected = entry.key === currentKey;
    select.appendChild(option);
  }
  const warning = document.createElement('p');
  warning.textContent = uiText('dialog.resetDeviceWarning');
  const exportButton = document.createElement('button');
  exportButton.type = 'button';
  exportButton.className = 'menu_button';
  exportButton.textContent = uiText('data.export');
  exportButton.addEventListener('click', () => exportCurrentCharacterRooms(String(select.value || '')));
  content.append(question, explanation, select, exportButton, warning);

  const popup = new Popup(content, POPUP_TYPE.CONFIRM, null, {
    okButton: uiText('dialog.resetButton'),
    cancelButton: uiText('dialog.cancel'),
    leftAlign: true,
  });
  const result = await popup.show();
  if (result !== POPUP_RESULT.AFFIRMATIVE) return;

  const selectedKey = String(select.value || '');
  if (!selectedKey || !(roomFileIndex?.keys?.includes(selectedKey) || Object.hasOwn(getServerRoomStore(), selectedKey))) {
    alert(uiText('dialog.resetMissing'));
    return;
  }
  if (!roomFilesReady || !roomFileIndex || generationInFlight || groupStartPending) {
    alert(uiText(cleanInProgress ? 'dialog.cleanupPending' : 'dialog.cleanupUnavailable'));
    return;
  }
  try {
    await roomSaveQueue;
    await resetRoomsForCharacterKey(selectedKey);
    if (homeVisible) renderHome();
    alert(uiText('dialog.cleanupSuccess', 1));
  } catch (error) {
    console.error('[Konggomul] character data reset failed', error);
    alert(cleanupFailureMessage(error));
  }
}

function renameRoomById(id) {
  const room = roomState.rooms.find(r => r.id === id);
  if (!room) return;
  if (!confirm(uiText('dialog.renameRoom'))) return;
  const next = prompt(uiText('dialog.newName'), getRoomDisplayTitle(room));
  if (!next || !next.trim()) return;
  room.title = next.trim();
  if (transientDefaultRoomId === id) transientDefaultRoomId = null;
  room.updatedAt = Date.now();
  saveRooms();
  renderAll();
  setStatus('채팅방 이름을 변경했습니다.');
}

function renameActiveRoom() {
  renameRoomById(activeRoomId);
}

function canRenderPanel() {
  return !!panelEl?.classList.contains('tua-visible') && !panelEl.classList.contains('tua-collapsed') &&
    !panelEl.classList.contains('tua-access-pending');
}

function canRenderMessages() {
  return canRenderPanel() && !homeVisible;
}

function normalizeDisplayPosition(value) {
  return value === 'above' || value === 'below' ? value : 'floating';
}

function rememberDockScroll() {
  if (!canRenderMessages()) return;
  const box = panelEl.querySelector('#tua-messages');
  if (!box?.dataset.renderRoom) return;
  const boundary = box.getBoundingClientRect().top;
  // The two widths can wrap rows differently. Preserve the first visible row and its offset.
  let first = 0;
  let end = box.children.length;
  while (first < end) {
    const middle = (first + end) >>> 1;
    if (box.children[middle].getBoundingClientRect().bottom <= boundary) first = middle + 1;
    else end = middle;
  }
  const anchor = box.children[first];
  dockScrollPosition = {
    room: box.dataset.renderRoom, top: box.scrollTop, anchor,
    offset: anchor ? anchor.getBoundingClientRect().top - boundary : 0,
  };
}

function restoreDockScroll() {
  if (!dockScrollPosition || !canRenderMessages()) return;
  const box = panelEl.querySelector('#tua-messages');
  if (box?.dataset.renderRoom === dockScrollPosition.room &&
      dockScrollPosition.room === JSON.stringify([roomStateCharKey, getActiveRoom()?.id ?? null])) {
    const { anchor, offset, top } = dockScrollPosition;
    box.scrollTop = anchor?.parentElement === box
      ? box.scrollTop + anchor.getBoundingClientRect().top - box.getBoundingClientRect().top - offset
      : top;
  }
  dockScrollPosition = null;
}

function clearDockHost() {
  if (!dockHost) return;
  dockHost.classList.remove('tua-dock-host', 'tua-dock-rp-tight', 'tua-dock-overflow');
  dockHost.style.removeProperty('--tua-dock-viewport');
  dockHost.style.removeProperty('--tua-dock-rp-min');
  dockHost = null;
}

function removeDockRestoreButton() {
  dockRestoreButton?.remove();
  dockRestoreButton = null;
}

function findDockRestoreAnchor(form, side = 'left') {
  if (!form) return null;
  // Use the same native toolbar rows as the other extensions, even when the
  // theme positions Send absolutely outside the toolbar's normal flow.
  const left = form.querySelector('#leftSendForm');
  const right = form.querySelector('#rightSendForm');
  const toolbar = (side === 'right' ? [right, left] : [left, right])
    .find(element => element?.getClientRects().length);
  if (!toolbar) return null;
  const orderOf = element => Number.parseInt(getComputedStyle(element).order, 10) || 0;
  const menus = Array.from(toolbar.children).filter(element =>
    element.id === 'options_button' || element.id === 'extensionsMenuButton');
  const lastMenu = menus.reduce((last, menu) =>
    !last || orderOf(menu) >= orderOf(last) ? menu : last, null);
  const send = Array.from(toolbar.children).find(element => element.id === 'send_but');
  const order = lastMenu ? orderOf(lastMenu) : send ? Math.min(0, orderOf(send)) : 0;
  return { toolbar, lastMenu, send, order };
}

function ensureDockRestoreButton(placement) {
  if (!placement) return;
  const { toolbar, lastMenu, send, order } = placement;
  if (dockRestoreButton?.parentElement === toolbar) {
    // Stay in place unless a native boundary moved. Do not compete for the
    // slot immediately beside another extension or recreate its neighbors.
    const children = Array.from(toolbar.children);
    const currentOrder = Number.parseInt(getComputedStyle(dockRestoreButton).order, 10) || 0;
    const index = children.indexOf(dockRestoreButton);
    const menuOrder = lastMenu ? Number.parseInt(getComputedStyle(lastMenu).order, 10) || 0 : 0;
    const sendOrder = send ? Number.parseInt(getComputedStyle(send).order, 10) || 0 : 0;
    const afterMenu = !lastMenu || currentOrder > menuOrder
      || (currentOrder === menuOrder && index > children.indexOf(lastMenu));
    const beforeSend = !send || currentOrder < sendOrder
      || (currentOrder === sendOrder && index < children.indexOf(send));
    if (afterMenu && beforeSend) return;
  }
  let button = dockRestoreButton;
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.id = 'tua-dock-restore';
    button.title = uiText('panel.reopen');
    button.setAttribute('aria-label', uiText('panel.reopen'));
    button.textContent = getTheme().titleIcon || THEMES.konggomul.titleIcon;
    button.addEventListener('click', event => {
      event.stopPropagation();
      void openPanelWhenReady({ expand: true });
    });
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter') event.stopPropagation();
    });
  }
  button.style.order = String(order);
  if (lastMenu) lastMenu.after(button);
  else if (send) send.before(button);
  else toolbar.prepend(button);
  dockRestoreButton = button;
}

function refreshDockPlacement() {
  if (!panelEl) return;
  const position = getSettings().displayPosition;
  const visible = panelEl.classList.contains('tua-visible');
  const collapsed = panelEl.classList.contains('tua-collapsed');
  const wasDocked = panelEl.classList.contains('tua-docked');
  if (!wasDocked && (!visible || position === 'floating')) return;

  const host = document.getElementById('sheld');
  const form = document.getElementById('form_sheld');
  const chat = document.getElementById('chat');
  const restorePlacement = collapsed ? findDockRestoreAnchor(form, getSettings().dockRestoreSide) : null;
  const docked = visible && position !== 'floating' && host && form?.parentElement === host
    && chat?.parentElement === host && (!collapsed || restorePlacement);
  stopDockResize();
  if (!docked || collapsed || dockHost !== host) clearDockHost();
  if (!docked || !collapsed) removeDockRestoreButton();

  if (Boolean(docked) !== wasDocked) {
    const header = panelEl.querySelector('.tua-header');
    const roomBar = panelEl.querySelector('.tua-roombar-wrap');
    const title = panelEl.querySelector('#tua-active-room-title');
    const slot = panelEl.querySelector('.tua-dock-room-title');
    const collapseButton = header.querySelector('#tua-collapse');
    const settingsButton = header.querySelector('#tua-settings-open');
    const home = panelEl.querySelector('#tua-home');
    const newButton = panelEl.querySelector('#tua-home-new');
    const search = panelEl.querySelector('.tua-home-search-wrap');
    const actions = header.querySelector('.tua-header-actions');
    const menu = header.querySelector('#tua-dock-menu');
    const homeButton = panelEl.querySelector('#tua-home-button');
    const list = panelEl.querySelector('#tua-room-list');
    menu.hidden = !docked;
    slot.hidden = !docked;
    panelEl.querySelector('#tua-dock-resize').hidden = !docked;
    if (docked) {
      list.classList.remove('open');
      title.setAttribute('aria-expanded', 'false');
      title.setAttribute('aria-controls', 'tua-home');
      slot.append(title);
      collapseButton.before(settingsButton);
      settingsButton.before(newButton);
    } else {
      panelEl.classList.remove('tua-dock-menu-open');
      panelEl.style.removeProperty('--tua-dock-menu-height');
      menu.setAttribute('aria-expanded', 'false');
      title.setAttribute('aria-expanded', 'false');
      title.setAttribute('aria-controls', 'tua-room-list');
      actions.prepend(homeButton);
      home.prepend(newButton);
      home.querySelector('.tua-home-list-heading').after(search);
      search.querySelector('input').value = '';
      homeRenderPending = true;
      roomBar.querySelector('.tua-roombar').prepend(title);
      header.after(roomBar);
      collapseButton.after(settingsButton);
    }
    panelEl.classList.toggle('tua-docked', Boolean(docked));
  }
  panelEl.classList.toggle('tua-dock-above', Boolean(docked && position === 'above'));
  panelEl.classList.toggle('tua-dock-below', Boolean(docked && position === 'below'));

  if (docked && !collapsed) {
    if (position === 'above' && panelEl.nextElementSibling !== form) form.before(panelEl);
    if (position === 'below' && panelEl.previousElementSibling !== form) form.after(panelEl);
    dockHost = host;
    host.classList.add('tua-dock-host');
    applyDockGeometry();
  } else {
    if (panelEl.parentElement !== document.body) document.body.append(panelEl);
    panelEl.style.removeProperty('--tua-dock-height');
    panelEl.style.removeProperty('--tua-dock-home-height');
    panelEl.style.removeProperty('--tua-dock-menu-height');
    panelEl.classList.remove('tua-dock-home-bar-only', 'tua-dock-chat-bar-only');
    if (docked) ensureDockRestoreButton(restorePlacement);
  }
}

function setPanelVisible(show, { persistPreference = true } = {}) {
  ensurePanel();
  if (!show) {
    delete panelEl._tuaAccessRequest;
    panelEl.classList.remove('tua-access-pending');
  }
  if (!show && panelEl.classList.contains('tua-docked')) {
    rememberDockScroll();
    closeRoomList();
  }
  panelEl.classList.toggle('tua-visible', !!show);
  if (show) {
    bindRuntimeEvents();
    panelEl.classList.toggle('tua-collapsed', !!getSettings().collapsed);
    if (!getSettings().collapsed) clearCollapsedUnreadReply();
  }
  refreshDockPlacement();
  syncPanelViewportRepairEvents();
  if (show) {
    restoreDockScroll();
    if (panelRenderPending && canRenderPanel()) renderAll();
    else applyVisualSettings();
  } else {
    cancelMessageLongPress();
    hideContextMenu();
    hideRoomContextMenu();
  }
  updatePanelResizeObservation();
  if (persistPreference) {
    const settings = getSettings();
    if (settings.openOnStart !== !!show) {
      settings.openOnStart = !!show;
      saveSettings();
    }
  }
}

function togglePanel() {
  if (panelEl?.classList.contains('tua-visible')) setPanelVisible(false);
  else void openPanelWhenReady();
}


function getRoleAssignmentDeclaration(modeKey) {
  const userName = ctx().name1 || '{{user}}';
  const map = {
    rpAssistant: `저는 이제 ${userName}의 전용 RP 어시입니다. 현재 롤플의 상황과 감정의 흐름을 함께 살피며 ${userName}이 원하는 방향으로 진행되도록 돕고 OOC를 제작해드리겠습니다.`
  };
  return map[modeKey] || '';
}

function buildDeclarationLanguageRule() {
  if (getEffectiveOutputLanguage() === 'auto') return `Translate every declaration sentence into ${getAutoOutputLanguageName()} without changing its meaning.`;
  switch (getEffectiveOutputLanguage()) {
    case 'en':
      return 'Translate every declaration sentence into English without changing its meaning.';
    case 'bilingual':
      return 'Render each declaration sentence in English on its own line, followed immediately by the original Korean sentence in brackets on the next line. Preserve the original Korean wording on the Korean side and translate it into English without changing its meaning.';
    case 'ko':
    default:
      return 'Read every declaration sentence in Korean and preserve its original wording and meaning.';
  }
}

function buildParallelIntroInstruction(reverseMode = true) {
  const charName = getCharName();
  const userName = getUserName();
  const outputLanguage = getEffectiveOutputLanguage();
  const profileTemplate = (() => {
    switch (outputLanguage) {
      case 'en':
        return `Name: ${charName}
Age: [age]
Occupation: [modern job different from the show character's role or archetype]
Relationship with ${userName}: [new AU relationship with the current ${userName}; do not copy the RP relationship]
---`;
      case 'bilingual':
        return `Name: ${charName}.
[이름: ${charName}.]
Age: (age).
[나이: (나이).]
Occupation: (modern job different from the show character's role or archetype).
[직업: (Korean translation).]
Relationship with ${userName}: (new AU relationship with the current ${userName}; do not copy the RP relationship).
[${userName}와의 관계: (Korean translation).]
---`;
      case 'auto':
        return `Name: ${charName}\nAge: [age]\nOccupation: [modern job different from the show character's role or archetype]\nRelationship with ${userName}: [new AU relationship with the current ${userName}; do not copy the RP relationship]\n---`;
      case 'ko':
      default:
        return `이름: ${charName}
나이: [age]
직업: [modern job different from the show character's role or archetype]
${userName}와의 관계: [new AU relationship with the current ${userName}; do not copy the RP relationship]
---`;
    }
  })();
  const profilePlaceholderRule = outputLanguage === 'bilingual'
    ? 'Replace every parenthesized placeholder in the profile block with generated content; do not print the placeholder text.'
    : outputLanguage === 'auto' ? `Translate the profile block labels and generated profile content into ${getAutoOutputLanguageName()}, then respond in that language. Preserve the four profile fields and separator.` : '';
  const identityRule = reverseMode
    ? `Give them the show character's name, face, and age. Create a modern job, life and relationship with the current ${userName}. Reverse the show character's defining response to pressure or way of relating to people, and let the change be audible in their voice.`
    : `This person has the same name, face, age, core personality, and way of speaking as the show character; give them a different modern job, a different AU life context when needed, and a newly generated AU relationship with the current ${userName}. Do not invert their personality or speech style.`;
  const voiceRule = reverseMode
    ? `Keep the opposite personality and speech style natural in the actual message. Do not explain the contrast or copy a fixed example tone.`
    : `Keep the familiar personality and speech style natural in the actual message. Do not explain the AU premise or copy a fixed example tone.`;
  return `This is the first assistant message in a newly created alternate private conversation.
Do not start with a greeting or explain the setup, AU label, internal premise, or any internal terminology.
First, create the alternate modern identity of ${charName}. ${identityRule} Output it using this exact profile block:

${profileTemplate}
${profilePlaceholderRule}

After the profile block, write a reaction to the most recent RP scene, memory, or narrative flow as the show you and ${userName} are watching together right now. The shared viewing session is already established: do not frame this as a remote text or call, and do not tell ${userName} to come, return, hurry, wait, or move somewhere. Do not turn the opening into a plan for food, errands, purchases, preparations, or a later activity; keep the conversational hook on the show scene itself.
${voiceRule}
Let the reaction be positive, negative, affectionate, teasing, impressed, annoyed, amused, romantic, or mixed according to this AU identity and the current user's tone. The profile establishes the AU relationship; do not copy the RP relationship, and keep the new relationship consistent later.
Refer to show characters naturally by name or third-person phrasing. Do not write as if the show persona is the current ${userName}. Do not repeatedly refer to the show character as having your face, your name, or your identity.
Write only the completed first reply.`;
}

function buildRoomIntroInstruction(modeKey) {
  const mode = migrateModeKey(modeKey);
  if (mode === 'parallel' || mode === 'parallelClassic') return buildParallelIntroInstruction(mode === 'parallel');
  const declaration = getRoleAssignmentDeclaration(mode);
  if (!declaration) return '';
  const declarationLanguageRule = buildDeclarationLanguageRule();
  return `This is the first assistant message in a newly created private conversation. {char} has just been handed the role declaration below and is reading it aloud to {user}.
---
${declaration}
---

Have {char} actually deliver the declaration aloud as the first part of the reply. The declaration is not a separate card, outside message, or system note: it is being read by {char} in their own voice.
Focus on completing the reading first. {char} may make brief in-character pauses or small reactions while reading, but the interruptions must stay short and {char} must immediately return to the next part of the declaration. Do not turn the reading into a long commentary, scene recap, explanation, or discussion before it is finished.
${declarationLanguageRule} Do not replace it with a vague paraphrase or turn it into a feature list, duty list, service manual, tools list, output types, procedures, formats, or internal mechanics.
Only after the declaration has been fully read aloud, let {char} react to receiving and accepting the role in their own personality and current relationship with {user}, then open the conversation. The declaration's formality is only the wording being read aloud; as soon as the reading ends, return to {char}'s normal speech level, endings, and verbal habits from the character card.
Write only {char}'s first direct-chat reply. Do not output system notes, labels, speaker prefixes, explanations, or internal terms such as room type, internal setup name, prompt, instruction, system, or extension.`;
}

async function generateRoomIntroReply(modeKey, generationTask = null) {
  const settings = getSettings();
  const mode = migrateModeKey(modeKey);
  const instruction = buildRoomIntroInstruction(mode);
  const declaration = getRoleAssignmentDeclaration(mode);
  if (!instruction) return getKongtalkIntroIcon() || '';
  assertRoomIntroGenerationCurrent(generationTask);
  const systemPrompt = await buildSystemPrompt('', mode, instruction, { includeSentenceCount: false });
  assertRoomIntroGenerationCurrent(generationTask);
  const isParallel = mode === 'parallel' || mode === 'parallelClassic';
  const declarationLanguageRule = buildDeclarationLanguageRule();
  const promptContent = isParallel
    ? 'Begin the Parallel Universe AU first reply now. First output the required profile block, then react to the RP show that {char} and {user} are watching together in the same shared present. Do not read or announce a role declaration. Do not frame this as a remote text or call, tell {user} to come, return, hurry, or wait, or start arranging food, orders, preparations, or later activities. Keep the final hook on the show scene.'
      : `Read the following role declaration aloud in your first reply. Complete the reading first. Small in-character reactions are allowed while reading, but keep them brief and immediately continue from the next part; do not turn the reading into a long commentary before the declaration is finished. ${declarationLanguageRule} After it is fully read, return to {char}'s normal speech level, endings, and verbal habits from the character card. Then continue with your reaction to receiving the role and begin the conversation. Do not introduce it as a system note or use a label.

${declaration}`;
  const prompt = [{ role: 'user', content: promptContent }];
  const tail = isParallel
    ? 'Answer now. Output the required AU profile block, then one direct-chat reaction to the show being watched together. Do not use remote/call wording, tell {user} to come or hurry, or arrange what to order, prepare, or do next. End on an immediately answerable show reaction.'
      : 'Answer now. Read the assigned declaration aloud in character, prioritizing completion of the reading before any longer reaction. Once the reading ends, return to {char}\'s normal speech level and verbal habits from the character card. Then continue as {char} in direct chat only. Do not turn the reply into a scene.';
  const reply = await generateWithSelectedProfile(systemPrompt, prompt, settings.maxTokens || 1000, tail, generationTask);
  assertRoomIntroGenerationCurrent(generationTask);
  return reply;
}

async function createRoomWithModeIntro(modeKey) {
  const mode = migrateModeKey(modeKey);
  if (!lifecycleEnabled || cleanInProgress || !roomFilesReady) return null;
  if (mode !== 'kongtalk' && generateWithSelectedProfile.mainPending) { alert(uiText('error.mainRequestPending')); return null; }
  if (generationInFlight) {
    await cancelCurrentGeneration({ persist: true, render: true, announce: false });
  }
  closeModePicker();
  closeRoomList();
  closeSettingsPanel();
  if (isSharedRoomStore(roomStateCharKey)) {
    const loaded = await loadRooms({ storageKey: getCharKey(), skipRender: true });
    if (!loaded) return null;
  }
  const room = createRoom(false, mode, mode === 'kongtalk');
  rememberLastActiveRoom();
  leaveHomeForRoom();
  renderAll();
  setPanelVisible(true);
  $('#tua-input').trigger('focus');
  if (mode === 'kongtalk') {
    normalizeKongtalkIntro(room, { ensureIntro: true });
    await saveRooms();
    renderAll();
    scrollMessagesToBottom();
    setStatus(`새 ${MODES[mode].label} 방을 시작했습니다.`);
    return room;
  }
  const introAt = Date.now();
  const loadingId = 'msg_intro_loading_' + introAt;
  const loadingAt = introAt;
  room.messages.push({ id: loadingId, role: 'assistant', content: '...', at: loadingAt, loading: true });
  room.updatedAt = loadingAt;
  const allowRpProgress = Boolean(String(getSettings().selectedProfile || '').trim());
  const task = {
    id: ++generationTaskCounter,
    kind: 'room-intro',
    roomId: room.id,
    loadingId,
    startedAt: introAt,
    requestCharKey: roomStateCharKey || getCharKey(),
    rpSignature: getCurrentRpSignature(allowRpProgress),
    allowRpProgress,
    personaKey: getCurrentGuestPersonaBinding().key,
    persistenceEpoch,
    lifecycleEpoch,
    cancelCleanupComplete: false,
    controller: new AbortController(),
    cancelled: false,
    completed: false,
  };
  activeGenerationTask = task;
  generationInFlight = true;
  setComposerBusy(true);
  renderMessages();
  setStatus(`${MODES[mode].label} 첫 톡을 생성하는 중입니다.`);
  try {
    await saveRooms();
    assertRoomIntroGenerationCurrent(task);
    const reply = sanitizeAssistantReply(await generateRoomIntroReply(mode, task));
    assertRoomIntroGenerationCurrent(task);
    const currentRoom = (roomState.rooms || []).find(item => item.id === task.roomId);
    const msg = currentRoom?.messages?.find(m => m.id === loadingId);
    if (msg) { msg.content = reply; msg.loading = false; }
    if (currentRoom) currentRoom.updatedAt = Date.now();
    task.completed = true;
    task.loadingId = '';
    await saveRooms();
    if (runtimeActive && task.lifecycleEpoch === lifecycleEpoch && activeRoomId === task.roomId) {
      renderAll();
      scrollMessagesToBottom();
    }
    setStatus(`새 ${MODES[mode].label} 방을 시작했습니다.`);
  } catch (e) {
    const cancelledOrStale = task.cancelled || isAbortError(e) || !isRoomIntroGenerationCurrent(task);
    if (cancelledOrStale) {
      if (isGenerationStorageContextCurrent(task)) {
        removeGenerationLoadingMessages(task);
        if (!task.cancelCleanupComplete && !cleanInProgress) {
          await saveRooms();
          task.cancelCleanupComplete = true;
        }
      }
    } else {
      const currentRoom = (roomState.rooms || []).find(item => item.id === task.roomId);
      const msg = currentRoom?.messages?.find(m => m.id === loadingId);
      if (msg) { msg.content = uiText('dialog.restoreError', uiErrorDetail(e)); msg.loading = false; msg.error = true; }
      if (currentRoom) currentRoom.updatedAt = Date.now();
      task.completed = true;
      task.loadingId = '';
      await saveRooms();
      if (runtimeActive && task.lifecycleEpoch === lifecycleEpoch && activeRoomId === task.roomId) renderAll();
      setStatus(uiText('dialog.firstReplyFailed'));
      console.error('[Konggomul] room intro failed', e);
    }
  } finally {
    if (activeGenerationTask?.id === task.id) {
      activeGenerationTask = null;
      generationInFlight = false;
      setComposerBusy(false);
    }
  }
  return (roomState.rooms || []).find(item => item.id === task.roomId) || room;
}

function refreshSendButtonState() {
  const send = $('#tua-send');
  if (!send.length) return;
  if (generationInFlight && activeGenerationTask?.phase !== 'delivery') {
    send.text('...').attr('title', uiText('panel.generating')).attr('aria-label', uiText('panel.generating')).prop('disabled', false);
  } else {
    const label = activeGenerationTask?.phase === 'delivery' ? 'group.delivering' : 'panel.send';
    send.text(getTheme().sendIcon).attr('title', uiText(label)).attr('aria-label', uiText(label)).prop('disabled', false);
  }
}

function syncComposerUI(isBusy = generationInFlight && activeGenerationTask?.phase !== 'delivery') {
  if (!canRenderMessages()) return;
  $('#tua-input').prop('disabled', !!isBusy);
  refreshSendButtonState();
  if (panelEl) panelEl.classList.toggle('tua-generating', !!isBusy);
  if (getRoomMode() === 'groupTalk' && $('#tua-in-panel-settings').hasClass('open')) $('#tua-group-settings input,#tua-group-settings button').prop('disabled', generationInFlight || groupStartPending);
  $('#tua-group-show-all').toggle(getRoomMode() === 'groupTalk' && activeGenerationTask?.phase === 'delivery' && generationInFlight);
  $('#tua-messages .tua-variant-nav button').each(function () {
    if (this.disabled !== generationInFlight) this.disabled = generationInFlight;
  });
}

function setComposerBusy(isBusy) {
  if (!canRenderMessages()) { panelRenderPending = true; return; }
  syncComposerUI(isBusy);
}

function isAbortError(error) {
  return error?.name === 'AbortError' || /aborted|abort/i.test(String(error?.message || error || ''));
}

function isGenerationStorageContextCurrent(task) {
  return !!task
    && lifecycleEnabled && !cleanInProgress
    && (task.lifecycleEpoch === undefined || task.lifecycleEpoch === lifecycleEpoch)
    && task.persistenceEpoch === persistenceEpoch
    && roomStateCharKey === task.requestCharKey
    && (!task.roomId || activeRoomId === task.roomId)
    && (isSharedRoomStore(task.requestCharKey) || getCharKey() === task.requestCharKey)
    && (!task.rpSignature || task.rpSignature === getCurrentRpSignature(task.allowRpProgress))
    && (!task.personaKey || task.personaKey === getCurrentGuestPersonaBinding().key);
}

function getCurrentRpSignature(allowRpProgress = false) {
  const context = ctx();
  const thread = JSON.stringify([context.characterId ?? '', context.chatId || context.chatMetadata?.chat_id || '']);
  // A dedicated profile can finish while the same RP is receiving messages.
  return allowRpProgress ? thread : thread + '|' + String(context.chat?.length || 0);
}

function isRoomIntroGenerationCurrent(task) {
  if (!task) return true;
  return task.kind === 'room-intro'
    && !task.cancelled
    && !task.completed
    && lifecycleEnabled
    && !cleanInProgress
    && task.lifecycleEpoch === lifecycleEpoch
    && isGenerationStorageContextCurrent(task)
    && activeGenerationTask?.id === task.id
    && (roomState.rooms || []).some(room => room.id === task.roomId);
}

function assertRoomIntroGenerationCurrent(task) {
  if (isRoomIntroGenerationCurrent(task)) return;
  const error = new Error('Room intro generation aborted.');
  error.name = 'AbortError';
  throw error;
}

function ensureDeletedMessagesMap() {
  if (!roomState.deletedMessages || typeof roomState.deletedMessages !== 'object' || Array.isArray(roomState.deletedMessages)) roomState.deletedMessages = {};
  return roomState.deletedMessages;
}

function markMessageDeleted(id, at = Date.now()) {
  const key = String(id || '');
  if (!key) return;
  ensureDeletedMessagesMap()[key] = Number(at || Date.now());
}

function isStandaloneEllipsisContent(content) {
  const text = String(content || '').trim();
  return text === '...' || text === '…' || text === '⋯';
}

function removeGenerationLoadingMessages(task) {
  if (!task?.roomId || !task?.loadingId || task.requestCharKey !== roomStateCharKey) return false;
  const room = (roomState.rooms || []).find(item => item.id === task.roomId);
  if (!room?.messages) return false;
  const targetId = String(task.loadingId || '');
  const removedIds = [];
  const before = room.messages.length;
  room.messages = room.messages.filter(item => {
    const id = String(item?.id || '');
    if (id === targetId) {
      if (id) removedIds.push(id);
      return false;
    }
    return true;
  });
  if (room.messages.length !== before) {
    const now = Date.now();
    for (const id of removedIds) markMessageDeleted(id, now);
    room.updatedAt = now;
    roomState.updatedAt = now;
    return true;
  }
  return false;
}

function removeStaleLoadingMessages(room) {
  if (!room?.messages) return false;
  const removedIds = [];
  const before = room.messages.length;
  room.messages = room.messages.filter(item => {
    const id = String(item?.id || '');
    const shouldRemove = isGenerationPlaceholderMessage(item);
    if (shouldRemove) {
      if (id) removedIds.push(id);
      return false;
    }
    return true;
  });
  if (room.messages.length !== before) {
    const now = Date.now();
    for (const id of removedIds) markMessageDeleted(id, now);
    room.updatedAt = now;
    roomState.updatedAt = now;
    return true;
  }
  return false;
}


function getActiveGenerationKeepLoadingId(roomId) {
  if (!generationInFlight || !activeGenerationTask || activeGenerationTask.cancelled || activeGenerationTask.completed) return '';
  if (String(activeGenerationTask.roomId || '') !== String(roomId || '')) return '';
  return String(activeGenerationTask.loadingId || '');
}

function isGenerationPlaceholderMessage(item) {
  const id = String(item?.id || '');
  if (item?.role !== 'assistant') return false;
  // A real Group Talk speaker can legitimately send a one-character ellipsis.
  if (!item?.loading && item?.speakerKey) return false;
  const ellipsisOnly = isStandaloneEllipsisContent(item?.content);
  if (item?.loading) return true;
  // A msg_loading_* id alone is not enough: older builds could accidentally keep that id on a completed reply.
  return ellipsisOnly || (id.startsWith('msg_loading_') && ellipsisOnly);
}

function isOrphanGenerationPlaceholder(item, roomId) {
  if (!isGenerationPlaceholderMessage(item)) return false;
  const keepLoadingId = getActiveGenerationKeepLoadingId(roomId);
  const id = String(item?.id || '');
  return !keepLoadingId || id !== keepLoadingId;
}

function pruneOrphanGenerationPlaceholders(room) {
  if (!room?.messages) return false;
  const removedIds = [];
  const before = room.messages.length;
  room.messages = room.messages.filter(item => {
    if (isOrphanGenerationPlaceholder(item, room.id)) {
      const id = String(item?.id || '');
      if (id) removedIds.push(id);
      return false;
    }
    return true;
  });
  if (room.messages.length !== before) {
    const now = Date.now();
    for (const id of removedIds) markMessageDeleted(id, now);
    room.updatedAt = now;
    roomState.updatedAt = now;
    return true;
  }
  return false;
}

async function cancelCurrentGeneration({ persist = true, render = true, announce = true } = {}) {
  const task = activeGenerationTask;
  if (!task || !generationInFlight) return;
  task.cancelled = true;
  try { task.controller?.abort(); } catch { /* best effort */ }
  if (task.deliveryTimer) clearTimeout(task.deliveryTimer);
  task.resolveDelivery?.();
  task.deliveryTimer = null;
  task.resolveDelivery = null;
  task.removeReaderListener?.();

  removeGenerationLoadingMessages(task);
  if (activeGenerationTask?.id === task.id) {
    activeGenerationTask = null;
    generationInFlight = false;
    setComposerBusy(false);
  }
  task.cancelCleanupComplete = true;
  if (persist && !cleanInProgress) {
    // Failure is already reported by the persistence layer. Do not strand
    // navigation or let an old task clean up a new room after cancellation.
    try { await saveRooms(); } catch { /* retained in the unsaved room cache */ }
  }
  if (render && runtimeActive) renderMessages();
  if (announce && runtimeActive) {
    if (generateWithSelectedProfile.mainPending) alert(uiText('error.mainRequestPending'));
    setStatus('생성을 중지했습니다.');
  }
}


let groupStartPending = false;

function assertGroupTaskCurrent(task) {
  if (task && !task.cancelled && !task.completed && activeGenerationTask?.id === task.id &&
      activeRoomId === task.roomId && lifecycleEnabled && task.lifecycleEpoch === lifecycleEpoch &&
      isGenerationStorageContextCurrent(task) && groupContextKey() === task.groupContextKey) return;
  const error = new Error('Group Talk request was cancelled or its context changed.');
  error.name = 'AbortError';
  throw error;
}

function reconcileMessageNodes(box, room, updateNode) {
  const owner = JSON.stringify([roomStateCharKey, room?.id ?? null]);
  const switched = box.dataset.renderRoom !== owner;
  if (switched) {
    cancelMessageLongPress();
    hideContextMenu();
    $(box).empty();
    box.dataset.renderRoom = owner;
  }
  const existing = new Map(Array.from(box.children, node => [node.dataset.id, node]));
  const visible = (room?.messages || []).filter(message => !isOrphanGenerationPlaceholder(message, room.id));
  const retained = new Set(visible.map(message => String(message.id)));
  let changed = switched;
  for (const [id, node] of existing) {
    if (retained.has(id)) continue;
    if (String(messageLongPressState?.id) === id) cancelMessageLongPress();
    $(node).remove();
    existing.delete(id);
    changed = true;
  }
  let cursor = box.firstElementChild;
  for (const message of visible) {
    const id = String(message.id);
    let node = existing.get(id);
    if (!node) {
      node = document.createElement('div');
      node.dataset.id = id;
      node.tabIndex = 0;
    }
    changed = updateNode(node, message) || changed;
    if (node !== cursor) {
      box.insertBefore(node, cursor);
      changed = true;
    }
    cursor = node.nextElementSibling;
  }
  return { switched, changed };
}

// Keep the name/avatar, bubble and variant controls independent. In particular,
// swiping or editing a reply does not replace its already-loaded avatar.
function getMessageRenderLabels() {
  return {
    declaration: uiText('message.declaration'),
    press: uiText('message.pressHint'),
    quoted: uiText('message.quotedFrom'),
    variant: uiText('message.variant'),
    previous: uiText('message.previous'),
    next: uiText('message.next'),
  };
}

function updateMessageNode(node, message, name, avatarUrl, showAvatar, labels, group = false) {
  const roleClass = message.role === 'declaration' && !group ? 'declaration'
    : message.role === 'user' ? 'user' : 'assistant';
  const locked = roleClass === 'declaration';
  const title = locked ? labels.declaration : labels.press;
  const className = 'tua-msg tua-' + roleClass + (locked ? ' tua-locked' : '')
    + (message.error ? ' tua-error' : '') + (message.loading ? ' tua-loading' : '');
  const previous = node._tuaRenderState || {};
  const isAssistant = !group && message.role === 'assistant';
  const variants = isAssistant && Array.isArray(message.variants) ? message.variants : [];
  const rawUnchanged = isAssistant && previous.content === message.content && previous.rawIndex === message.variantIndex &&
    previous.rawVariants?.length === variants.length &&
    variants.every((value, index) => value === previous.rawVariants[index]);
  // Saved snapshots replace objects, so compare their visible fields rather than
  // object identity. Unchanged rows never query their child DOM or reformat text.
  if (previous.className === className && previous.title === title && previous.isAssistant === isAssistant &&
      previous.name === name && previous.avatarUrl === avatarUrl && previous.showAvatar === showAvatar &&
      previous.content === message.content && previous.rawQuoteSpeaker === message.quote?.speaker &&
      previous.rawQuoteContent === message.quote?.content && previous.quoteTemplate === labels.quoted &&
      (!isAssistant || (rawUnchanged && (previous.variantCount <= 1 ||
        (previous.variantTemplate === labels.variant && previous.previousLabel === labels.previous &&
          previous.nextLabel === labels.next && previous.variantBusy === generationInFlight))))) return false;
  let changed = false;
  if (node.className !== className) { node.className = className; changed = true; }
  if (node.title !== title) node.title = title;
  const state = { className, title, isAssistant, name, avatarUrl, showAvatar, content: message.content };
  // Normalization and escaping are only needed if the visible quote changes.
  const rawQuote = message.quote;
  state.rawQuoteSpeaker = rawQuote?.speaker;
  state.rawQuoteContent = rawQuote?.content;
  const sameQuote = node._tuaRenderState && previous.rawQuoteSpeaker === state.rawQuoteSpeaker &&
    previous.rawQuoteContent === state.rawQuoteContent && previous.quoteTemplate === labels.quoted;
  state.quoteTemplate = labels.quoted;
  if (sameQuote) {
    state.quoteContent = previous.quoteContent;
    state.quoteLabel = previous.quoteLabel;
  } else {
    const reference = normalizeQuotedReference(rawQuote);
    state.quoteContent = reference?.content?.slice(0, 220);
    state.quoteLabel = reference ? escapeHtml(labels.quoted.replace(/\{0\}/g, () => reference.speaker)) : '';
  }
  if (previous.name !== name || previous.avatarUrl !== avatarUrl || previous.showAvatar !== showAvatar) {
    $(node).children('.tua-msg-name').remove();
    if (name) {
      const nameHtml = showAvatar ? renderSpeakerNameWithAvatar(name, avatarUrl)
        : '<div class="tua-msg-name">' + escapeHtml(name) + '</div>';
      $(node).prepend(nameHtml);
      bindSpeakerAvatarFallbacks(node);
    }
    changed = true;
  }
  let bubble = node.querySelector('.tua-bubble');
  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = 'tua-bubble';
    node.appendChild(bubble);
    changed = true;
  }
  if (!node._tuaRenderState || previous.content !== state.content ||
      previous.quoteContent !== state.quoteContent || previous.quoteLabel !== state.quoteLabel) {
    const quote = state.quoteContent !== undefined ? '<div class="tua-quoted-message"><b>' + state.quoteLabel +
      '</b><span>' + escapeHtml(state.quoteContent) + '</span></div>' : '';
    bubble.innerHTML = quote + normalizeNewlines(message.content);
    changed = true;
  }
  if (isAssistant) {
    state.rawVariants = rawUnchanged ? previous.rawVariants : variants.slice();
    state.rawIndex = message.variantIndex;
    const variant = rawUnchanged ? previous.variant : getAssistantVariantState(message);
    state.variant = variant;
    const count = variant.variants.length;
    state.variantCount = count;
    state.variantTemplate = labels.variant;
    const index = variant.variantIndex + 1;
    const nav = node.querySelector('.tua-variant-nav');
    if (count > 1) {
      const label = labels.variant.replace(/\{(\d+)\}/g, (token, n) => [index, count][Number(n)] ?? token);
      const previousLabel = labels.previous;
      const nextLabel = labels.next;
      if (!nav) {
        $(node).append('<div class="tua-variant-nav"><button type="button" data-variant-direction="-1">‹</button><span></span><button type="button" data-variant-direction="1">›</button></div>');
        changed = true;
      }
      const currentNav = node.querySelector('.tua-variant-nav');
      if (!nav || previous.variantLabel !== label || previous.previousLabel !== previousLabel || previous.nextLabel !== nextLabel ||
          previous.variantCount !== count || previous.variantIndex !== index) {
        currentNav.setAttribute('aria-label', label);
        const buttons = currentNav.querySelectorAll('button');
        buttons[0].title = previousLabel; buttons[0].setAttribute('aria-label', previousLabel);
        buttons[1].title = nextLabel; buttons[1].setAttribute('aria-label', nextLabel);
        currentNav.querySelector('span').textContent = index + '/' + count;
        changed = true;
      }
      if (!nav || previous.variantBusy !== generationInFlight) {
        for (const button of currentNav.querySelectorAll('button')) button.disabled = generationInFlight;
      }
      Object.assign(state, { variantLabel: label, previousLabel, nextLabel, variantCount: count, variantIndex: index, variantBusy: generationInFlight });
    } else if (nav) { $(nav).remove(); changed = true; }
  } else if (previous.variantCount > 1) {
    $(node).children('.tua-variant-nav').remove();
    changed = true;
  }
  node._tuaRenderState = state;
  return changed;
}

function renderGroupMessages(room) {
  if (!canRenderMessages()) { panelRenderPending = true; return; }
  const box = document.getElementById('tua-messages');
  if (!box || !room) return;
  const oldTop = box.scrollTop;
  const available = Array.isArray(ctx().characters) ? ctx().characters : Object.values(ctx().characters || {});
  const cards = new Map(available.filter(Boolean).map(character => [getCharKey(character), character]));
  const userName = getUserKongtalkNickname();
  const avatars = new Map();
  const labels = getMessageRenderLabels();
  const groupName = uiText('mode.groupTalk');
  const { switched } = reconcileMessageNodes(box, room, (node, message) => {
    const speaker = message.role === 'user' ? userName : message.speakerName || groupName;
    const showAvatar = !!(speaker && message.role === 'assistant' && message.speakerKey && !message.loading && !message.error);
    if (showAvatar && !avatars.has(message.speakerKey)) avatars.set(message.speakerKey, getKongtalkCharacterAvatarUrl(cards.get(message.speakerKey)));
    return updateMessageNode(node, message, speaker, showAvatar ? avatars.get(message.speakerKey) : '', showAvatar, labels, true);
  });
  // Preserve the established group reading position and first-turn behavior.
  box.scrollTop = switched ? 0 : oldTop;
}

function groupPauseBetweenTurns(task) {
  if (task.revealAll || task.cancelled) return Promise.resolve();
  return new Promise(resolve => {
    task.resolveDelivery = () => {
      if (task.deliveryTimer) clearTimeout(task.deliveryTimer);
      task.deliveryTimer = null; task.resolveDelivery = null; resolve();
    };
    task.deliveryTimer = setTimeout(task.resolveDelivery, 500 + Math.floor(Math.random() * 501));
  });
}

const groupContextRetries = new Map();
async function runGroupGeneration({ text = '', continuation = false }) {
  if (groupStartPending || generationInFlight || !lifecycleEnabled || !getSettings().enabled || getRoomMode() !== 'groupTalk') return;
  groupStartPending = true;
  const startEpoch = lifecycleEpoch;
  let task = null;
  let retry = null;
  try {
    const initialId = getActiveRoom()?.id;
    if (!(await checkGroupReferenceBeforeGeneration()) || !lifecycleEnabled || cleanInProgress || startEpoch !== lifecycleEpoch || !getSettings().enabled || getActiveRoom()?.id !== initialId) return;
    const room = getActiveRoom();
    retry = continuation ? getUnansweredMessage(room) : null;
    const priorLimit = continuation && groupContextRetries.get(room.messages.at(-1)?.id);
    let manualLimit;
    if (priorLimit) {
      const input = window.prompt(uiText('group.retryCount', priorLimit));
      if (!input || !/^\d+$/.test(input.trim()) || Number(input) < 1 || Number(input) > priorLimit) return;
      manualLimit = Number(input);
    }
    if (getGroupParticipants(room).length < 2 || getGroupParticipants(room).length !== room.groupCharacterKeys.length) {
      alert(uiText('group.missing')); return;
    }
    const box = document.getElementById('tua-messages');
    task = {
      id: ++generationTaskCounter, kind: 'group', phase: 'generating', roomId: room.id, manualLimit,
      loadingId: '', startedAt: Date.now(), requestCharKey: GROUP_ROOM_STORE_KEY,
      rpSignature: '', personaKey: getCurrentGuestPersonaBinding().key, groupContextKey: groupContextKey(),
      persistenceEpoch, lifecycleEpoch, controller: new AbortController(),
      cancelled: false, completed: false, cancelCleanupComplete: false,
      revealAll: false, deliveryTimer: null, resolveDelivery: null,
      canRevealFirst: !!box && box.scrollHeight - box.clientHeight - box.scrollTop < 48,
      readerMoved: false, originalScrollTop: box?.scrollTop || 0,
    };
    const readerMoved = () => { task.readerMoved = true; };
    $('#tua-messages').on('wheel.tuaGroupReader touchmove.tuaGroupReader', readerMoved);
    task.removeReaderListener = () => $('#tua-messages').off('.tuaGroupReader');
    activeGenerationTask = task; generationInFlight = true; groupStartPending = false;
    setComposerBusy(true);
    if (!continuation && String(text).trim()) {
      const quote = pendingQuote?.roomId === room.id && pendingQuote?.storeKey === GROUP_ROOM_STORE_KEY ? normalizeQuotedReference(pendingQuote) : null;
      const now = Date.now();
      room.messages.push({ id: 'msg_group_user_' + now + '_' + task.id, role: 'user', content: text, at: now, ...(quote ? { quote } : {}) });
      room.lastMessageAt = now;
      clearRoomDraft();
      pendingQuote = null; renderPendingQuote();
    }
    if (retry) text = retry.user.content;
    if (!panelEl?.classList.contains('tua-visible') && getSettings().displayPosition === 'floating') setPanelVisible(true);
    removeStaleLoadingMessages(room);
    task.loadingId = 'msg_loading_group_' + task.id + '_' + Date.now();
    room.messages.push({ id: task.loadingId, role: 'assistant', content: '...', at: Date.now(), loading: true });
    room.updatedAt = Date.now();
    await saveRooms();
    assertGroupTaskCurrent(task);
    renderMessages();
    const turns = await generateGroupCompletion(text, task);
    assertGroupTaskCurrent(task);
    task.phase = 'delivery'; setComposerBusy(false);
    for (let index = 0; index < turns.length; index++) {
      if (index > 0) await groupPauseBetweenTurns(task);
      assertGroupTaskCurrent(task);
      const current = getActiveRoom();
      const placeholder = current.messages.find(message => message.id === task.loadingId);
      if (!placeholder) throw new Error('Group Talk delivery placeholder is missing.');
      const oldId = task.loadingId;
      const turn = turns[index];
      const now = Date.now();
      placeholder.id = 'msg_group_' + task.id + '_' + index + '_' + now;
      placeholder.content = turn.text; placeholder.speakerKey = turn.speakerKey; placeholder.speakerName = turn.speakerName;
      placeholder.loading = false; placeholder.at = now;
      current.updatedAt = now; current.lastMessageAt = now;
      task.loadingId = ''; markMessageDeleted(oldId, now);
      if (index === 0 && retry) removeFailedReply(current, retry.errorId);
      if (index + 1 < turns.length) {
        task.loadingId = 'msg_loading_group_' + task.id + '_' + index + '_' + now;
        current.messages.push({ id: task.loadingId, role: 'assistant', content: '...', at: now, loading: true });
      }
      await saveRooms();
      assertGroupTaskCurrent(task);
      const reader = canRenderMessages() ? document.getElementById('tua-messages') : null;
      const topBefore = reader?.scrollTop || 0;
      renderMessages();
      // Trigger for the first unread turn received while minimized. If an
      // earlier turn already triggered it, the class guard prevents a replay.
      markCollapsedUnreadReply();
      if (index === 0 && reader && task.canRevealFirst && !task.readerMoved && !hasMessageSelection(reader) && Math.abs(topBefore - task.originalScrollTop) < 3) {
        const first = Array.from(reader.children).find(node => node.dataset.id === placeholder.id);
        if (first) reader.scrollTop += first.getBoundingClientRect().top - reader.getBoundingClientRect().top;
      }
      // Subsequent arrivals never move the reader, even when a turn is longer than the viewport.
    }
    task.completed = true;
  } catch (error) {
    if (task && !task.cancelled && !isAbortError(error) && isGenerationStorageContextCurrent(task)) {
      const current = roomState.rooms.find(room => room.id === task.roomId);
      const message = current?.messages?.find(item => item.id === task.loadingId);
      if (message) {
        markMessageDeleted(task.loadingId);
        message.id = 'msg_group_error_' + task.id + '_' + Date.now();
        if (isGroupContextError(error)) {
          const canReduce = task.includedMessages > 1;
          if (canReduce) {
            groupContextRetries.set(message.id, task.includedMessages);
            if (groupContextRetries.size > 16) groupContextRetries.delete(groupContextRetries.keys().next().value);
          }
          message.content = uiText(canReduce ? 'group.providerLimit' : 'group.fixedLimit');
        } else message.content = uiText('dialog.restoreError', uiErrorDetail(error, requestFailure(error)));
        message.loading = false; message.error = true; task.loadingId = '';
        current.updatedAt = Date.now();
        if (retry) removeFailedReply(current, retry.errorId);
      }
      addDebugLog('group.error', 'Group Talk request failed.', { ...requestFailure(error), isContextLimit:isGroupContextError(error) });
      await saveRooms(); renderMessages();
    } else if (!task && !isAbortError(error)) {
      alert(uiText('dialog.restoreError', uiErrorDetail(error)));
    }
  } finally {
    if (!task) groupStartPending = false;
    if (task) {
      if (task.deliveryTimer) clearTimeout(task.deliveryTimer);
      task.resolveDelivery?.();
      if (activeGenerationTask?.id === task.id) {
        task.removeReaderListener?.();
        try {
          if (task.loadingId && task.requestCharKey === roomStateCharKey && task.persistenceEpoch === persistenceEpoch) {
            const removed = removeGenerationLoadingMessages(task);
            task.loadingId = '';
            if (removed && !cleanInProgress) await saveRooms();
          }
        } catch { /* failed data remains in the unsaved cache */ }
        finally {
          if (activeGenerationTask?.id === task.id) {
            activeGenerationTask = null; generationInFlight = false;
            setComposerBusy(false);
            if (runtimeActive) renderMessages();
          }
        }
      }
    }
  }
}

async function sendGroupInput() {
  if (groupStartPending) return;
  const text = String($('#tua-input').val() || '').trim();
  if (generationInFlight) {
    const canInterrupt = activeGenerationTask?.kind === 'group' && activeGenerationTask?.phase === 'delivery' && !!text;
    await cancelCurrentGeneration();
    if (!canInterrupt) return;
  }
  return runGroupGeneration({ text, continuation: !text });
}


async function runAssistantGeneration({ text = '', continuation = false }) {
  if (getRoomMode() === 'groupTalk') return runGroupGeneration({ text, continuation });
  const currentCharKey = isSharedRoomStore(roomStateCharKey) ? roomStateCharKey : getCharKey();
  if (roomStateCharKey !== currentCharKey) {
    await loadRooms({ expectedLifecycleEpoch: lifecycleEpoch, storageKey: currentCharKey });
    return;
  }
  if (!activeRoomId || !getActiveRoom()) createRoom(false, 'kongtalk', true);
  const allowRpProgress = Boolean(String(getSettings().selectedProfile || '').trim());
  const startEpoch = lifecycleEpoch, startOwner = roomStateCharKey, startRp = getCurrentRpSignature(allowRpProgress);
  const startRoomId = activeRoomId, startPersona = getCurrentGuestPersonaBinding().key;
  const destination = await checkGuestPersonaBeforeGeneration();
  if (!destination || !lifecycleEnabled || cleanInProgress || startEpoch !== lifecycleEpoch
    || startOwner !== roomStateCharKey || (destination.id || startRoomId) !== activeRoomId || startRp !== getCurrentRpSignature(allowRpProgress)
    || startPersona !== getCurrentGuestPersonaBinding().key || generationInFlight) return;
  const initialRoom = getActiveRoom();
  if (getRoomMode(initialRoom) === 'guestOoc' && !getGuestCharacter(initialRoom)) {
    alert(uiText('dialog.noGuest'));
    return;
  }
  if (continuation && !hasRealConversationMessage(initialRoom)) {
    setStatus(uiText('dialog.noContinuation'));
    return;
  }
  const retry = continuation ? getUnansweredMessage(initialRoom) : null;

  const task = {
    id: ++generationTaskCounter,
    roomId: activeRoomId,
    loadingId: '',
    startedAt: Date.now(),
    requestCharKey: roomStateCharKey || getCharKey(),
    rpSignature: startRp,
    allowRpProgress,
    personaKey: startPersona,
    persistenceEpoch,
    lifecycleEpoch,
    cancelCleanupComplete: false,
    controller: new AbortController(),
    cancelled: false,
    completed: false,
  };
  activeGenerationTask = task;
  generationInFlight = true;
  setComposerBusy(true);

  try {
    if (!continuation) {
      clearRoomDraft(startOwner, startRoomId);
      const quote = pendingQuote && pendingQuote.roomId === activeRoomId && pendingQuote.storeKey === roomStateCharKey
        ? normalizeQuotedReference(pendingQuote) : null;
      await appendMessage('user', text, quote);
      if (task.cancelled || !isGenerationStorageContextCurrent(task) || activeGenerationTask?.id !== task.id) return;
      pendingQuote = null;
      renderPendingQuote();
    }
    if (task.cancelled || !isGenerationStorageContextCurrent(task) || activeGenerationTask?.id !== task.id) return;
    if (!panelEl?.classList.contains('tua-visible') && getSettings().displayPosition === 'floating') setPanelVisible(true);

    const room = (roomState.rooms || []).find(item => item.id === task.roomId);
    if (!room) return;
    removeStaleLoadingMessages(room);
    const loadingAt = Date.now();
    task.loadingId = 'msg_loading_' + loadingAt + '_' + Math.random().toString(16).slice(2);
    room.messages.push({ id: task.loadingId, role: 'assistant', content: '...', at: loadingAt, loading: true });
    room.updatedAt = loadingAt;
    await saveRooms();
    if (task.cancelled || !isGenerationStorageContextCurrent(task) || activeGenerationTask?.id !== task.id) return;
    renderMessages();

    try {
      const reply = retry ? await generateAssistantReply(retry.user.content, task)
        : continuation
        ? await generateAssistantContinuation(task)
        : await generateAssistantReply(text, task);
      if (task.cancelled || !isGenerationStorageContextCurrent(task)) return;
      const currentRoom = (roomState.rooms || []).find(item => item.id === task.roomId);
      const msg = currentRoom?.messages?.find(item => item.id === task.loadingId);
      if (msg) {
        const doneAt = Date.now();
        const oldLoadingId = String(task.loadingId || '');
        msg.id = 'msg_' + doneAt + '_' + Math.random().toString(16).slice(2);
        msg.content = sanitizeAssistantReply(reply);
        msg.loading = false;
        task.replySucceeded = true;
        msg.at = doneAt;
        currentRoom.lastMessageAt = doneAt;
        currentRoom.updatedAt = doneAt;
        markMessageDeleted(oldLoadingId, doneAt);
        if (retry) removeFailedReply(currentRoom, retry.errorId);
      }
      task.completed = true;
      task.loadingId = '';
    } catch (e) {
      if (task.cancelled || isAbortError(e) || !isGenerationStorageContextCurrent(task)) {
        removeGenerationLoadingMessages(task);
        if (!task.cancelCleanupComplete && !cleanInProgress && task.persistenceEpoch === persistenceEpoch) {
          await saveRooms();
          task.cancelCleanupComplete = true;
        }
        if (runtimeActive && task.lifecycleEpoch === lifecycleEpoch) renderMessages();
        return;
      }
      const currentRoom = (roomState.rooms || []).find(item => item.id === task.roomId);
      const msg = currentRoom?.messages?.find(item => item.id === task.loadingId);
      if (msg) {
        const doneAt = Date.now();
        const oldLoadingId = String(task.loadingId || '');
        msg.id = 'msg_' + doneAt + '_' + Math.random().toString(16).slice(2);
        msg.content = uiText('dialog.restoreError', uiErrorDetail(e));
        msg.loading = false;
        msg.error = true;
        msg.at = doneAt;
        currentRoom.updatedAt = doneAt;
        markMessageDeleted(oldLoadingId, doneAt);
        if (retry) removeFailedReply(currentRoom, retry.errorId);
      }
      task.completed = true;
      task.loadingId = '';
      addDebugLog('generation.error', '콩고물 톡 생성 실패', { error: String(e?.message || e), stack: String(e?.stack || '') });
      console.error('[TUA] generation failed', e);
    }

    if (!task.cancelled && isGenerationStorageContextCurrent(task) && task.persistenceEpoch === persistenceEpoch) {
      await saveRooms();
      if (runtimeActive && task.lifecycleEpoch === lifecycleEpoch) renderMessages();
      if (task.completed && task.replySucceeded) markCollapsedUnreadReply();
    }
  } finally {
    try {
      if (!task.completed && task.loadingId && task.requestCharKey === roomStateCharKey && task.persistenceEpoch === persistenceEpoch && !task.cancelCleanupComplete) {
        const removed = removeGenerationLoadingMessages(task);
        task.cancelCleanupComplete = true;
        if (removed && !cleanInProgress) await saveRooms();
      }
    } catch { /* failed data remains in the unsaved cache */ }
    finally {
      if (activeGenerationTask?.id === task.id) {
        activeGenerationTask = null;
        generationInFlight = false;
        setComposerBusy(false);
      }
    }
  }
}

function getUnansweredMessage(room) {
  const history = room?.messages || [];
  let index = history.length - 1;
  while (history[index]?.loading) index--;
  const last = history[index];
  const user = last?.error ? history[index - 1] : last;
  if (user?.role === 'user' && !user.error && String(user.content || '').trim()) {
    return { user, errorId: last?.error ? last.id : null };
  }
  return null;
}

function removeFailedReply(room, id) {
  if (!id) return;
  const index = room.messages.findIndex(message => message.id === id && message.error);
  if (index < 0) return;
  room.messages.splice(index, 1);
  markMessageDeleted(id);
}

function getLastRegenerableAssistantMessage(room = getActiveRoom()) {
  const messages = Array.isArray(room?.messages) ? room.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.loading || isGenerationPlaceholderMessage(message)) continue;
    if (!String(message.content || '').trim()) continue;
    if (isAssistantIntroMessage(message)) continue;
    if (message.role !== 'assistant' || message.error) return null;
    const hasUserBefore = messages.slice(0, index).some(item => item?.role === 'user' && !item.loading && !item.error && String(item.content || '').trim());
    return hasUserBefore ? message : null;
  }
  return null;
}

function canRegenerateAssistantMessage(messageId, room = getActiveRoom()) {
  if (generationInFlight || !room || getRoomMode(room) === 'groupTalk') return false;
  const latest = getLastRegenerableAssistantMessage(room);
  return !!latest && String(latest.id) === String(messageId || '');
}

async function regenerateAssistantMessage(messageId) {
  if (ordinaryStartPending || generationInFlight || !lifecycleEnabled || cleanInProgress || !roomFilesReady) return;
  if (generateWithSelectedProfile.mainPending) { alert(uiText('error.mainRequestPending')); return; }
  ordinaryStartPending = true;
  try { return await runRegenerateAssistantMessage(messageId); }
  finally { ordinaryStartPending = false; }
}

async function runRegenerateAssistantMessage(messageId) {
  const currentCharKey = isSharedRoomStore(roomStateCharKey) ? roomStateCharKey : getCharKey();
  if (roomStateCharKey !== currentCharKey) {
    const loaded = await loadRooms({ expectedLifecycleEpoch: lifecycleEpoch, storageKey: currentCharKey });
    if (!loaded || roomStateCharKey !== currentCharKey) return;
  }
  if (generationInFlight) return;
  const priorRoomId = getActiveRoom()?.id, startEpoch = lifecycleEpoch, startOwner = roomStateCharKey;
  const allowRpProgress = Boolean(String(getSettings().selectedProfile || '').trim());
  const startRp = getCurrentRpSignature(allowRpProgress), startPersona = getCurrentGuestPersonaBinding().key;
  if (!(await checkGuestPersonaBeforeGeneration()) || priorRoomId !== getActiveRoom()?.id || startEpoch !== lifecycleEpoch
    || startOwner !== roomStateCharKey || startRp !== getCurrentRpSignature(allowRpProgress) || startPersona !== getCurrentGuestPersonaBinding().key
    || !lifecycleEnabled || cleanInProgress || generationInFlight) return;

  const room = getActiveRoom();
  if (!canRegenerateAssistantMessage(messageId, room)) {
    setStatus(uiText('dialog.lastReplyOnly'));
    return;
  }

  const targetIndex = room.messages.findIndex(item => String(item.id) === String(messageId));
  const targetMessage = room.messages[targetIndex];
  const sourceMessages = room.messages.slice(0, targetIndex).map(item => ({ ...item }));
  const lastUserMessage = [...sourceMessages].reverse().find(item => item.role === 'user' && !item.loading && !item.error && String(item.content || '').trim());
  if (!targetMessage || !lastUserMessage) return;

  const task = {
    id: ++generationTaskCounter,
    kind: 'regenerate',
    roomId: room.id,
    targetMessageId: targetMessage.id,
    loadingId: '',
    startedAt: Date.now(),
    requestCharKey: roomStateCharKey || currentCharKey,
    rpSignature: startRp,
    allowRpProgress,
    personaKey: startPersona,
    persistenceEpoch,
    lifecycleEpoch,
    cancelCleanupComplete: false,
    controller: new AbortController(),
    cancelled: false,
    completed: false,
  };
  activeGenerationTask = task;
  generationInFlight = true;
  setComposerBusy(true);
  hideContextMenu();

  try {
    removeStaleLoadingMessages(room);
    const loadingAt = Date.now();
    task.loadingId = 'msg_loading_' + loadingAt + '_' + Math.random().toString(16).slice(2);
    room.messages.push({ id: task.loadingId, role: 'assistant', content: '...', at: loadingAt, loading: true });
    room.updatedAt = loadingAt;
    await saveRooms();
    if (task.cancelled || !isGenerationStorageContextCurrent(task) || activeGenerationTask?.id !== task.id) return;
    renderMessages();
    scrollMessagesToBottom();

    try {
      const reply = sanitizeAssistantReply(await generateAssistantReply(String(lastUserMessage.content || ''), task, sourceMessages, 'regenerate'));
      if (task.cancelled || !isGenerationStorageContextCurrent(task)) return;
      const currentRoom = (roomState.rooms || []).find(item => item.id === task.roomId);
      const currentTarget = currentRoom?.messages?.find(item => item.id === task.targetMessageId);
      if (!currentRoom || !currentTarget) return;

      removeGenerationLoadingMessages(task);
      const doneAt = Date.now();
      appendAssistantVariant(currentTarget, reply);
      task.replySucceeded = true;
      currentTarget.at = doneAt;
      currentTarget.error = false;
      currentRoom.lastMessageAt = doneAt;
      currentRoom.updatedAt = doneAt;
      roomState.updatedAt = doneAt;
      task.completed = true;
      task.loadingId = '';
    } catch (error) {
      if (task.cancelled || isAbortError(error) || !isGenerationStorageContextCurrent(task)) {
        removeGenerationLoadingMessages(task);
        if (!task.cancelCleanupComplete && !cleanInProgress && task.persistenceEpoch === persistenceEpoch) {
          await saveRooms();
          task.cancelCleanupComplete = true;
        }
        if (runtimeActive && task.lifecycleEpoch === lifecycleEpoch) renderMessages();
        return;
      }
      removeGenerationLoadingMessages(task);
      task.completed = true;
      task.loadingId = '';
      addDebugLog('generation.regenerate.error', '답변 다시 생성 실패', { error: String(error?.message || error), stack: String(error?.stack || '') });
      console.error('[Konggomul] regeneration failed', error);
      alert(uiText('dialog.regenerateFailed', uiErrorDetail(error)));
    }

    if (!task.cancelled && isGenerationStorageContextCurrent(task) && task.persistenceEpoch === persistenceEpoch) {
      await saveRooms();
      if (runtimeActive && task.lifecycleEpoch === lifecycleEpoch) renderMessages();
      if (task.completed && task.replySucceeded) markCollapsedUnreadReply();
    }
  } finally {
    try {
      if (!task.completed && task.loadingId && task.requestCharKey === roomStateCharKey && task.persistenceEpoch === persistenceEpoch && !task.cancelCleanupComplete) {
        const removed = removeGenerationLoadingMessages(task);
        task.cancelCleanupComplete = true;
        if (removed && !cleanInProgress) await saveRooms();
      }
    } catch { /* failed data remains in the unsaved cache */ }
    finally {
      if (activeGenerationTask?.id === task.id) {
        activeGenerationTask = null;
        generationInFlight = false;
        setComposerBusy(false);
        if (runtimeActive) renderMessages();
      }
    }
  }
}

function handleComposerKeydown(e) {
  if (e.key !== 'Enter') return;
  // The host also handles Ctrl/Alt+Enter at document level.
  e.stopPropagation();
  if (e.shiftKey || e.isComposing || e.originalEvent?.isComposing
    || e.which === 229 || e.keyCode === 229 || e.originalEvent?.keyCode === 229
    || getSettings().sendOnEnter === false) return;
  e.preventDefault();
  closeSettingsPanel();
  closeRoomList();
  closeModePicker();
  sendCurrentInput();
}

async function sendCurrentInput() {
  if (!lifecycleEnabled || cleanInProgress || !roomFilesReady) return;
  const settings = getSettings();
  if (!settings.enabled) { alert(uiText('dialog.disabled')); return; }
  if (!generationInFlight && generateWithSelectedProfile.mainPending) { alert(uiText('error.mainRequestPending')); return; }
  if (getRoomMode() === 'groupTalk') return sendGroupInput();
  if (generationInFlight) { await cancelCurrentGeneration(); return; }
  if (ordinaryStartPending) return;
  ordinaryStartPending = true;
  try {
    const text = String($('#tua-input').val() || '').trim();
    await runAssistantGeneration(text ? { text, continuation: false } : { continuation: true });
  } catch (error) {
    console.error('[Konggomul] generation start or storage failed', error);
  } finally {
    ordinaryStartPending = false;
  }
}

function renderSettings() {
  if ($('#tua-settings').length) return;
  const html = `
  <div id="tua-settings" class="inline-drawer tua-settings-mini">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>🐕 ${uiHtml('app.title')}</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content" style="display:none;">
      <div class="tua-settings-inner">
      <div class="tua-global-profile-box">
        <div class="tua-global-profile-title" id="tua-display-mode-label">${uiHtml('dock.mode')}</div>
        <div class="tua-profile-row">
          <select id="tua-display-mode" class="text_pole" aria-labelledby="tua-display-mode-label">
            <option value="floating">${uiHtml('dock.floating')}</option>
            <option value="dock-left">${uiHtml('dock.modeLeft')}</option>
            <option value="dock-right">${uiHtml('dock.modeRight')}</option>
          </select>
        </div>
      </div>
      <div class="tua-global-profile-box" id="tua-dock-position-row" hidden>
        <div class="tua-global-profile-title" id="tua-display-position-label">${uiHtml('dock.position')}</div>
        <div class="tua-profile-row">
          <select id="tua-display-position" class="text_pole" aria-labelledby="tua-display-position-label">
            <option value="above">${uiHtml('dock.above')}</option>
            <option value="below">${uiHtml('dock.below')}</option>
          </select>
        </div>
      </div>
      <div class="tua-global-profile-box">
        <div class="tua-global-profile-title" id="tua-setting-profile-label">${uiHtml('settings.profile')}</div>
        <div class="tua-profile-row">
          <select id="tua-setting-profile" class="text_pole" aria-labelledby="tua-setting-profile-label"></select>
        </div>
      </div>
      <div class="tua-global-debug-box">
        <button type="button" id="tua-guide" class="menu_button menu_button_icon"><i class="fa-solid fa-circle-question" aria-hidden="true"></i></button>
        <button type="button" id="tua-reset-character-rooms" class="menu_button tua-debug-settings-button"><i class="fa-solid fa-broom" aria-hidden="true"></i> <span>${uiHtml('settings.cleanup')}</span></button>
        <div id="tua-debug-panel"></div>
      </div>
      </div>
      </div>
    </div>
  </div>`;
  ($('#extensions_settings').length ? $('#extensions_settings') : $('#extensions_settings2')).append(html);
  hydrateGlobalSettingsUI({ allowCorrection: false });
  refreshProfiles({ silent: true });
  // Read from ST only on the local settings/selector access, not in the background.
  $('#tua-settings > .inline-drawer-header').on('click', refreshProfileOptionsOnAccess);
  $('#tua-setting-profile').on('pointerdown focus', refreshProfileOptionsOnAccess);
  $('#tua-setting-profile').on('change input', readGlobalSettingsUI);
  $('#tua-display-position').on('change', readDisplayPositionUI);
  $('#tua-display-mode').on('change', readDockModeUI);
  const guideButton = document.querySelector('#tua-guide');
  if (guideButton) {
      guideButton.setAttribute('aria-label', guideButton.title = /^ko/i.test(ctx()?.getCurrentLocale?.()) ? '사용 안내' : 'User guide');
      const heading = document.getElementById('tua-display-mode-label');
      if (heading) {
          const row = document.createElement('div');
          row.className = 'tua-settings-guide-header';
          row.style.cssText = 'display:flex;align-items:center;gap:4px;min-width:0;';
          heading.before(row);
          row.append(heading, guideButton);
      } else {
          document.querySelector('#tua-settings .tua-settings-inner')?.prepend(guideButton);
      }
      guideButton.style.cssText = 'flex:0 0 auto;margin-inline-start:auto;margin-block:0;padding:0;min-width:1.8em;width:1.8em;height:1.8em;border:0;background:transparent;box-shadow:none;';
      guideButton.onclick = event => { event.preventDefault(); event.stopPropagation(); return openQuickGuide('settings'); };
  }
  $('#tua-reset-character-rooms').on('click', openConversationDataCleanupMenu);
  typeof mountSlothDebugPanel !== "undefined" && mountSlothDebugPanel(document.getElementById('tua-debug-panel'), slothDebug, {getPopup:()=>({Popup,POPUP_TYPE})});
}

function hydrateDockModeUI(settings = getSettings()) {
  const floating = settings.displayPosition === 'floating';
  const position = floating ? settings.dockLastPosition : settings.displayPosition;
  $('#tua-display-mode').val(floating ? 'floating' : (settings.dockRestoreSide === 'right' ? 'dock-right' : 'dock-left'));
  $('#tua-display-position').val(position === 'below' ? 'below' : 'above');
  $('#tua-dock-position-row').prop('hidden', floating);
}

function hydrateGlobalSettingsUI(options = {}) {
  hydrateDockModeUI();
  renderProfileOptions(options);
}

function applyDockPreferences(position, side) {
  const settings = getSettings();
  const moved = settings.displayPosition !== position;
  const sideChanged = settings.dockRestoreSide !== side;
  if (!moved && !sideChanged) { hydrateDockModeUI(settings); return; }
  if (moved) rememberDockScroll();
  if (position !== 'floating') settings.dockLastPosition = position;
  else if (settings.displayPosition !== 'floating') settings.dockLastPosition = settings.displayPosition;
  settings.displayPosition = position;
  settings.dockRestoreSide = side;
  if (moved) {
    refreshDockPlacement();
    syncPanelViewportRepairEvents();
    updatePanelResizeObservation();
    if (panelEl?.classList.contains('tua-visible')) applyVisualSettings();
    restoreDockScroll();
  } else if (panelEl?.classList.contains('tua-docked') && panelEl.classList.contains('tua-collapsed')) {
    refreshDockPlacement();
  }
  hydrateDockModeUI(settings);
  saveSettings();
}

function readDockModeUI() {
  const settings = getSettings();
  const mode = $('#tua-display-mode').val();
  if (mode === 'floating') {
    applyDockPreferences('floating', settings.dockRestoreSide);
  } else if (mode === 'dock-left' || mode === 'dock-right') {
    const position = settings.displayPosition === 'floating' ? settings.dockLastPosition : settings.displayPosition;
    applyDockPreferences(position === 'below' ? 'below' : 'above', mode === 'dock-right' ? 'right' : 'left');
  }
}

function readDisplayPositionUI() {
  const settings = getSettings();
  if (settings.displayPosition === 'floating') { hydrateDockModeUI(settings); return; }
  const position = $('#tua-display-position').val();
  if (position === 'above' || position === 'below') applyDockPreferences(position, settings.dockRestoreSide);
}

function readGlobalSettingsUI() {
  const s = getSettings();
  const profileEl = $('#tua-setting-profile');
  if (profileEl.length) s.selectedProfile = profileEl.val() || '';
  s.profileMode = s.selectedProfile ? 'profile' : 'current';
  saveSettings();
  ensureLauncher();
}

function setDataManageScope(scope = 'character') {
  if (!['character', 'guest', 'group'].includes(scope)) return;
  dataManageScope = scope;
  $('#tua-data-scope-select').val(scope);
}

function hydratePanelSettingsUI() {
  const s = getSettings();
  setDataManageScope(dataManageScope);
  $('#tua-panel-tokens').val(s.maxTokens);
  $('#tua-panel-recent').val(s.recentMessages);
  $('#tua-panel-memory').val(getChatMemoryLimit());
  $('#tua-panel-sentence-count').val(s.sentenceCount);
  $('#tua-panel-output-language').val(s.outputLanguage);
  $('#tua-panel-user-nickname').val(s.userKongtalkNickname ?? DEFAULT_SETTINGS.userKongtalkNickname);
  $('#tua-panel-font').val(s.fontSize);
  $('#tua-panel-avatar-size').val(s.speakerAvatarSize)
    .css('--tua-avatar-slider-progress', ((s.speakerAvatarSize - 18) / 30 * 100) + '%');
  $('#tua-panel-avatar-size-value').text(s.speakerAvatarSize + 'px');
  $('#tua-panel-include-preset').prop('checked', s.includePreset !== false);
  $('#tua-panel-include-lorebook').prop('checked', s.includeLorebook !== false);
  $('#tua-panel-include-extension-memory').prop('checked', s.includeExtensionMemory !== false);
  $('#tua-panel-fixed-scrollbar').prop('checked', s.fixedScrollbar !== false);
  $('#tua-panel-send-on-enter').prop('checked', s.sendOnEnter !== false);
  $('#tua-panel-voice-note').val(getVoiceNote());
  hydrateGroupPanelOptions();
  $('.tua-theme-buttons button').removeClass('active').filter(`[data-theme="${getThemeKey()}"]`).addClass('active');
}


function renderProfileOptions(options = {}) {
  const s = getSettings();
  const selects = $('#tua-setting-profile, #tua-panel-profile');
  if (!selects.length) return;
  const profiles = (s.cachedProfiles || []).map(normalizeConnectionProfile).filter(Boolean);
  const selected = String(s.selectedProfile || '').trim();
  const selectedProfile = selected ? (profiles.find(p => p.id === selected) || profiles.find(p => p.name === selected)) : null;
  const rows = [['', uiText('settings.mainApi'), false]];
  if (selected && !selectedProfile) {
    rows.push([selected, uiText('settings.missingProfile', selected), false]);
  }
  if (!profiles.length) {
    rows.push(['', uiText('settings.noProfiles'), true]);
  } else {
    for (const p of profiles) rows.push([p.id, p.name, false]);
  }
  const value = selectedProfile?.id || selected;
  selects.each(function () {
    const unchanged = this.options.length === rows.length && rows.every(([id, label, disabled], index) => {
      const option = this.options[index];
      return option.value === id && option.text === label && option.disabled === disabled;
    });
    if (!unchanged) this.replaceChildren(...rows.map(([id, label, disabled]) => {
      const option = new Option(label, id);
      option.disabled = disabled;
      return option;
    }));
    if (this.value !== value) this.value = value;
  });
}

function readPanelSettingsUI() {
  const s = getSettings();
  const nicknameBefore = s.userKongtalkNickname;
  const visualsBefore = [s.fontSize, s.speakerAvatarSize, s.fixedScrollbar];
  const settingsBefore = JSON.stringify([s.maxTokens, s.recentMessages, s.chatMemoryLimit, s.sentenceCount, s.outputLanguage,
    s.userKongtalkNickname, s.includePreset, s.includeLorebook, s.includeExtensionMemory, ...visualsBefore, s.sendOnEnter]);

  const sentenceCount = String($('#tua-panel-sentence-count').val() || '');
  if (SENTENCE_COUNT_KEYS.has(sentenceCount)) s.sentenceCount = sentenceCount;
  const outputLanguage = String($('#tua-panel-output-language').val() || '');
  if (OUTPUT_LANGUAGE_KEYS.has(outputLanguage)) s.outputLanguage = outputLanguage;

  const tokenValue = String($('#tua-panel-tokens').val() ?? '').trim();
  if (tokenValue !== '') {
    const maxTokensRaw = Number(tokenValue);
    if (Number.isFinite(maxTokensRaw)) s.maxTokens = Math.max(100, Math.min(8000, Math.floor(maxTokensRaw)));
  }

  const recentValue = String($('#tua-panel-recent').val() ?? '').trim();
  if (recentValue !== '') {
    const recentRaw = Number(recentValue);
    if (Number.isFinite(recentRaw)) s.recentMessages = Math.max(0, Math.min(100, Math.floor(recentRaw)));
  }

  const memoryValue = String($('#tua-panel-memory').val() ?? '').trim();
  if (memoryValue !== '') {
    const memoryRaw = Number(memoryValue);
    if (Number.isFinite(memoryRaw)) {
      s.chatMemoryLimit = Math.max(5, Math.min(80, Math.floor(memoryRaw)));
      $('#tua-panel-memory').val(s.chatMemoryLimit);
    }
  }

  const nicknameEl = $('#tua-panel-user-nickname');
  if (nicknameEl.length) {
    const nickname = limitGraphemes(nicknameEl.val() ?? '', 4);
    s.userKongtalkNickname = nickname;
    if (String(nicknameEl.val() ?? '') !== nickname) nicknameEl.val(nickname);
  }

  const includePresetEl = $('#tua-panel-include-preset');
  if (includePresetEl.length) s.includePreset = includePresetEl.prop('checked') !== false;
  const includeLorebookEl = $('#tua-panel-include-lorebook');
  if (includeLorebookEl.length) s.includeLorebook = includeLorebookEl.prop('checked') !== false;
  const includeExtensionMemoryEl = $('#tua-panel-include-extension-memory');
  if (includeExtensionMemoryEl.length) s.includeExtensionMemory = includeExtensionMemoryEl.prop('checked') !== false;
  const fixedScrollbarEl = $('#tua-panel-fixed-scrollbar');
  if (fixedScrollbarEl.length) s.fixedScrollbar = fixedScrollbarEl.prop('checked') !== false;
  const sendOnEnterEl = $('#tua-panel-send-on-enter');
  if (sendOnEnterEl.length) s.sendOnEnter = sendOnEnterEl.prop('checked') !== false;

  const fontValue = String($('#tua-panel-font').val() ?? '').trim();
  if (fontValue !== '') {
    const fontRaw = Number(fontValue);
    s.fontSize = Number.isFinite(fontRaw) && fontRaw >= 10 && fontRaw <= 24 ? Math.floor(fontRaw) : DEFAULT_SETTINGS.fontSize;
    $('#tua-panel-font').val(s.fontSize);
  }

  const avatarValue = String($('#tua-panel-avatar-size').val() ?? '').trim();
  if (avatarValue !== '') {
    s.speakerAvatarSize = clampInt(avatarValue, 18, 48, DEFAULT_SETTINGS.speakerAvatarSize);
    $('#tua-panel-avatar-size').val(s.speakerAvatarSize);
    $('#tua-panel-avatar-size-value').text(s.speakerAvatarSize + 'px');
  }

  const settingsAfter = JSON.stringify([s.maxTokens, s.recentMessages, s.chatMemoryLimit, s.sentenceCount, s.outputLanguage,
    s.userKongtalkNickname, s.includePreset, s.includeLorebook, s.includeExtensionMemory, s.fontSize, s.speakerAvatarSize, s.fixedScrollbar, s.sendOnEnter]);
  if (settingsBefore !== settingsAfter) saveSettings();
  if (visualsBefore.some((value, index) => value !== [s.fontSize, s.speakerAvatarSize, s.fixedScrollbar][index])) applyVisualSettings();
  if (nicknameBefore !== s.userKongtalkNickname) renderMessages();
}

function isPanelSizeInputFocused() {
  const active = document.activeElement;
  return !!active && (active.id === 'tua-panel-width' || active.id === 'tua-panel-height');
}


function isCompactViewport() {
  const bounds = getViewportBounds();
  const w = Number(bounds.width) || 0;
  const h = Number(bounds.height) || 0;
  return w <= 640 || h <= 640;
}

function getViewportSafePanelSize(width, height) {
  const base = normalizePanelSize(width, height, false);
  const bounds = getViewportBounds();
  const margin = getPanelViewportMargin();
  const safeW = Math.max(1, (Number(bounds.width) || PANEL_DEFAULT_WIDTH) - margin * 2);
  const safeH = Math.max(1, (Number(bounds.height) || PANEL_DEFAULT_HEIGHT) - margin * 2);
  return {
    width: Math.max(Math.min(PANEL_MIN_WIDTH, safeW), Math.min(base.width, safeW)),
    height: Math.max(Math.min(PANEL_MIN_HEIGHT, safeH), Math.min(base.height, safeH)),
    reset: base.reset
  };
}

function isPanelViewportConstrained() {
  const s = getSettings();
  const base = normalizePanelSize(s.panelWidth, s.panelHeight, false);
  const safe = getViewportSafePanelSize(s.panelWidth, s.panelHeight);
  return Math.abs(base.width - safe.width) > 2 || Math.abs(base.height - safe.height) > 2;
}

function getDockHeightLimits(hostHeight, composerHeight, mobile) {
  const available = Math.max(1, Math.floor(hostHeight - composerHeight));
  // Some mobile keyboards and RP toolbars leave less than one header and input.
  // Let the host scroll both complete controls into view until the keyboard closes.
  if (mobile && available < 60) return { min: 100, max: 100, room: 32, preferred: 100, overflow: true };
  // Give both input rows space before reserving extra RP history on a soft keyboard.
  const room = Math.min(96, Math.floor(available * 0.32), Math.max(0, available - 90));
  const max = available - room;
  const min = Math.min(mobile ? 158 : 145, max);
  // The design proportions refer to the full chat column, including the RP input.
  const preferred = Math.max(min, Math.min(max, Math.round(hostHeight * 0.38)));
  return { min, max, room, preferred };
}

function isDockHomeSizing() {
  return Boolean(panelEl?.classList.contains('tua-home-active'));
}

function measureDockHeightLimits(home = false) {
  const mobile = window.matchMedia('(max-width: 640px), (pointer: coarse)').matches;
  const limits = getDockHeightLimits(dockHost.clientHeight, document.getElementById('form_sheld')?.offsetHeight || 0, mobile);
  // A user can fold either view all the way to its header without minimizing.
  return { ...limits, min: Math.min(limits.max, mobile ? 32 : 30) };
}

function setDockHeight(height, limits, home = false) {
  const bounded = Math.max(limits.min, Math.min(limits.max, Math.round(height)));
  const barOnly = limits.min <= 32 && bounded <= limits.min + 4;
  const next = barOnly ? limits.min : bounded;
  const style = panelEl.style;
  panelEl.classList.toggle(home ? 'tua-dock-home-bar-only' : 'tua-dock-chat-bar-only', barOnly);
  const key = home ? '--tua-dock-home-height' : '--tua-dock-height';
  const value = `${next}px`;
  if (style.getPropertyValue(key) !== value) style.setProperty(key, value);
  if (!home || isDockHomeSizing()) {
    const grip = panelEl.querySelector('#tua-dock-resize');
    grip.setAttribute('aria-valuemin', String(limits.min));
    grip.setAttribute('aria-valuemax', String(limits.max));
    grip.setAttribute('aria-valuenow', String(next));
  }
  return next;
}

function applyDockGeometry() {
  if (!dockHost) return;
  const viewport = window.visualViewport;
  const active = document.activeElement;
  const editing = active && dockHost.contains(active) && (
    active.isContentEditable || active.matches('textarea:not([readonly]):not(:disabled), input:not([readonly]):not(:disabled):is(:not([type]), [type="text"], [type="search"], [type="url"], [type="email"], [type="tel"], [type="password"], [type="number"])')
  );
  const keyboardVisible = Boolean(editing && viewport
    && window.matchMedia('(max-width: 640px), (pointer: coarse)').matches
    && Math.abs((viewport.scale ?? 1) - 1) < 0.02
    && viewport.height + 2 < window.innerHeight);
  const style = dockHost.style;
  // Normally defer to the host/theme height. Temporarily cap only a keyboard-
  // obstructed dock, retaining the cap during the keyboard resize sequence.
  if (keyboardVisible) {
    const bounds = dockHost.getBoundingClientRect();
    const visibleBottom = viewport.offsetTop + viewport.height;
    if (bounds.bottom > visibleBottom + 2 || style.getPropertyValue('--tua-dock-viewport')) {
      const cap = `${Math.max(1, Math.floor(visibleBottom - bounds.top))}px`;
      if (style.getPropertyValue('--tua-dock-viewport') !== cap) style.setProperty('--tua-dock-viewport', cap);
    }
  } else if (style.getPropertyValue('--tua-dock-viewport')) {
    style.removeProperty('--tua-dock-viewport');
  }
  if (dockResize) return;
  const limits = measureDockHeightLimits();
  dockHost.classList.toggle('tua-dock-overflow', limits.overflow === true);
  dockHost.classList.toggle('tua-dock-rp-tight', Boolean(keyboardVisible && limits.room < 24));
  const roomMinimum = `${limits.room}px`;
  if (style.getPropertyValue('--tua-dock-rp-min') !== roomMinimum) style.setProperty('--tua-dock-rp-min', roomMinimum);
  const settings = getSettings();
  const saved = Number(settings.dockHeights[settings.displayPosition]);
  setDockHeight(Number.isFinite(saved) && saved > 0 ? saved : limits.preferred, limits);
  const homeHeight = Number(settings.dockHomeHeights[settings.displayPosition]);
  if (Number.isFinite(homeHeight) && homeHeight > 0) {
    setDockHeight(homeHeight, measureDockHeightLimits(true), true);
  } else {
    panelEl.style.removeProperty('--tua-dock-home-height');
    panelEl.classList.remove('tua-dock-home-bar-only');
  }
}

function saveDockHeight(height, home = false) {
  const settings = getSettings();
  const heights = home ? settings.dockHomeHeights : settings.dockHeights;
  if (heights[settings.displayPosition] === height) return;
  heights[settings.displayPosition] = height;
  saveSettings();
}

function stopDockResize() {
  if (!dockResize) return;
  const { grip, pointerId, controller, frame } = dockResize;
  dockResize = null;
  controller.abort();
  if (frame !== null) cancelAnimationFrame(frame);
  try { if (grip.hasPointerCapture?.(pointerId)) grip.releasePointerCapture(pointerId); } catch { /* already released */ }
  panelEl?.classList.remove('tua-dock-resizing');
}

function startDockResize(event) {
  if (!dockHost || dockResize || (event.button !== 0 && event.pointerType !== 'touch')) return;
  if (event.target?.closest?.('button, input, select, textarea, a, [contenteditable]')) return;
  const home = isDockHomeSizing();
  const limits = measureDockHeightLimits(home);
  if (limits.min === limits.max) return;
  const grip = event.currentTarget;
  // Track the gesture on the document even if a browser cannot capture the pointer.
  try { grip.setPointerCapture?.(event.pointerId); } catch { /* document listeners remain active */ }
  event.preventDefault();
  event.stopPropagation();
  const controller = new AbortController();
  const gesture = { grip, controller, pointerId: event.pointerId, frame: null,
    home, limits, startY: event.clientY, height: panelEl.offsetHeight, delta: 0 };
  dockResize = gesture;
  panelEl.classList.add('tua-dock-resizing');
  const { signal } = controller;
  document.addEventListener('pointermove', e => {
    if (e.pointerId !== gesture.pointerId) return;
    gesture.delta = gesture.startY - e.clientY;
    if (Math.abs(gesture.delta) < 2 && gesture.frame === null) return;
    if (gesture.frame !== null) return;
    gesture.frame = requestAnimationFrame(() => {
      gesture.frame = null;
      setDockHeight(gesture.height + gesture.delta, gesture.limits, gesture.home);
    });
  }, { signal });
  const end = e => {
    if (e.pointerId !== gesture.pointerId) return;
    const delta = gesture.startY - e.clientY;
    stopDockResize();
    if (e.type === 'pointerup' && Math.abs(delta) >= 2) {
      const next = setDockHeight(gesture.height + delta, measureDockHeightLimits(gesture.home), gesture.home);
      if (next !== gesture.height) saveDockHeight(next, gesture.home);
      else applyDockGeometry();
    } else applyDockGeometry();
  };
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, end, { signal });
  grip.addEventListener('lostpointercapture', end, { signal });
  window.addEventListener('blur', () => { stopDockResize(); applyDockGeometry(); }, { signal });
}

function resizeDockFromKeyboard(event) {
  if (!dockHost || dockResize || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const home = isDockHomeSizing();
  const limits = measureDockHeightLimits(home);
  const step = event.shiftKey ? 32 : 8;
  const current = panelEl.offsetHeight;
  const next = event.key === 'Home' ? limits.min : event.key === 'End' ? limits.max
    : current + (event.key === 'ArrowUp' ? step : -step);
  if (Math.max(limits.min, Math.min(limits.max, next)) === current) return;
  const height = setDockHeight(next, limits, home);
  if (height !== current) saveDockHeight(height, home);
}

function syncPanelViewportRepairEvents() {
  if (panelEl?.classList.contains('tua-visible') &&
      !(panelEl.classList.contains('tua-docked') && panelEl.classList.contains('tua-collapsed'))) {
    bindPanelViewportRepairEvents();
  } else unbindPanelViewportRepairEvents();
}

function schedulePanelViewportRepair() {
  // A closed panel is sized/positioned when it is next shown. Keep the
  // minimized floating button clamped, but don't repaint themes on resize.
  if (!panelEl?.classList.contains('tua-visible') || panelViewportRepairRaf !== null) return;
  panelViewportRepairRaf = requestAnimationFrame(() => {
    panelViewportRepairRaf = null;
    if (!panelEl?.classList.contains('tua-visible')) return;
    if (panelEl.classList.contains('tua-docked')) applyDockGeometry();
    else {
      applyViewportPanelSize();
      applyPanelPosition();
    }
  });
}

function bindPanelViewportRepairEvents() {
  if (panelViewportRepairEventsBound) return;
  window.addEventListener('resize', schedulePanelViewportRepair, { passive: true });
  window.addEventListener('orientationchange', schedulePanelViewportRepair, { passive: true });
  window.visualViewport?.addEventListener?.('resize', schedulePanelViewportRepair, { passive: true });
  window.visualViewport?.addEventListener?.('scroll', schedulePanelViewportRepair, { passive: true });
  panelViewportRepairEventsBound = true;
}

function unbindPanelViewportRepairEvents() {
  if (!panelViewportRepairEventsBound) return;
  window.removeEventListener('resize', schedulePanelViewportRepair);
  window.removeEventListener('orientationchange', schedulePanelViewportRepair);
  window.visualViewport?.removeEventListener?.('resize', schedulePanelViewportRepair);
  window.visualViewport?.removeEventListener?.('scroll', schedulePanelViewportRepair);
  if (panelViewportRepairRaf) {
    cancelAnimationFrame(panelViewportRepairRaf);
    panelViewportRepairRaf = null;
  }
  panelViewportRepairEventsBound = false;
}

function normalizePanelSize(width, height, resetInvalid = true) {
  const w = Number(width);
  const h = Number(height);
  const valid = Number.isFinite(w) && Number.isFinite(h) &&
    w >= PANEL_MIN_WIDTH && w <= PANEL_MAX_WIDTH &&
    h >= PANEL_MIN_HEIGHT && h <= PANEL_MAX_HEIGHT;
  if (!valid && resetInvalid) return { width: PANEL_DEFAULT_WIDTH, height: PANEL_DEFAULT_HEIGHT, reset: true };
  return {
    width: Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, Math.round(Number.isFinite(w) ? w : PANEL_DEFAULT_WIDTH))),
    height: Math.max(PANEL_MIN_HEIGHT, Math.min(PANEL_MAX_HEIGHT, Math.round(Number.isFinite(h) ? h : PANEL_DEFAULT_HEIGHT))),
    reset: false
  };
}

function applyPanelSize(width, height, source = 'manual') {
  const s = getSettings();
  // Drag-resizing should clamp to the allowed min/max size, not reset to the default size.
  // Manual numeric inputs still reset clearly when the entered value is invalid.
  const next = normalizePanelSize(width, height, source === 'manual');
  s.panelWidth = next.width;
  s.panelHeight = next.height;
  saveSettings();
  applyVisualSettings();
  hydratePanelSettingsUI();
  if (next.reset && source === 'manual') setStatus(`창 크기 값이 범위를 벗어나 기본값 ${PANEL_DEFAULT_WIDTH}×${PANEL_DEFAULT_HEIGHT}로 복귀했습니다.`);
  else if (source === 'manual') setStatus(`창 크기를 ${next.width}×${next.height}로 저장했습니다.`);
}

function applyManualPanelSizeFromUI() {
  applyPanelSize($('#tua-panel-width').val(), $('#tua-panel-height').val(), 'manual');
}


function isSimpleThemeKey(themeKey = getThemeKey()) {
  return themeKey === 'blackWhite' || themeKey === 'simple';
}

function applyThemeUI() {
  const themeKey = getThemeKey();
  const theme = getTheme();
  const simple = isSimpleThemeKey(themeKey);
  $('.tua-theme-buttons button[data-theme="custom"]').text(getLocalizedCustomThemeName());
  if (panelEl) {
    panelEl.setAttribute('data-tua-theme', themeKey);
    panelEl.style.setProperty('--tua-current-intro-icon', JSON.stringify(theme.introIcon || ''));
    $('#tua-title-icon').text(theme.titleIcon).toggle(!!theme.titleIcon);
    $('#tua-title-text').text(simple && !panelEl.classList.contains('tua-docked') ? '' : uiText('app.short'));
    $('#tua-settings-icon').text(theme.titleIcon).toggle(!!theme.titleIcon);
    $('#tua-settings-title-text').text(uiText(simple ? 'app.settingsShort' : 'app.settings'));
    // Keep functional Font Awesome icons through theme changes.
    // Theme title, mascot, and send icon continue using the theme's own emojis.
    refreshSendButtonState();
    $('#tua-collapsed-button .tua-collapsed-emoji').text(theme.titleIcon).toggle(!!theme.titleIcon);
  }
  if (dockRestoreButton) dockRestoreButton.textContent = theme.titleIcon || THEMES.konggomul.titleIcon;
  const entryIcon = document.querySelector('#tua-extension-menu-entry .tua-extension-menu-icon');
  if (entryIcon) {
    if (entryIcon.textContent !== theme.menuIcon) entryIcon.textContent = theme.menuIcon;
    const display = theme.menuIcon ? '' : 'none';
    if (entryIcon.style.display !== display) entryIcon.style.display = display;
  }
}

function applyViewportPanelSize() {
  const s = getSettings();
  const visualSize = getViewportSafePanelSize(s.panelWidth, s.panelHeight);
  const style = document.documentElement.style;
  for (const [key, value] of [
    ['--tua-panel-width', `${visualSize.width}px`],
    ['--tua-panel-height', `${visualSize.height}px`],
  ]) {
    if (style.getPropertyValue(key) !== value) style.setProperty(key, value);
  }
}

function applyVisualSettings() {
  const s = getSettings();
  document.documentElement.style.setProperty('--tua-font-size', `${s.fontSize}px`);
  document.documentElement.style.setProperty('--tua-speaker-avatar-size', `${s.speakerAvatarSize}px`);
  const docked = panelEl?.classList.contains('tua-docked');
  if (!docked) applyViewportPanelSize();
  if (panelEl) {
    panelEl.classList.toggle('tua-collapsed', !!s.collapsed);
    panelEl.classList.toggle('tua-fixed-scrollbar', s.fixedScrollbar !== false);
  }
  applyRoomActionsCollapseState();
  applyThemeUI();
  if (!docked) applyPanelPosition();
}

function setStatus(_text) { /* v4.5.0: keep settings panel quiet; no visible action status text. */ }

function renderAll() {
  homeRenderPending = true;
  panelRenderPending = !canRenderPanel();
  if (panelRenderPending) return;
  panelEl.classList.toggle('tua-home-active', homeVisible);
  $('#tua-home-button').toggle(!homeVisible);
  $('#tua-home').attr('aria-hidden', homeVisible || panelEl.classList.contains('tua-dock-menu-open') ? 'false' : 'true');
  $('#tua-char-name').text(homeVisible ? uiText('home.title') : getRoomMode() === 'groupTalk'
    ? getGroupParticipants().map(item => item.name).join(', ') : getSpeakerName());
  const currentMode = getRoomMode();
  const binding = currentMode === 'guestOoc' ? normalizeGuestPersonaBinding(getActiveRoom()?.personaBinding) : null;
  $('#tua-mode-badge').text(homeVisible ? uiText('home.list') : binding ? modeUiLabel(currentMode) + ' · ' + uiText('guest.personaLabel', binding.name, binding.rpCharacterName || '—') : modeUiLabel(currentMode));
  if (!homeVisible) {
    const activeRoom = getActiveRoom();
    $('#tua-active-room-title').text(`${activeRoom?.pinned ? '📌 ' : ''}${getRoomDisplayTitle(activeRoom)}`);
    const pinLabel = uiText(activeRoom?.pinned ? 'panel.unpinRoom' : 'panel.pinRoom');
    $('#tua-pin-room').toggleClass('active', !!activeRoom?.pinned).attr({ title: pinLabel, 'aria-label': pinLabel });
  }
  panelEl.classList.toggle('tua-group-active', !homeVisible && currentMode === 'groupTalk');
  if ($('#tua-in-panel-settings').hasClass('open')) hydratePanelSettingsUI();
  if (homeVisible) renderHome();
  else {
    restoreRoomDraft();
    renderMessages({ updateLists: false });
    renderRoomList();
    renderPendingQuote();
    syncComposerUI();
  }
  applyVisualSettings();
}


function leaveHomeForRoom() {
  homeVisible = false;
  panelEl?.classList.remove('tua-home-choosing-mode', 'tua-home-settings-open');
}

function showHome() {
  cancelMessageLongPress();
  hideContextMenu();
  homeVisible = true;
  closeRoomList(); closeModePicker(); closeSettingsPanel();
  hideRoomContextMenu();
  $('#tua-home-search').val('');
  renderAll();
}

// All stores are read, not copied or merged. Regular rooms belong only to
// the currently selected RP character; guest/group stores remain shared.
function getVisibleRoomEntries() {
  const keys = [getCharKey(), GUEST_ROOM_STORE_KEY, GROUP_ROOM_STORE_KEY];
  const entries = [];
  for (const ownerKey of keys) {
    // A freshly displayed default room is not a saved conversation.
    if (roomFilesReady && roomFileIndex && !roomFileIndex.keys.includes(ownerKey) && !unsavedRoomOwners.has(ownerKey)) continue;
    const saved = roomStateCharKey === ownerKey ? roomState : getServerRoomStore()[ownerKey];
    for (const room of getSortedRooms(saved || { rooms: [] })) entries.push({ room, ownerKey });
  }
  entries.sort((a, b) => {
    if (!!a.room.pinned !== !!b.room.pinned) return a.room.pinned ? -1 : 1;
    const aLast = getRoomSortTime(a.room);
    const bLast = getRoomSortTime(b.room);
    if (aLast !== bLast) return bLast - aLast;
    return Number(b.room.createdAt || 0) - Number(a.room.createdAt || 0);
  });
  return entries;
}

function getHomeParticipants(room) {
  if (getRoomMode(room) === 'groupTalk') {
    const installed = getGroupParticipants(room).map(item => item.name);
    return installed.length ? installed.join(', ') : (room.groupCharacterKeys || []).join(', ');
  }
  if (getRoomMode(room) === 'guestOoc') return String(room.guestCharacterName || '');
  return getCharName();
}

function renderHome({ reuseEntries = false } = {}) {
  if (!homeVisible && !panelEl?.classList.contains('tua-dock-menu-open')) return;
  if (!reuseEntries) homeRenderPending = true;
  if (!canRenderPanel()) { panelRenderPending = true; return; }
  if (panelEl.classList.contains('tua-home-choosing-mode') || panelEl.classList.contains('tua-home-settings-open')) return;
  const list = $('#tua-home-list');
  if (!list.length) return;
  const query = panelEl.classList.contains('tua-docked') && !panelEl.classList.contains('tua-dock-menu-open')
    ? '' : String($('#tua-home-search').val() || '').trim().toLocaleLowerCase();
  $('#tua-home-search-clear').toggle(!!query);
  if (homeRenderPending || !homeRoomEntries) {
    homeRoomEntries = getVisibleRoomEntries().map(entry => {
      const title = getRoomDisplayTitle(entry.room);
      const participants = getHomeParticipants(entry.room);
      return { ...entry, title, participants, haystack: [title, participants].join(' ').toLocaleLowerCase() };
    });
    homeRenderPending = false;
  }
  const entries = query ? homeRoomEntries.filter(entry => entry.haystack.includes(query)) : homeRoomEntries;
  const rows = [];
  if (!entries.length) rows.push('<div class="tua-home-empty">' + uiHtml(query ? 'home.noResults' : 'home.empty') + '</div>');
  for (const {room,ownerKey,title,participants} of entries) {
    const mode = getRoomMode(room);
    const icon = mode === 'groupTalk' ? '👥' : mode === 'guestOoc' ? '💬' : '🐕';
    const last = (Array.isArray(room.messages) ? room.messages : [])
      .findLast(msg => isRoomSortConversationMessage(msg, room) &&
        !(msg.role === 'assistant' && isKongtalkIntroContent(String(msg.content || ''))));
    const preview = last ? String(last.content || '').replace(/\s+/g, ' ').slice(0, 85) : uiText('room.noMessages');
    const label = title;
    const participantSuffix = participants ? ' · ' + participants : '';
    rows.push('<button type="button" class="tua-home-room" role="listitem" data-owner="' +
      escapeHtml(ownerKey) + '" data-id="' + escapeHtml(room.id) + '">' +
      '<span class="tua-home-room-icon" aria-hidden="true">' + icon + '</span>' +
      '<span class="tua-home-room-copy"><b>' + escapeHtml(label) + '</b>' +
      '<small>' + escapeHtml(modeUiLabel(mode) + participantSuffix) + '</small>' +
      '<span class="tua-home-room-preview">' + escapeHtml(preview) + '</span></span>' +
      (room.pinned ? '<span class="tua-home-pin" aria-label="📌">📌</span>' : '') + '</button>');
  }
  const markup = rows.join('');
  if (list[0]._tuaHomeMarkup !== markup) {
    list.empty().append(markup);
    list[0]._tuaHomeMarkup = markup;
  }
}

async function openSelectedRoom(ownerKey, id) {
  if (!id || !ownerKey) return false;
  // A stale button must never redirect to another room by fallback selection.
  if (!getVisibleRoomEntries().some(entry => entry.ownerKey === ownerKey && entry.room.id === id)) {
    renderHome(); return false;
  }
  hideRoomContextMenu();
  closeSettingsPanel();
  if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
  if (ownerKey !== roomStateCharKey) {
    const loaded = await loadRooms({ storageKey: ownerKey, selectedRoomId: id, skipRender: true });
    if (!loaded) return false;
  } else if (roomState.rooms.some(room => room.id === id)) {
    activeRoomId = id;
  }
  if (getActiveRoom()?.id !== id || !roomState.rooms.some(room => room.id === id)) {
    renderHome(); return false;
  }
  const selected = getActiveRoom();
  if (!await ensureGuestVoiceNoteOwner(selected) || roomStateCharKey !== ownerKey || getActiveRoom()?.id !== id) return false;
  rememberLastActiveRoom();
  if (getRoomMode(selected) === 'guestOoc' && selected.guestCharacterKey) rememberRecentGuest(selected.guestCharacterKey);
  closeRoomList(); closeModePicker();
  leaveHomeForRoom();
  renderAll();
  scrollMessagesToBottom();
  return true;
}

function toggleRoomList(force) {
  const list = $('#tua-room-list');
  if (!list.length) return;
  if (panelEl.classList.contains('tua-docked')) {
    const wasOpen = panelEl.classList.contains('tua-dock-menu-open');
    const open = typeof force === 'boolean' ? force : !wasOpen;
    if (open === wasOpen) return;
    if (open && homeVisible) panelEl.style.setProperty('--tua-dock-menu-height', panelEl.offsetHeight + 'px');
    panelEl.classList.toggle('tua-dock-menu-open', open);
    $('#tua-active-room-title, #tua-dock-menu').attr('aria-expanded', String(open));
    $('#tua-home').attr('aria-hidden', homeVisible || open ? 'false' : 'true');
    if (!open) {
      panelEl.style.removeProperty('--tua-dock-menu-height');
      $('#tua-home-search').val('');
      $('#tua-home-search-clear').hide();
      cancelRoomLongPress();
    }
    if (open || homeVisible) renderHome({ reuseEntries: !open });
    return;
  }
  const open = typeof force === 'boolean' ? force : !list.hasClass('open');
  if (!open && !list.hasClass('open')) return;
  list.toggleClass('open', open);
  $('#tua-active-room-title').attr('aria-expanded', String(open));
  if (open) renderRoomList();
}

function renderRoomList() {
  const list = $('#tua-room-list');
  if (panelEl?.classList.contains('tua-docked')) {
    if (panelEl.classList.contains('tua-dock-menu-open')) renderHome();
    return;
  }
  if (!list.length || !canRenderMessages() || !list.hasClass('open')) return;
  const entries = getVisibleRoomEntries();
  const rows = [];
  for (const { room, ownerKey } of entries) {
    const count = Array.isArray(room.messages) ? room.messages.length : 0;
    const active = room.id === activeRoomId && ownerKey === roomStateCharKey ? 'active' : '';
    const pinned = room.pinned ? 'pinned' : '';
    const last = (Array.isArray(room.messages) ? room.messages : []).findLast(msg => isRoomSortConversationMessage(msg, room))?.content ?? uiText('room.noMessages');
    const binding = getRoomMode(room) === 'guestOoc' ? normalizeGuestPersonaBinding(room.personaBinding) : null;
    const roomMode = modeUiLabel(getRoomMode(room)) + (binding ? ' · ' + uiText('guest.personaLabel', binding.name, binding.rpCharacterName || '—') : '');
    const title = (room.pinned ? '📌 ' : '') + getRoomDisplayTitle(room);
    rows.push('<button class="tua-room-item ' + active + ' ' + pinned + '" data-id="' + escapeHtml(room.id) + '" data-owner="' + escapeHtml(ownerKey) + '"><span><b>' + escapeHtml(title) + '</b><small>' + escapeHtml(roomMode) + ' · ' + escapeHtml(String(last).slice(0, 34)) + '</small></span><em>' + count + '</em></button>');
  }
  const markup = rows.join('');
  if (list[0]._tuaRoomListMarkup === markup) return;
  list.children('.tua-room-item').remove();
  list.append(markup);
  list[0]._tuaRoomListMarkup = markup;
  list.find('.tua-room-item')
    .on('click.tuaRoom', async function (e) {
      if (roomContextSuppressClick) {
        e.preventDefault();
        roomContextSuppressClick = false;
        return;
      }
      await openSelectedRoom(String($(this).attr('data-owner') || ''),
        String($(this).attr('data-id') || ''));
    })
    .on('contextmenu.tuaRoom', function (e) {
      e.preventDefault();
      cancelRoomLongPress();
      void openRoomContextMenuForRoom($(this).attr('data-id'), e.clientX, e.clientY, $(this).attr('data-owner'));
    })
    .on('pointerdown.tuaRoom', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.pointerType === 'mouse' && e.buttons !== 1) return;
      scheduleRoomLongPress($(this).attr('data-id'), e.clientX, e.clientY, $(this).attr('data-owner'));
    })
    .on('pointermove.tuaRoom', e => moveRoomLongPress(e.clientX, e.clientY))
    .on('pointerup.tuaRoom pointercancel.tuaRoom pointerleave.tuaRoom', finishRoomLongPress);
}

function scrollMessagesToBottom() {
  if (!canRenderMessages()) return;
  const el = document.getElementById('tua-messages');
  if (!el) return;
  const owner = el.dataset.renderRoom;
  if (getRoomMode() === 'groupTalk') { el.scrollTop = el.scrollHeight || 0; return; }
  // Multiple render callers in the same frame share one trailing scroll.
  // A stale request must never move a newly opened room.
  if (el._tuaScrollRequest?.owner === owner) return;
  const request = { owner };
  el._tuaScrollRequest = request;
  const run = () => {
    if (el._tuaScrollRequest !== request) return;
    el._tuaScrollRequest = null;
    if (canRenderMessages() && el.isConnected && el.dataset.renderRoom === owner) el.scrollTop = el.scrollHeight || 0;
  };
  el.scrollTop = el.scrollHeight || 0;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

function hasMessageSelection(box) {
  const selection = window.getSelection?.();
  return !!selection && !selection.isCollapsed && selection.containsNode(box, true);
}

function renderMessages({ updateLists = true } = {}) {
  if (!canRenderPanel()) { panelRenderPending = true; homeRenderPending = true; return; }
  if (homeVisible) { renderHome(); return; }
  const box = document.getElementById('tua-messages');
  if (!box) return;
  const room = getActiveRoom();
  if (getRoomMode(room) === 'groupTalk') {
    renderGroupMessages(room);
  } else {
    const follow = box.scrollHeight - box.clientHeight - box.scrollTop < 48 && !hasMessageSelection(box);
    const userName = getUserKongtalkNickname();
    const speaker = getSpeakerName(room);
    const avatarUrl = getKongtalkCharacterAvatarUrl(getSpeakerCharacter(room));
    const labels = getMessageRenderLabels();
    const { changed, switched } = reconcileMessageNodes(box, room, (node, message) => {
      const name = message.role === 'declaration' ? '' : message.role === 'user' ? userName : speaker;
      const showAvatar = !!(name && message.role === 'assistant' && !message.loading && !message.error);
      return updateMessageNode(node, message, name, showAvatar ? avatarUrl : '', showAvatar, labels);
    });
    if (changed) {
      hideContextMenu();
      if (switched || follow) box.scrollTop = box.scrollHeight;
    }
  }
  if (updateLists) renderRoomList();
}

function switchAssistantVariant(messageId, direction) {
  if (generationInFlight) return;
  const room = getActiveRoom();
  const message = room?.messages?.find(item => String(item.id) === String(messageId || ''));
  if (!message) return;
  const state = getAssistantVariantState(message);
  if (state.variants.length < 2) return;
  const delta = Number(direction) < 0 ? -1 : 1;
  const nextIndex = (state.variantIndex + delta + state.variants.length) % state.variants.length;
  if (!selectAssistantVariant(message, nextIndex)) return;
  const now = Date.now();
  room.updatedAt = now;
  roomState.updatedAt = now;
  saveRooms();
  renderMessages();
}

function bindVariantNavigationHandlers(box) {
  const buttons = '.tua-variant-nav button';
  $(box)
    .on('pointerdown.tuaVariant pointerup.tuaVariant pointercancel.tuaVariant', buttons, e => e.stopPropagation())
    .on('click.tuaVariant', buttons, function (e) {
      e.preventDefault();
      e.stopPropagation();
      const messageId = $(this).closest('.tua-msg').data('id');
      switchAssistantVariant(messageId, Number($(this).data('variant-direction')));
    });
}


async function copyTextToClipboard(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      setStatus('복사했습니다.');
      return true;
    }
  } catch (e) {
    console.warn('[TUA] navigator.clipboard failed, using fallback', e);
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    setStatus(ok ? '복사했습니다.' : '복사에 실패했습니다.');
    return ok;
  } catch (e) {
    console.warn('[TUA] copy fallback failed', e);
    setStatus('복사에 실패했습니다.');
    return false;
  }
}

function ensureContextMenu() {
  if (contextMenuEl) return contextMenuEl;
  contextMenuEl = document.createElement('div');
  contextMenuEl.id = 'tua-context-menu';
  contextMenuEl.innerHTML = `
    <button data-action="copy">${uiHtml('message.copy')}</button>
    <button data-action="edit">${uiHtml('message.edit')}</button>
    <button data-action="reply">${uiHtml('message.reply')}</button>
    <button data-action="regenerate">${uiHtml('message.regenerate')}</button>
    <button data-action="delete" class="danger">${uiHtml('message.delete')}</button>`;
  document.body.appendChild(contextMenuEl);
  contextMenuButtonClickHandler = async e => {
    const btn = e.target.closest('button');
    if (!btn || !contextMenuEl) return;
    const id = contextMenuEl.dataset.msgId;
    const msg = getActiveRoom()?.messages.find(x => x.id === id);
    if (!msg) return hideContextMenu();
    const action = btn.dataset.action;
    hideContextMenu();
    if (action === 'copy') await copyTextToClipboard(msg.content);
    if (action === 'edit') await editMessage(id);
    if (action === 'reply') beginQuotedReply(id);
    if (action === 'delete') deleteMessage(id);
    if (action === 'regenerate') await regenerateAssistantMessage(id);
  };
  contextMenuDocumentClickHandler = e => {
    if (!contextMenuEl) return;
    if (!contextMenuEl.contains(e.target) && !e.target.closest('.tua-msg')) hideContextMenu();
  };
  contextMenuEl.addEventListener('click', contextMenuButtonClickHandler);
  return contextMenuEl;
}

function hideContextMenu() {
  if (contextMenuEl) contextMenuEl.classList.remove('open');
  if (contextMenuDocumentClickHandler) document.removeEventListener('click', contextMenuDocumentClickHandler);
}

function openContextMenuForMessage(id, x, y) {
  const menu = ensureContextMenu();
  menu.dataset.msgId = id;
  menu.dataset.tuaTheme = getThemeKey();
  menu.querySelector('[data-action="regenerate"]')?.toggleAttribute('hidden', !canRegenerateAssistantMessage(id));
  const replyButton = menu.querySelector('[data-action="reply"]');
  if (replyButton) replyButton.disabled = generationInFlight && activeGenerationTask?.phase !== 'delivery';
  const editButton = menu.querySelector('[data-action="edit"]');
  if (editButton) editButton.disabled = !canEditMessage(getActiveRoom()?.messages.find(item => item.id === id));
  const deleteButton = menu.querySelector('[data-action="delete"]');
  if (deleteButton) deleteButton.disabled = generationInFlight;
  document.addEventListener('click', contextMenuDocumentClickHandler);
  showContextMenuAt(menu, x, y);
}

function showContextMenuAt(menu, x, y) {
  if (!menu) return;
  const viewport = dockHost ? getViewportBounds() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  menu.style.maxHeight = dockHost ? `${Math.max(1, viewport.height - 8)}px` : '';
  menu.style.overflowY = dockHost ? 'auto' : '';
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.classList.add('open');
  const rect = menu.getBoundingClientRect();
  const left = Math.max(viewport.left, Math.min(Number(x) || 0, viewport.left + viewport.width - rect.width - 4));
  const top = Math.max(viewport.top, Math.min(Number(y) || 0, viewport.top + viewport.height - rect.height - 4));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function ensureRoomContextMenu() {
  if (roomContextMenuEl) return roomContextMenuEl;
  roomContextMenuEl = document.createElement('div');
  roomContextMenuEl.id = 'tua-room-context-menu';
  roomContextMenuEl.innerHTML = `
    <button data-action="pin" hidden></button>
    <button data-action="rename">${uiHtml('room.rename')}</button>
    <button data-action="change-mode">${uiHtml('room.changeMode')}</button>
    <button data-action="delete" class="danger">${uiHtml('room.delete')}</button>`;
  document.body.appendChild(roomContextMenuEl);

  roomContextMenuButtonClickHandler = e => {
    const button = e.target.closest('button');
    if (!button || !roomContextMenuEl) return;
    const roomId = roomContextMenuEl.dataset.roomId;
    const room = roomState.rooms.find(item => item.id === roomId);
    const action = button.dataset.action;
    hideRoomContextMenu();
    if (!room) return;
    if (action === 'pin' && !generationInFlight) toggleActiveRoomPinned(room);
    if (action === 'rename') renameRoomById(roomId);
    if (action === 'change-mode') beginRoomModeChange(roomId);
    if (action === 'delete' && confirm(uiText('dialog.deleteNamedRoom', room.title || uiText('room.name')))) deleteRoom(roomId);
  };
  roomContextMenuDocumentClickHandler = e => {
    if (!roomContextMenuEl) return;
    if (!roomContextMenuEl.contains(e.target) && !e.target.closest('.tua-room-item, .tua-home-room, #tua-active-room-title')) hideRoomContextMenu();
  };
  roomContextMenuEl.addEventListener('click', roomContextMenuButtonClickHandler);
  return roomContextMenuEl;
}

function hideRoomContextMenu() {
  if (roomContextMenuEl) roomContextMenuEl.classList.remove('open');
  if (roomContextMenuDocumentClickHandler) document.removeEventListener('click', roomContextMenuDocumentClickHandler);
}

async function openRoomContextMenuForRoom(roomId, x, y, ownerKey = roomStateCharKey) {
  if (ownerKey !== roomStateCharKey) {
    if (generationInFlight) return;
    const loaded = await loadRooms({ storageKey: ownerKey, selectedRoomId: roomId, skipRender: true });
    if (!loaded) return;
    rememberLastActiveRoom();
    renderAll();
  }
  if (!roomState.rooms.some(room => room.id === roomId)) return;
  hideContextMenu();
  const menu = ensureRoomContextMenu();
  menu.dataset.roomId = roomId;
  menu.dataset.tuaTheme = getThemeKey();
  const pinButton = menu.querySelector('[data-action="pin"]');
  if (pinButton) {
    const docked = panelEl?.classList.contains('tua-docked');
    pinButton.hidden = !docked;
    pinButton.style.display = docked ? '' : 'none';
    pinButton.textContent = uiText(roomState.rooms.find(item => item.id === roomId)?.pinned ? 'panel.unpinRoom' : 'panel.pinRoom');
    pinButton.disabled = generationInFlight;
  }
  const modeButton = menu.querySelector('[data-action="change-mode"]');
  if (modeButton) modeButton.disabled = generationInFlight || ['guestOoc', 'groupTalk'].includes(getRoomMode(roomState.rooms.find(item => item.id === roomId)));
  document.addEventListener('click', roomContextMenuDocumentClickHandler);
  showContextMenuAt(menu, x, y);
}

function beginRoomModeChange(roomId) {
  if (generationInFlight) {
    alert(uiText('dialog.modeBusy'));
    return;
  }
  const room = roomState.rooms.find(item => item.id === roomId);
  if (!room) return;
  if (getRoomMode(room) === 'guestOoc' || getRoomMode(room) === 'groupTalk') {
    alert(uiText(getRoomMode(room) === 'groupTalk' ? 'group.modeLocked' : 'dialog.guestModeLocked'));
    return;
  }
  closeSettingsPanel();
  closeRoomList();
  toggleModePicker(true, roomId);
}

function cancelRoomLongPress() {
  clearTimeout(longPressTimer);
  longPressTimer = null;
  roomLongPressState = null;
}

function scheduleRoomLongPress(roomId, x, y, ownerKey = roomStateCharKey) {
  cancelRoomLongPress();
  roomLongPressState = { roomId, x, y, ownerKey };
  longPressTimer = setTimeout(() => {
    if (!roomLongPressState || roomLongPressState.roomId !== roomId) return;
    roomContextSuppressClick = true;
    void openRoomContextMenuForRoom(roomId, x, y, ownerKey);
    roomLongPressState = null;
    longPressTimer = null;
  }, 620);
}

function moveRoomLongPress(x, y) {
  if (!roomLongPressState) return;
  if (Math.abs(Number(x) - roomLongPressState.x) > MESSAGE_LONG_PRESS_MOVE_CANCEL_PX
    || Math.abs(Number(y) - roomLongPressState.y) > MESSAGE_LONG_PRESS_MOVE_CANCEL_PX) cancelRoomLongPress();
}

function finishRoomLongPress() {
  cancelRoomLongPress();
  if (roomContextSuppressClick) setTimeout(() => { roomContextSuppressClick = false; }, 180);
}

function cancelMessageLongPress() {
  clearTimeout(messageLongPressTimer);
  messageLongPressTimer = null;
  messageLongPressState = null;
}

function bindMessagePressHandlers(box) {
  const messages = '.tua-msg:not(.tua-locked)';
  $(box)
    .on('contextmenu.tuaPress', messages, function (e) {
      e.preventDefault();
      cancelMessageLongPress();
      openContextMenuForMessage($(this).data('id'), e.clientX, e.clientY);
    })
    .on('pointerdown.tuaPress', messages, function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.pointerType === 'mouse' && e.buttons !== 1) return;
      const id = $(this).data('id');
      const x = e.clientX;
      const y = e.clientY;
      cancelMessageLongPress();
      messageLongPressState = { id, x, y };
      messageLongPressTimer = setTimeout(() => {
        if (!messageLongPressState || messageLongPressState.id !== id) return;
        openContextMenuForMessage(id, x, y);
        messageLongPressState = null;
        messageLongPressTimer = null;
      }, MESSAGE_LONG_PRESS_MS);
    })
    .on('pointermove.tuaPress', messages, function (e) {
      if (!messageLongPressState) return;
      const dx = Math.abs(e.clientX - messageLongPressState.x);
      const dy = Math.abs(e.clientY - messageLongPressState.y);
      if (dx > MESSAGE_LONG_PRESS_MOVE_CANCEL_PX || dy > MESSAGE_LONG_PRESS_MOVE_CANCEL_PX) cancelMessageLongPress();
    })
    .on('pointerup.tuaPress pointercancel.tuaPress pointerleave.tuaPress', messages, cancelMessageLongPress);
}

function ensureExtensionMenuEntry() {
  const menu = document.querySelector('#extensionsMenu');
  if (!menu) return false;
  if (document.getElementById('tua-extension-menu-entry')) return true;

  const entry = document.createElement('div');
  entry.id = 'tua-extension-menu-entry';
  entry.className = 'list-group-item flex-container flexGap5 interactable tua-extension-menu-entry';
  entry.setAttribute('role', 'button');
  entry.setAttribute('tabindex', '0');
  entry.innerHTML = `<span class="tua-extension-menu-icon extensionsMenuExtensionButton">${escapeHtml(getTheme().menuIcon)}</span><span class="tua-extension-menu-text">${uiHtml('app.title')}</span>`;
  entry.addEventListener('click', async () => {
    const st = getSettings();
    if (!st.enabled) {
      st.enabled = true;
      saveSettings();
      hydrateGlobalSettingsUI();
    }
    await openPanelWhenReady();
  });
  entry.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      entry.click();
    }
  });
  menu.appendChild(entry);
  return true;
}

function ensureLauncher() {
  return ensureExtensionMenuEntry();
}

function restoreRoomDraft() {
  const key = activeRoomId ? JSON.stringify([roomStateCharKey, activeRoomId]) : null;
  if (key === composerDraftKey) return;
  composerDraftKey = key;
  $('#tua-input').val(roomDrafts.get(key) || '');
  autoGrowInput();
}

function clearRoomDraft(ownerKey = roomStateCharKey, roomId = activeRoomId) {
  roomDrafts.delete(JSON.stringify([ownerKey, roomId]));
  $('#tua-input').val('');
  autoGrowInput();
}

function autoGrowInput() {
  const el = document.getElementById('tua-input');
  if (!el) return;
  const min = 34;
  el.style.height = `${min}px`;
  el.style.height = `${Math.max(min, el.scrollHeight)}px`;
}


function bindRuntimeEvents() {
  const context = ctx();
  if (!chatChangedHandler) {
    chatChangedHandler = async () => {
      if (!runtimeActive || !lifecycleEnabled || cleanInProgress || !panelEl) return;
      const eventEpoch = lifecycleEpoch;
      try {
        // The room state still belongs to the previous character until the new load
        // completes. Cancel first so loading placeholders are saved only to that
        // previous character and can never be copied into the next one.
        if (generationInFlight && (isSharedRoomStore(roomStateCharKey) || !isGenerationStorageContextCurrent(activeGenerationTask))) {
          await cancelCurrentGeneration({ persist: true, render: false, announce: false });
        }
        // A hidden panel has no room list to refresh. Keep the cancellation
        // above for active responses; synchronize the owner when reopened.
        if (!canRenderPanel() && !generationInFlight && !ordinaryStartPending && !groupStartPending) {
          panelRenderPending = true;
          homeRenderPending = true;
          return;
        }
        const owner = getCharKey();
        const needsOwnerSwitch = roomStateCharKey !== owner
          && (homeVisible ? !generationInFlight : !isSharedRoomStore(roomStateCharKey));
        if (needsOwnerSwitch) await loadRooms({ expectedLifecycleEpoch: eventEpoch, storageKey: owner });
        else if (await ensureRoomOwnerLoaded(owner, eventEpoch) && eventEpoch === lifecycleEpoch && owner === getCharKey()) renderAll();
      } catch (error) {
        console.warn('[Konggomul] CHAT_CHANGED handler failed', error);
      }
    };
  }
  if (!characterEditedHandler) {
    characterEditedHandler = () => {
      if (!runtimeActive || !lifecycleEnabled || cleanInProgress) return;
      renderAll();
    };
  }
  if (!eventHandlersBound) {
    context.eventSource?.on?.(context.event_types?.CHAT_CHANGED, chatChangedHandler);
    context.eventSource?.on?.(context.event_types?.CHARACTER_EDITED, characterEditedHandler);
    eventHandlersBound = true;
  }
}

function unbindRuntimeEvents() {
  const context = ctx();
  const off = context.eventSource?.off || context.eventSource?.removeListener;
  if (eventHandlersBound && typeof off === 'function') {
    try { off.call(context.eventSource, context.event_types?.CHAT_CHANGED, chatChangedHandler); } catch {}
    try { off.call(context.eventSource, context.event_types?.CHARACTER_EDITED, characterEditedHandler); } catch {}
    eventHandlersBound = false;
  }
}


function cleanupRuntimeState() {
  clearCollapsedUnreadReply();
  runtimeActive = false;
  unbindRuntimeEvents();
  unbindPanelViewportRepairEvents();
  stopDockResize();
  clearDockHost();
  removeDockRestoreButton();
  dockScrollPosition = null;
  document.getElementById('tua-extension-menu-entry')?.remove();
  clearTimeout(longPressTimer);
  longPressTimer = null;
  roomLongPressState = null;
  roomContextSuppressClick = false;
  modePickerTargetRoomId = null;
  cancelMessageLongPress();
  draggingPanel = null;
  resizingPanel = null;
  collapsedButtonSuppressClick = false;
  document.body.classList.remove('tua-panel-dragging-body', 'tua-panel-resizing-body');
  hideContextMenu();
  hideRoomContextMenu();
  if (contextMenuEl) {
    if (contextMenuButtonClickHandler) contextMenuEl.removeEventListener('click', contextMenuButtonClickHandler);
    if (contextMenuDocumentClickHandler) document.removeEventListener('click', contextMenuDocumentClickHandler);
    contextMenuEl.remove();
    contextMenuEl = null;
    contextMenuButtonClickHandler = null;
    contextMenuDocumentClickHandler = null;
  }
  if (roomContextMenuEl) {
    if (roomContextMenuButtonClickHandler) roomContextMenuEl.removeEventListener('click', roomContextMenuButtonClickHandler);
    if (roomContextMenuDocumentClickHandler) document.removeEventListener('click', roomContextMenuDocumentClickHandler);
    roomContextMenuEl.remove();
    roomContextMenuEl = null;
    roomContextMenuButtonClickHandler = null;
    roomContextMenuDocumentClickHandler = null;
  }
  pendingQuote = null;
  composerDraftKey = null;
  pendingPersonaChoice = false;
  lastRequestPreview = null;
  dataManageScope = 'character';
  homeVisible = true;
  homeRoomEntries = null;
  homeRenderPending = true;
  panelRenderPending = true;
  // Do not call ensurePanel()/setPanelVisible() during teardown.
  panelInteractionController?.abort();
  panelInteractionController = null;
  clearTimeout(collapsedSuppressTimer);
  collapsedSuppressTimer = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  resizeObservationTarget = null;
  if (panelEl) $(panelEl).remove();
  panelEl = null;
  $('#tua-settings').remove();
  for (const key of ['--tua-font-size', '--tua-speaker-avatar-size', '--tua-panel-width', '--tua-panel-height']) {
    document.documentElement.style.removeProperty(key);
  }
}

function cancelPendingInitialization() {
  if (appReadyInitHandler) {
    try {
      const context = ctx();
      const source = context.eventSource;
      const event = context.event_types?.APP_READY;
      if (typeof source?.off === 'function') source.off(event, appReadyInitHandler);
      else if (typeof source?.removeListener === 'function') source.removeListener(event, appReadyInitHandler);
    } catch {}
    appReadyInitHandler = null;
  }
}

// Prepare only visible owner stores on ordinary access. The index retains
// other identities; explicit cleanup loads requested snapshots before counting or deleting.
async function prepareRoomAccess(epoch = lifecycleEpoch) {
  const current = () => runtimeActive && lifecycleEnabled && !cleanInProgress && epoch === lifecycleEpoch;
  if (!current()) return false;
  if (roomAccessPromise) {
    const pending = roomAccessPromise;
    if (pending.epoch === epoch) return pending.promise;
    await pending.promise.catch(() => undefined);
    return current() ? prepareRoomAccess(epoch) : false;
  }
  if (preparedRoomAccessEpoch === epoch) return true;
  const work = (async () => {
    const filesLoaded = await withRoomStorageLock(() => initializeRoomFileStorage(epoch));
    if (!filesLoaded || !current()) return false;
    bindLegacyCharacterKeys();
    if (!await loadRooms({ expectedLifecycleEpoch: epoch, skipRender: true }) || !current()) return false;
    panelRenderPending = true;
    homeRenderPending = true;
    await attemptAutomaticLegacyCleanup();
    if (!current()) return false;
    if (resumedRoomResetCount) {
      const completed = resumedRoomResetCount;
      resumedRoomResetCount = 0;
      alert(uiText('dialog.cleanupResumed', completed));
    }
    preparedRoomAccessEpoch = epoch;
    return true;
  })();
  const pending = { epoch, promise: work };
  roomAccessPromise = pending;
  try { return await work; }
  finally { if (roomAccessPromise === pending) roomAccessPromise = null; }
}

async function openPanelWhenReady({ expand = false, persistPreference = true } = {}) {
  const epoch = lifecycleEpoch;
  const alive = () => runtimeActive && lifecycleEnabled && !cleanInProgress && epoch === lifecycleEpoch;
  if (!alive()) return false;
  ensurePanel();
  const panel = panelEl, request = {};
  if (panel._tuaAccessRequest) return false;
  if (expand) setPanelCollapsed(false);
  panel._tuaAccessRequest = request;
  panel.classList.add('tua-access-pending');
  const current = () => alive() && panelEl === panel && panel._tuaAccessRequest === request;
  // Show a closeable shell, not stale room controls. Migration and any pending
  // verified writes can finish safely without resurrecting a closed panel.
  setPanelVisible(true, { persistPreference: false });
  let ready = false;
  try {
    if (!await prepareRoomAccess(epoch) || !current()) return false;
    const owner = getCharKey();
    if (!generationInFlight && !ordinaryStartPending && !groupStartPending &&
        roomStateCharKey !== owner && (homeVisible || !isSharedRoomStore(roomStateCharKey))) {
      if (!await loadRooms({ expectedLifecycleEpoch: epoch, storageKey: owner, skipRender: true }) || !current()) return false;
      panelRenderPending = true;
      homeRenderPending = true;
    } else if (!await ensureRoomOwnerLoaded(owner, epoch) || !current() || owner !== getCharKey()) return false;
    if (owner !== getCharKey()) return false;
    ready = true;
    delete panel._tuaAccessRequest;
    panel.classList.remove('tua-access-pending');
    setPanelVisible(true, { persistPreference });
    return true;
  } catch (error) {
    if (current()) alert(uiText('dialog.storageInitFailed', uiErrorDetail(error)));
    return false;
  } finally {
    if (!ready && current()) setPanelVisible(false, { persistPreference: false });
  }
}

async function init() {
  if (!lifecycleEnabled || cleanInProgress) return false;
  if (initialized) return true;
  if (initPromise) return initPromise;

  const runEpoch = lifecycleEpoch;
  const run = (async () => {
    runtimeActive = true;
    getSettings();
    renderSettings();
    if (!ensureLauncher()) return false;
    homeVisible = true;
    const startupSettings = getSettings();
    if (startupSettings.enabled && startupSettings.openOnStart) {
      if (startupSettings.displayPosition === 'floating') startupSettings.collapsed = true;
      if (startupSettings.collapsed) setPanelVisible(true, { persistPreference: false });
      else await openPanelWhenReady({ persistPreference: false });
    }
    if (!lifecycleEnabled || cleanInProgress || runEpoch !== lifecycleEpoch) return false;
    initialized = true;
    return true;
  })();
  initPromise = run;

  try {
    return await run;
  } finally {
    if (initPromise === run) initPromise = null;
  }
}

let roomMigrationErrorShown = false;
function reportRoomMigrationError(error) {
  console.error('[Konggomul] server-file room storage initialization failed', error);
  if (roomMigrationErrorShown) return;
  roomMigrationErrorShown = true;
  if (error?.name === 'KonggomulResetResumeError') {
    alert(uiText('dialog.cleanupResumeFailed', uiErrorDetail(error)));
  } else {
    alert(uiText('dialog.storageInitFailed', uiErrorDetail(error)));
  }
}

function requestInit() {
  void init().catch(reportRoomMigrationError);
}

jQuery(() => {
  if (!lifecycleEnabled) return;
  try {
    const context = ctx();
    appReadyInitHandler = async () => {
      if (!lifecycleEnabled || cleanInProgress) return;
      try {
        await init();
        if (roomFilesReady && !explicitRoomSelectionThisSession && !generationInFlight && lifecycleEnabled) {
          bindLegacyCharacterKeys();
          if (canRenderPanel() && !isSharedRoomStore(roomStateCharKey) && roomStateCharKey !== getCharKey()) await loadRooms();
        }
        // Startup can begin before SillyTavern finishes restoring its global
        // settings. Retry once when APP_READY fires if copies still remain.
        if (roomFilesReady && Object.keys(getSettings().characterRooms || {}).length) {
          await attemptAutomaticLegacyCleanup();
        }
        if (homeVisible) renderHome();
      } catch (error) { reportRoomMigrationError(error); }
    };
    if (context.eventSource && context.event_types?.APP_READY) context.eventSource.on(context.event_types.APP_READY, appReadyInitHandler);
  } catch (e) { console.error('[TUA] init failed', e); }
});

export function onActivate() {
  // SillyTavern may await activate hooks during startup. Initialization is started
  // once from the lifecycle hook and does not poll or schedule fallback retries.
  lifecycleEnabled = true;
  cleanInProgress = false;
  requestInit();
}

export function onEnable() {
  lifecycleEnabled = true;
  cleanInProgress = false;
  lifecycleEpoch += 1;
  const epoch = lifecycleEpoch;
  const pending = initPromise || roomAccessPromise?.promise;
  if (pending) void pending.catch(() => undefined).finally(() => {
    if (lifecycleEnabled && epoch === lifecycleEpoch) requestInit();
  });
  else requestInit();
}

export async function onDisable() {
  lifecycleEnabled = false;
  const epoch = ++lifecycleEpoch;
  roomLoadSequence += 1;
  initialized = false;
  cancelPendingInitialization();
  // Queue the last edited voice note before removing the UI.
  const noteSave = flushVoiceNoteSave().catch(() => undefined);
  cleanupRuntimeState();
  try {
    if (generationInFlight) await cancelCurrentGeneration({ persist: true, render: false, announce: false });
    await noteSave;
    await roomSaveQueue;
  } catch (error) {
    console.warn('[Konggomul] pending storage write failed during disable', error);
  } finally {
    if (!lifecycleEnabled && epoch === lifecycleEpoch && unsavedRoomOwners.size && roomFileStoreCache) {
      try {
        const pending = Object.fromEntries([...unsavedRoomOwners].filter(key => Object.hasOwn(roomFileStoreCache, key)).map(key => [key, roomFileStoreCache[key]]));
        if (Object.keys(pending).length) {
          // Only on a failed save at disable, not on normal saves or resets.
          const recoveryPath = await withRoomStorageLock(() => backupLegacyRooms(pending, ctx()));
          alert(uiText('error.unsavedDisableBackup', recoveryPath));
        }
      } catch (error) {
        console.warn('[Konggomul] could not preserve unsaved changes before disable', error);
        alert(uiText('error.unsavedDisableFailed'));
      }
    }
    // Keep failed snapshots available on an in-page re-enable for export.
    // A real page reload still requires exporting failed saves beforehand.
    if (!lifecycleEnabled && epoch === lifecycleEpoch && !unsavedRoomOwners.size) {
      roomFilesReady = false;
      roomFileStoreCache = null;
      roomFileIndex = null;
      roomFileRevisions = {};
    }
  }
}

export async function onClean() {
  lifecycleEnabled = false;
  lifecycleEpoch += 1;
  persistenceEpoch += 1;
  roomLoadSequence += 1;
  cleanInProgress = true;
  clearPendingVoiceNoteSave();
  cancelPendingInitialization();
  cleanupRuntimeState();
  roomDrafts.clear();
  try {
    if (generationInFlight) await cancelCurrentGeneration({ persist: false, render: false, announce: false });
    await roomSaveQueue.catch(() => undefined);
    roomFilesReady = false;
    roomFileStoreCache = null;
    roomFileIndex = null;
    roomFileRevisions = {};
    unsavedRoomOwners.clear();
    const context = ctx();
    if (context?.extensionSettings) delete context.extensionSettings[MODULE_NAME];
    context?.saveSettingsDebounced?.();
    roomState = { rooms: [] };
    roomStateCharKey = null;
    activeRoomId = null;
    roomSaveQueue = Promise.resolve();
    try { resizeObserver?.disconnect?.(); } catch {}
    resizeObserver = null;
    panelEl?.remove?.();
    panelEl = null;
    $('#tua-settings').remove();
    initialized = false;
  } catch (error) {
    console.warn('[Konggomul] clean hook failed', error);
  } finally {
    cleanInProgress = false;
  }
}

function openQuickGuide(topic = 'start') {
    const ko = /^ko/i.test(ctx()?.getCurrentLocale?.());
    const panel = buildAmbasaGuide(document, {
  "title": [
    "콩고물 톡 사용 안내",
    "Konggomul Talk guide"
  ],
  "starts": {
    "kt": "start",
    "room": "modes",
    "settings": "start"
  },
  "pages": [
    {
      "key": "start",
      "nav": [
        "대화 시작",
        "Start"
      ],
      "heading": [
        "본편 밖에 별도의 대화방 만들기",
        "Start a room outside the main RP"
      ],
      "lead": [
        "확장 메뉴에서 콩고물 톡을 열고 홈의 새로운 대화를 선택하세요. 콩톡의 메시지는 메인 RP와 별도로 저장됩니다.",
        "Open Konggomul Talk from Extensions and choose New conversation on Home. Its messages are stored separately from the main RP."
      ],
      "steps": [
        {
          "icon": "plug",
          "label": [
            "연결 프로필",
            "Connection profile"
          ],
          "body": [
            "공통 설정에서 대화에 사용할 연결을 지정하세요.",
            "Choose the connection used for room conversations in common settings."
          ]
        },
        {
          "icon": "comment",
          "label": [
            "새로운 대화",
            "New conversation"
          ],
          "body": [
            "현재 RP 캐릭터로 여러 방을 만들고 각각 다른 모드를 지정할 수 있습니다.",
            "Create several rooms for the current character, each with its own mode."
          ]
        },
        {
          "icon": "user-plus",
          "label": [
            "게스트톡",
            "Guest Talk"
          ],
          "body": [
            "다른 설치된 캐릭터를 골라 별도의 1:1 대화를 시작합니다.",
            "Choose another installed character and start a separate one-to-one room."
          ]
        },
        {
          "icon": "users",
          "label": [
            "그룹톡",
            "Group Talk"
          ],
          "body": [
            "두 명 이상의 캐릭터를 초대해 한 방에서 이야기합니다.",
            "Invite two or more characters into a shared room."
          ]
        }
      ]
    },
    {
      "key": "modes",
      "nav": [
        "대화 모드",
        "Modes"
      ],
      "heading": [
        "어떤 역할로 대화할까요?",
        "Choose the role for your conversation"
      ],
      "lead": [
        "방마다 모드와 대화 기록이 분리됩니다. 같은 캐릭터라도 잡담방과 상담방을 각각 만들 수 있습니다.",
        "Rooms keep their modes and histories separately. Make a casual room and an advisory room for the same character."
      ],
      "steps": [
        {
          "icon": "comment",
          "label": [
            "콩톡",
            "Kong Talk"
          ],
          "body": [
            "현재 RP 캐릭터와 본편 밖에서 잡담합니다.",
            "Chat with your current RP character outside the main story."
          ]
        },
        {
          "icon": "book-open",
          "label": [
            "RP 어시",
            "RP Assistant"
          ],
          "body": [
            "감정선, 다음 전개와 답변 방향을 상의합니다. OOC는 요청했을 때 작성합니다.",
            "Discuss emotions, next developments and responses. OOC is written when requested."
          ]
        },
        {
          "icon": "user-plus",
          "label": [
            "게스트톡",
            "Guest Talk"
          ],
          "body": [
            "다른 캐릭터와 별도의 1:1 대화를 진행합니다.",
            "Talk one-to-one with another character."
          ]
        },
        {
          "icon": "users",
          "label": [
            "그룹톡",
            "Group Talk"
          ],
          "body": [
            "여러 캐릭터의 답변을 한 번의 API 요청으로 생성합니다. 참여자와 분량을 조정할 수 있습니다.",
            "Generate replies from several characters in one API request. Adjust participants and length."
          ]
        },
        {
          "icon": "shuffle",
          "label": [
            "평행우주 AU",
            "Parallel AU"
          ],
          "body": [
            "현대 AU와 반대 성격 AU에서 본편을 작품처럼 함께 봅니다.",
            "Watch the main RP as a story with a modern AU or opposite-personality AU character."
          ]
        }
      ],
      "demo": {
        "type": "choices",
        "title": [
          "모드 비교",
          "Compare room modes"
        ],
        "options": [
          {
            "label": [
              "콩톡",
              "Kong Talk"
            ],
            "body": [
              "오늘 있었던 일을 캐릭터와 잡담합니다.",
              "Chat casually about today with your character."
            ],
            "icon": "comment"
          },
          {
            "label": [
              "RP 어시",
              "RP Assistant"
            ],
            "body": [
              "캐릭터의 감정과 다음 장면을 상담합니다.",
              "Discuss emotions and the next scene."
            ],
            "icon": "book-open"
          },
          {
            "label": [
              "게스트톡",
              "Guest Talk"
            ],
            "body": [
              "다른 캐릭터와 1:1 방을 엽니다.",
              "Open a separate one-to-one room with another character."
            ],
            "icon": "user-plus"
          },
          {
            "label": [
              "그룹톡",
              "Group Talk"
            ],
            "body": [
              "여러 캐릭터가 한 방에 답합니다.",
              "Several characters reply in one room."
            ],
            "icon": "users"
          }
        ]
      }
    },
    {
      "key": "context",
      "nav": [
        "참고 맥락",
        "Context"
      ],
      "heading": [
        "대화에 참고할 범위 조절하기",
        "Control the context your room uses"
      ],
      "lead": [
        "콩톡은 메인 RP를 참고할 수 있지만 콩톡 대화를 메인 RP에 주입하는 기능은 아닙니다.",
        "Konggomul Talk can refer to the main RP, but does not inject its conversation back into the main RP."
      ],
      "steps": [
        {
          "icon": "sliders",
          "label": [
            "모드별 고급 설정",
            "Mode settings"
          ],
          "body": [
            "각 모드의 기억 범위와 답변 길이 등 제공되는 옵션을 필요한 경우 조절합니다.",
            "Adjust the available memory range and response length options per mode if needed."
          ]
        },
        {
          "icon": "book",
          "label": [
            "로어와 이전 대화",
            "Lore and history"
          ],
          "body": [
            "설정에서 참고 범위를 조절하세요. 범위를 넓히면 모델 입력이 늘어날 수 있습니다.",
            "Use the context settings to control what is consulted. A wider range can increase model input."
          ]
        },
        {
          "icon": "users",
          "label": [
            "그룹톡 참여자",
            "Group participants"
          ],
          "body": [
            "그룹톡의 참여 캐릭터를 변경할 수 있습니다. 방의 기록과 메인 RP는 별개입니다.",
            "Change group participants as needed. Room history remains separate from the main RP."
          ]
        }
      ]
    },
    {
      "key": "layout",
      "nav": [
        "화면과 방 관리",
        "Layout and rooms"
      ],
      "heading": [
        "편한 위치에서 대화하고 방을 정리하기",
        "Chat where you like and manage rooms"
      ],
      "lead": [
        "플로팅과 도킹은 대화 기록을 바꾸지 않는 표시 방식입니다.",
        "Floating and docking are display modes that do not change your chat history."
      ],
      "steps": [
        {
          "icon": "display",
          "label": [
            "플로팅과 도킹",
            "Floating and docking"
          ],
          "body": [
            "플로팅은 이동하고 크기를 조절할 수 있습니다. 도킹은 입력창 위나 아래에 배치합니다.",
            "Move and resize a floating panel, or dock it above or below the input."
          ]
        },
        {
          "icon": "bars",
          "label": [
            "홈과 접기",
            "Home and collapse"
          ],
          "body": [
            "홈에서 방을 검색합니다. 접으면 작은 아이콘으로 남고 닫으면 패널이 사라집니다.",
            "Find rooms on Home. Collapse keeps a small icon; close removes the panel."
          ]
        },
        {
          "icon": "thumbtack",
          "label": [
            "고정과 이름 변경",
            "Pin and rename"
          ],
          "body": [
            "방 제목을 우클릭하거나 길게 눌러 고정, 이름 변경, 모드 변경, 삭제를 선택할 수 있습니다.",
            "Right-click or hold a room title to pin, rename, change mode or delete."
          ]
        },
        {
          "icon": "shield-halved",
          "label": [
            "저장과 백업",
            "Saving and backup"
          ],
          "body": [
            "방 기록은 같은 실리태번 서버와 계정에서 이어 사용할 수 있습니다. 정리 전 필요한 기록을 확인하세요.",
            "Continue room histories on the same SillyTavern server and account. Check saved records before cleanup."
          ]
        }
      ]
    }
  ]
}, ko, topic, 'konggomul-talk');
    return new Popup(panel, POPUP_TYPE.TEXT, '', {
        leftAlign:true, allowVerticalScrolling:true, okButton:ko?'닫기':'Close',
    }).show();
}

function buildAmbasaGuide(doc, guide, ko, topic, slug, options = {}) {
    const lang = ko ? 0 : 1, tr = pair => pair[lang], pages = guide.pages;
    const start = guide.starts?.[topic] || topic;
    let active = Math.max(0, pages.findIndex(p => p.key === start));
    const panel = doc.createElement("section");
    panel.dataset.quickGuide = slug;
    panel.className = "ambasa-guide";
    const add = (parent, tag, cls, text) => {
        const el = doc.createElement(tag);
        if (cls) el.className = cls;
        if (text != null) el.textContent = text;
        if (parent) parent.append(el);
        return el;
    };
    const btn = (parent, label, cls, action) => {
        const b = add(parent, "button", cls, label); b.type = "button"; b.addEventListener("click", action); return b;
    };
    const icons = {"wand-magic-sparkles":"\ue2ca","book-open":"\uf518","book":"\uf02d","brain":"\uf5dc","sliders":"\uf1de","circle-info":"\uf05a","magnifying-glass":"\uf002","link":"\uf0c1","circle":"\uf111","ban":"\uf05e","code-merge":"\uf387","scissors":"\uf0c4","compress":"\uf066","pen":"\uf304","floppy-disk":"\uf0c7","arrow-rotate-left":"\uf2ea","clock":"\uf017","file-lines":"\uf15c","users":"\uf0c0","user":"\uf007","user-plus":"\uf234","globe":"\uf0ac","language":"\uf1ab","calendar-days":"\uf073","comment":"\uf075","comments":"\uf086","shuffle":"\uf074","map-location-dot":"\uf5a0","location-dot":"\uf3c5","rotate":"\uf2f1","list":"\uf03a","tag":"\uf02b","thumbtack":"\uf08d","gear":"\uf013","display":"\ue163","shield-halved":"\uf3ed","bars":"\uf0c9","calculator":"\uf1ec","chart-simple":"\ue473","scale-balanced":"\uf24e","plug":"\uf1e6","code-branch":"\uf126","gift":"\uf06b","eye":"\uf06e","font":"\uf031","sort":"\uf0dc","external-link":"\uf35d","chevron-left":"\uf053","chevron-right":"\uf054"};
    const icon = (parent, name, color) => {
        if (!name) return;
        const i = add(parent, options.web ? "span" : "i", options.web ? "ag-glyph" : "fa-solid fa-" + name);
        if (options.web) i.textContent = icons[name] || "\uf05a";
        i.setAttribute("aria-hidden", "true"); if (color) i.style.color = color;
        return i;
    };
    const style = add(panel, "style");
    style.textContent = (options.web ? "@font-face{font-family:AmbasaGuideGlyphs;src:url('../assets/iriver-native/webfonts/fa-solid-900.woff2') format('woff2');font-weight:900}.ambasa-guide .ag-glyph{font-family:AmbasaGuideGlyphs;font-weight:900;font-style:normal}" : "") +
        `.ambasa-guide{width:100%;max-width:36rem;box-sizing:border-box;margin:0 auto;text-align:start;line-height:1.5;overflow-wrap:anywhere;--ag-line:color-mix(in srgb,currentColor 20%,transparent);--ag-soft:color-mix(in srgb,currentColor 6%,transparent)}
        .ambasa-guide *{box-sizing:border-box}
        .ambasa-guide :is(h3,h4,p){margin:0}
        .ambasa-guide .ag-title{font-size:1.13em;font-weight:650;text-align:start;margin:0 0 .6em}
        .ambasa-guide .ag-nav{display:flex;flex-wrap:wrap;gap:3px 5px;border-bottom:1px solid var(--ag-line);padding-bottom:7px;margin-bottom:12px}
        .ambasa-guide .ag-button{appearance:none;font:inherit;color:inherit;background:transparent;border:1px solid transparent;box-shadow:none;border-radius:5px;padding:4px 8px;min-height:30px;min-width:30px;max-width:100%;cursor:pointer;text-align:center}
        .ambasa-guide .ag-nav .ag-button,.ambasa-guide .ag-demo-choices .ag-button{font-size:.88em;line-height:1.3;white-space:normal}
        .ambasa-guide .ag-button:is(:hover,:focus-visible){background:var(--ag-soft);border-color:var(--ag-line)}
        .ambasa-guide .ag-button[aria-pressed=true]{background:var(--ag-soft);border-color:var(--ag-line);font-weight:650}
        .ambasa-guide .ag-button:disabled{opacity:.35;cursor:default}
        .ambasa-guide .ag-body{display:grid;gap:10px;min-width:0}
        .ambasa-guide .ag-body h4{font-size:1.06em;line-height:1.35;font-weight:650}
        .ambasa-guide .ag-lead{opacity:.87;font-size:.94em}
        .ambasa-guide .ag-steps{display:grid;gap:0;min-width:0}
        .ambasa-guide .ag-step{display:grid;grid-template-columns:27px minmax(0,1fr);align-items:start;gap:8px;padding:9px 0;border-top:1px solid var(--ag-line)}
        .ambasa-guide .ag-step:first-child{border-top:0}
        .ambasa-guide .ag-step-icon{display:grid;place-items:center;border-radius:5px;background:var(--ag-soft);height:27px}
        .ambasa-guide .ag-step strong{display:block;font-weight:650;font-size:.95em;margin:0 0 2px}
        .ambasa-guide .ag-step p{font-size:.92em;line-height:1.48}
        .ambasa-guide .ag-demo{border:1px solid var(--ag-line);padding:10px;border-radius:7px;display:grid;gap:8px;min-width:0}
        .ambasa-guide .ag-demo strong{font-size:.93em}
        .ambasa-guide .ag-demo-choices{display:flex;flex-wrap:wrap;gap:4px}
        .ambasa-guide .ag-demo-choices i,.ambasa-guide .ag-demo-choices .ag-glyph{margin-inline-end:5px}
        .ambasa-guide .ag-example{white-space:pre-line;background:var(--ag-soft);padding:8px;border-radius:5px;font-size:.92em;line-height:1.5;min-width:0}
        .ambasa-guide .ag-demo-note{font-size:.79em;opacity:.68}
        .ambasa-guide .ag-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-top:12px;border-top:1px solid var(--ag-line);padding-top:9px}
        .ambasa-guide .ag-manual{display:inline-flex;align-items:center;gap:5px;color:inherit;font-size:.87em;text-decoration:underline;text-underline-offset:2px}
        .ambasa-guide .ag-controls{display:flex;align-items:center;gap:4px;margin-inline-start:auto;flex-shrink:0}
        .ambasa-guide .ag-count{font-size:.82em;font-variant-numeric:tabular-nums;min-width:3.2em;text-align:center;opacity:.8}
        .ambasa-guide .ag-budget-bar{height:12px;border-radius:4px;display:flex;overflow:hidden;background:var(--ag-soft)}
        .ambasa-guide .ag-budget-bar>span:first-child{background:#5995ed}
        .ambasa-guide .ag-budget-bar>span:last-child{flex:1;background:#36a269}
        .ambasa-guide input[type=range]{width:100%;max-width:100%;margin:0}
        .ambasa-guide .ag-budget-caption{font-variant-numeric:tabular-nums;font-size:.88em;white-space:pre-line}
        @media(max-width:360px){.ambasa-guide .ag-button{padding:4px 6px}.ambasa-guide .ag-step{grid-template-columns:24px minmax(0,1fr);gap:6px}.ambasa-guide .ag-step-icon{height:24px}}`;
    add(panel,"h3","ag-title",tr(guide.title));
    const nav = add(panel,"nav","ag-nav"); nav.setAttribute("aria-label",ko?"사용 안내 목차":"Guide contents");
    const body = add(panel,"div","ag-body");
    const footer = add(panel,"div","ag-footer");
    const manual = add(footer,"a","ag-manual");
    manual.href = "https://ambasas2.github.io/"+(ko?"ko":"en")+"/"+slug+".html";
    manual.target="_blank"; manual.rel="noopener noreferrer"; icon(manual,"external-link");
    manual.append(doc.createTextNode(ko?"사용설명서 바로가기":"Open user guide"));
    const controls = add(footer,"div","ag-controls");
    const previous = btn(controls,"","ag-button",()=>show(active-1)); icon(previous,"chevron-left"); previous.setAttribute("aria-label",ko?"이전 페이지":"Previous page");
    const count = add(controls,"span","ag-count"); count.setAttribute("role","status");
    const next = btn(controls,"","ag-button",()=>show(active+1)); icon(next,"chevron-right"); next.setAttribute("aria-label",ko?"다음 페이지":"Next page");
    const tabs = pages.map((p,i)=>{const b=btn(nav,tr(p.nav),"ag-button",()=>show(i)); b.dataset.guidePage=p.key; return b;});
    function renderDemo(parent,demo) {
        const sample=add(parent,"section","ag-demo"); add(sample,"strong","",tr(demo.title));
        if(demo.type==="choices"){
            const group=add(sample,"div","ag-demo-choices"); group.setAttribute("role","group"); group.setAttribute("aria-label",tr(demo.title));
            const example=add(sample,"div","ag-example"); example.setAttribute("aria-live","polite");
            const buttons=demo.options.map((o,i)=>{const b=btn(group,"","ag-button",()=>select(i)); b.dataset.guideDemoChoice=String(i); icon(b,o.icon,o.color); b.append(doc.createTextNode(tr(o.label))); return b;});
            function select(i){buttons.forEach((b,j)=>b.setAttribute("aria-pressed",String(i===j)));example.textContent=tr(demo.options[i].body);}
            select(0);
        } else if(demo.type==="budget"){
            add(sample,"p","ag-lead",tr(demo.lead));
            const range=add(sample,"input"); range.type="range";range.min="2000";range.max="6000";range.step="500";range.value="3000";range.setAttribute("aria-label",ko?"책별 예산 예시":"Example book cap");
            const bar=add(sample,"div","ag-budget-bar"); bar.setAttribute("aria-hidden","true"); const used=add(bar,"span"); add(bar,"span");
            const caption=add(sample,"p","ag-budget-caption"); caption.setAttribute("aria-live","polite");
            const render=()=>{const n=Number(range.value);used.style.width=(2000/n*100)+"%";caption.textContent=ko?`최대 ${n.toLocaleString("ko-KR")}토큰\n상시 2,000 / 추가 가능 ${(n-2000).toLocaleString("ko-KR")}`:`Cap ${n.toLocaleString("en-US")} tokens\nAlways on 2,000 / Remaining ${(n-2000).toLocaleString("en-US")}`;};
            range.addEventListener("input",render);render();
        }
        add(sample,"small","ag-demo-note",ko?"연습용 예시입니다. 실제 설정이나 데이터는 바뀌지 않습니다.":"Practice example. No actual settings or data are changed.");
    }
    function show(index){
        if(index<0||index>=pages.length)return;
        active=index;const p=pages[index];panel.dataset.guideActive=p.key;
        tabs.forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
        body.replaceChildren();add(body,"h4","",tr(p.heading));add(body,"p","ag-lead",tr(p.lead));
        const steps=add(body,"div","ag-steps");
        for(const step of p.steps){
            const item=add(steps,"div","ag-step");icon(add(item,"span","ag-step-icon"),step.icon,step.color);
            const text=add(item,"div");add(text,"strong","",tr(step.label));add(text,"p","",tr(step.body));
        }
        if(p.demo)renderDemo(body,p.demo);
        previous.disabled=index===0;next.disabled=index===pages.length-1;count.textContent=(index+1)+" / "+pages.length;
        const scroller = panel.closest(".popup-content, .lm-popup-body, dialog");
        if (scroller) scroller.scrollTop = 0;
    }
    show(active);
    return panel;
}

