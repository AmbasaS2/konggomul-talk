# 🐕 Konggomul Talk

**Konggomul Talk is a SillyTavern assistant extension for chatting outside the active RP—with the current character, another invited character, or several characters together in a group chat.**

The character card, persona, and selected RP context can inform the conversation, but Konggomul Talk messages remain separate from the main RP. The former Apply to RP summary/injection feature has been removed.


## 📸 Screenshots

<p align="center">
  <a href="assets/readme/guides/preview.webp"><img src="assets/readme/guides/preview.webp" alt="콩고물 톡 / Konggomul Talk" width="640" /></a>
</p>

## 📥 Installation and First Steps

**Current version: 5.6.12.** The original floating interface remains the default. To dock Konggomul Talk, choose a mode in the extension settings.

1. In SillyTavern, open **Extensions → Install extension** (sometimes under extension management).
2. Paste `https://github.com/AmbasaS2/konggomul-talk`, install, and reload the page.
3. Open a character chat with a working main API, or select a dedicated saved connection profile under Extensions settings → Konggomul Talk. Leave it blank to use the current main API.
4. Open the **Konggomul Talk** panel from the extensions menu → Home → New conversation (or select an existing room).
5. Choose a conversation mode and start chatting. These conversations are stored separately from the main RP.

**First try:** Choose ordinary Kongtalk and send a message. Guest Talk, Group Talk, RP context and answer language are optional; read their settings only when you need them.


## ✨ At a Glance

- **A separate place to talk:** Chat with characters outside the active RP without adding Konggomul messages to the main story.
- **Different rooms and modes:** Use Kongtalk, RP Assistant, Guest Talk, Parallel Universe AU, or Group Talk.
- **Context when needed:** Select which RP messages, lorebooks, and accessible extension memories to reference.
- **Personalization and history:** Change themes and reply settings; save and manage conversation data separately.

## 🏠 Home: New Chats and Saved Rooms

<p align="center">
  <a href="assets/readme/guides/home.webp"><img src="assets/readme/guides/home.webp" alt="홈과 대화 목록 / Home and saved rooms" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

A fresh load opens **Home** instead of automatically selecting the last conversation.

- **New conversation:** Open the mode picker to create a room.
- **Conversations:** See pinned rooms first, then rooms ordered by their latest messages.
- **Search:** Find rooms by title or participant names. In docked mode, open the room menu to show search.
- **Open a room / return home:** Select a saved room to open its own history. In floating mode, use the house button; in docked mode, use the room menu to show the list.
- **Which rooms appear:** Normal rooms belong to the current RP character. Saved Guest Talk and Group Talk rooms remain accessible across RP changes.

<details>
<summary>Home layout and storage notes</summary>

The Home screen does not create a separate room or duplicate chat data. Home and chat headers keep the same height within each theme. Header and room-toolbar function icons use Font Awesome; the theme mascot and send-button emojis stay unchanged.

</details>

## 🌍 Interface Language

Konggomul Talk automatically follows the **SillyTavern UI language**. No separate language selector is needed.

- Localized interface: **English, Korean, Japanese, Simplified Chinese, Traditional Chinese, and Spanish**. Other SillyTavern locales fall back to English. Error notices also follow the UI locale; original diagnostic details remain in the browser console.
- This applies to extension settings, room and mode controls, the Guest Talk picker, tooltips, and confirmation/error dialogs.
- **Output language is separate**: the Korean / English / English–Korean bilingual options for AI replies work as before. An optional **Auto (SillyTavern UI language)** setting is also available. Character cards, role prompts, and saved conversations are not translated.
- Existing room names that users previously created are kept as-is.

## ⚙️ Extension Settings

Manage the display mode, dock position, connection API, saved conversation cleanup, and debug logs under **Extensions → Konggomul Talk (콩고물 톡)**.

| Setting | Description |
|---|---|
| **Mode selection** | **Floating mode** (default), **Docked mode (icon left)** or **Docked mode (icon right)**. The icon appears after Extensions or before Send, respectively. |
| **Dock position** | **Above input** or **Below input**, shown only in docked mode. The last dock position is remembered when switching to floating mode. In docked mode, drag the header outside its buttons to resize; minimize to the small theme icon beside the RP input and click it to restore. Closing removes the icon. Floating geometry and docked Home/conversation heights are saved independently for each dock position. |
| **Connection Profile (연결 프로필)** | Selects a connection profile saved in Connection Manager. Opening the settings or accessing the selector refreshes the list; deleted profiles are not kept in the active list. A missing selected profile is retained and never falls back to the main API. Leave it blank to use the current main API. |
| **Conversation Data Cleanup (대화 데이터 정리)** | Choose **Reset all conversation data** (ordinary, Guest and Group Talk) or **Reset by character** (ordinary rooms of the selected character, including unmatched stored characters). A blank default room is shown without saving an empty file. Voice notes, main RP chats, theme and connection settings are kept. |
| **🐞 Debug Logs (디버그 로그)** | Shows recent request and error information and lets you copy or clear the logs. |

If a selected dedicated API profile cannot be found, the extension reports an error instead of silently falling back to the main API.

Before resetting saved conversation data, close or refresh SillyTavern on other devices connected as the same user.

## 💬 Konggomul Talk Panel



Choose **Konggomul Talk** from the Extensions menu to open the panel.

### Floating and docked layouts

Choose **Mode selection**, then **Dock position** (when docked) in extension settings without reloading. The same panel and conversation are reused; the current room, draft and reading position are retained when switching layouts.

| Position | Layout |
|---|---|
| Floating (default) | Independent movable window |
| Above input | RP messages → Konggomul Talk → RP input |
| Below input | RP messages → RP input → Konggomul Talk |

In docked mode, Konggomul Talk occupies part of the RP layout with its own conversation and input. The compact header keeps the theme icon, room menu, +, settings, minimize and close in one row. Only + has a themed background and border; the four action icons use the same size and spacing. The current room name is shown in a conversation.

<p align="center">
  <a href="assets/readme/guides/dock-layout-en.webp"><img src="assets/readme/guides/dock-layout-en.webp" alt="Dock above the RP input with Home, and below the input with a conversation" width="640" /></a>
</p>

The room menu reuses the existing Home list within the dock. On Home, it toggles inline search; in a conversation, it opens the same room list. Right-click or long-press a room for management. Settings and mode selection scroll within the current dock instead of opening above it.

Drag an empty part of the header up to expand or down to fold the dock to just the header. There is no visible handle. Short Home lists initially use only the space they need; manually selected Home and conversation heights are saved separately for each placement. To view content in a folded dock, drag it open.

<p align="center">
  <a href="assets/readme/guides/dock-compact-en.webp"><img src="assets/readme/guides/dock-compact-en.webp" alt="Header-only dock and minimized icon on the left or right of the RP input" width="390" /></a>
</p>

Minimizing is separate from folding: it returns the entire dock space to RP and leaves a small theme icon. Choose **Docked mode (icon left)** or **Docked mode (icon right)** under **Mode selection** in extension settings. Click the icon to restore the panel; closing removes it.

<p align="center">
  <a href="assets/readme/guides/dock-settings-en.webp"><img src="assets/readme/guides/dock-settings-en.webp" alt="Extension settings: mode selection and dock position" width="390" /></a>
</p>

*Dock examples: rendered in a browser test environment with sample data and iRiver host styling. The host theme and device emoji appearance may differ.*

**Panel header**

| Control | Action |
|---|---|
| Panel header | Drag to move the floating panel. |
| `−` | Minimizes the panel. Docking leaves only the small theme icon beside the RP input. |
| `⚙` | Opens the panel settings. |
| `×` | Closes the panel and removes the minimized icon. Reopen from the Extensions menu. |
| Collapsed theme icon | Restores the panel. In floating mode, the icon can also be dragged. |
| Resize grip | Floating: drag the bottom-right corner. Docked: drag the header outside its buttons. |

**Room management**

| Control | Action |
|---|---|
| **Current room title** | Opens the current character's rooms and shared Guest/Group Talk rooms. In docked mode, the menu reuses the Home list with inline search. Right-click or long-press a room for management. Use + in the header to create a room. |
| `⋯` | Shows or hides room actions in the floating panel. |
| `＋` | Selects a mode and creates a new room. |
| `📌` | Pins or unpins the current room at the top of the list. |
| `🗑️` | Deletes the current room. |

Existing rooms remain stored separately for each main RP character. Guest Talk rooms are stored globally, so they can be reopened while any RP character is selected. Butler, Pet, and Coworker modes are retired; their existing rooms now behave as regular Kongtalk rooms while preserving messages and original stored mode identifiers for rollback.

- Select any previous room from the room list. Pinned rooms stay at the top, while unpinned rooms are ordered by most recent conversation activity.
- Right-click or long-press a room title to rename, change its mode, or delete it. Guest Talk rooms retain their chosen guest and cannot change modes.
- Changing an existing room's mode keeps its messages and does not generate a new opening message.
- Each room keeps its mode, messages, answer variants, and pinned state.
- If every normal room is deleted, one default Kongtalk room is created again. Deleting the last Guest Talk room returns you to normal rooms.
- Guest Talk remembers which RP persona and main RP character were last used. If the persona changes, it asks whether to **create a fresh Guest Talk room** or **continue the existing conversation**, preserving all past messages. Changing only the RP with the same persona does not trigger this choice.

## 🗂️ Conversation Modes

<p align="center">
  <a href="assets/readme/guides/modes.webp"><img src="assets/readme/guides/modes.webp" alt="대화 모드 / Conversation modes" width="640" /></a>
  <br /><sub>Floating UI · sample data in a test environment</sub>
</p>

**Which mode should I choose?**

| Mode | Use it when… |
|---|---|
| **Kongtalk** | You want to chat casually with the current character outside the RP. |
| **RP Assistant** | You want to discuss the active scene or possible story directions. |
| **Guest Talk** | You want a private conversation with another installed character. |
| **Parallel Universe AU** | You want a separate modern AU with the original personality and voice. |
| **Opposite-personality AU** | You want a modern AU with a reversed personality and speaking style. |
| **Group Talk** | You want two or more selected characters to talk in one room. |

*See the Guest Talk and Group Talk guides below for how to invite characters, manage rooms, and choose RP references.*

<details>
<summary>Detailed mode descriptions and opening messages</summary>

| Mode | Description |
|---|---|
| **Kongtalk (콩톡)** | The default mode for freely chatting with the current character outside the RP. |
| **RP Assistant Mode (RP 어시 모드)** | Discusses the current RP from outside the scene: situation and emotional-flow reading, scene direction, possible actions, and sample lines. It writes OOC only when the user explicitly asks for OOC. |
| **Guest Talk (게스트톡)** | Invites any installed character—even from a different story—to talk privately with the **current RP persona** (the same person playing in the active RP). The guest card determines the speaker; the current RP character card, active lorebook, accessible memories, and recent RP messages provide context. Established guest relationships and first-hand RP events are respected; a guest does not treat another character's account as their own experience or invent a prior relationship. The latest Guest Talk question also participates in dynamic lorebook keyword scanning. |
| **Parallel Universe AU (Watching RP)** | Creates a separate modern AU person with the original character's name, face, age, core personality, and way of speaking, but a different modern job and a newly generated relationship with the current user. They watch the main RP together as a show. |
| **Parallel Universe AU (Watching RP) 🙃** | Creates a separate modern AU person with the original character's name, face, and age, but an opposite core personality and way of speaking, a different life and job, and a newly generated relationship with the current user. They watch the main RP together as a show. |

When a new room is created, its opening is prepared for the selected mode.

- **Kongtalk and Guest Talk** open with the current theme's starting icon. Guest Talk first asks you to choose a character: the five most recently selected guests are shown first, with search and a scrollable full character list.
- **RP Assistant mode** begins with the character reading the assigned role declaration and reacting in their own way.
- **Parallel Universe AU modes** begin with a newly generated AU profile and a reaction to the current RP scene as a show.

</details>

## ✉️ Chatting

| Action | Result |
|---|---|
| **Enter a message and press Send** | Generates the character's reply in the current room. |
| **Press Enter** | Sends when **Send with Enter** is enabled (default); otherwise inserts a new line. Shift+Enter always inserts a new line. |
| **Press Send with an empty input** | Continues naturally from the latest conversation. |
| **Press Send while an AI reply is being generated** | Stops the current generation. |

**Message menu**

Right-click or long-press a message to open its menu.

<p align="center">
  <a href="assets/readme/guides/message.webp"><img src="assets/readme/guides/message.webp" alt="메시지 메뉴 / Message actions" width="640" /></a>
  <br /><sub>Floating UI · sample data in a test environment</sub>
</p>

| Menu item | Action |
|---|---|
| **Copy** | Copies the message text. |
| **Edit message** | Edits an eligible user message or AI reply without an AI request. In personal modes, editing an AI reply adds a new answer variant and preserves the original; in Group Talk it edits that turn without changing its speaker. Intro/error messages and messages during generation cannot be edited. |
| **Regenerate (다시 생성)** | Regenerates the latest eligible AI response. The new response is saved as another answer variant instead of replacing the previous one. |
| **Delete** | Deletes the selected message. |
| **Reply** | Quotes a chosen message above the composer. Send a normal reply and both the quote and message are saved; the model receives the quoted text as part of the conversation. |

In ordinary Kongtalk, begin a message with `OOC:` followed by your question to explicitly request out-of-character commentary instead of a character reply.

After a response has multiple variants, use the `‹` and `›` arrows beneath it to switch between them. The selected variant remains active and is used as conversation history for later replies.



## 🛎️ Guest Talk — invite another character

Want to ask someone else about your current RP, or just have a private chat with a favorite character? Guest Talk invites another installed character into a separate one-on-one room, without adding messages to the main RP.

<p align="center">
  <a href="assets/readme/guides/guest.webp"><img src="assets/readme/guides/guest.webp" alt="게스트톡 / Guest Talk" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

**How to start**

1. Open **Home → New conversation → Guest Talk**.
2. Choose an installed character. Up to five recently selected guests appear first; search by name or choose **Show all characters** to browse the full list.
3. Send a message in the new room. The invited character speaks as themselves; the current RP character is not the speaker.

**What makes Guest Talk different?**

- The current RP persona, selected recent RP, active lorebook and accessible extension memory can help the guest understand the situation. The guest respects established relationships and first-hand experiences rather than inventing a shared past or claiming someone else's experiences.
- Guest rooms are stored separately and remain available after switching the main RP. Voice notes belong to the invited character, not the main RP character.
- Changing the active RP with the same persona does not prompt a persona choice. If the persona changes, choose **New room** or **Continue existing room**; previous messages are preserved.
- The chosen guest and mode are fixed for that room. To invite someone else, create a new Guest Talk room.

## 👥 Group Talk — bring your characters together

Gather two or more installed characters in one room, whether it is a friend group, a team, or a wonderfully chaotic cast chat. Characters can react to you and each other in their own voices. The main RP stays separate.

<p align="center">
  <a href="assets/readme/guides/group.webp"><img src="assets/readme/guides/group.webp" alt="그룹톡 / Group Talk" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

**How to start**

1. Open **Home → New conversation → Group Talk**.
2. Enter a room name, search the installed character cards, and select at least two participants. The current RP character is optional.
3. Select **Create Group Talk**, then send a message or use an empty send to start the exchange.

**How Group Talk replies work**

- One request generates a shared response for the room, not one request per character.
- The default total target is **1,000 tokens for all speakers combined** (adjustable in Group Talk Advanced settings).
- Characters speak when relevant; equal turns or a response from everyone are not required. Each complete speaking turn appears in its own bubble with the character's name and avatar.
- Characters' replies appear one at a time. To see all remaining replies immediately, click **Show all** next to the message input while replies are appearing. An empty send during delivery stops it; a new message interrupts the undisplayed turns and starts a new request. Individual turns can be edited, but Group Talk does not offer response regeneration.



**Manage participants and RP references**

- Open the group room, then **⚙ → Manage this Group Talk room → Add/remove participants** to change the cast; save at least two participants.
- In **Group Talk Advanced Settings**, adjust total target tokens (100–8,000), memory messages (20–320; default 80), preset inclusion (off by default), recent RP, lorebook and extension memory references. These choices are shared across group rooms, not separate settings per character.
- Each room retains its own participants, conversation history and linked RP/reference snapshot. Use the current RP or disconnect RP references in room management. When the RP or persona changes, choose whether to keep the previous saved context, use the current context, or disconnect the RP.
- Group Talk has its own export/import/reset scope; its messages remain separate from Guest Talk, ordinary Kongtalk and the main RP.

<details>
<summary>Speaking turns, memory, room settings, references, and validation details</summary>

**One request, one shared answer length.** The default target is **1,000 tokens total**, shared naturally among the characters—not 1,000 tokens per character. Change it from 100 to 8,000 in Group Talk Advanced settings; the same value applies to all group rooms. Group Talk enforces a separate actual output cap (target plus a small JSON-formatting margin), including when using a dedicated connection profile. Ordinary Kongtalk and Guest Talk retain their previous request limits. Speakers join only when relevant; no roll call or equal airtime is required.

**One speaking turn, one bubble.** A character can develop a thought across sentences and paragraphs without being split at each sentence. Completed turns arrive sequentially. Speaker names in every Kongtalk mode include round character-card avatars, with one shared live-preview slider in Advanced settings (18–48 px, default 26). Reading position and existing text selection are preserved; when starting at the bottom, only the beginning of the first reply is revealed. Later arrivals never force the view downward. The “Show all” button next to the message input appears during delivery and displays all remaining replies at once without another API request. A new user message during delivery cancels only the undisplayed turns and starts a new request.

**Room memory uses messages, not a new token budget.** All Group Talk rooms share one memory-length setting, **80 earlier messages** by default (20–320 adjustable). Each room still reads only its own conversation. The latest user message is added once, separately. There is no Group Talk preflight gate based on the main RP context setting, no per-character API request, and no automatic summarization request.

Settings are now divided into common, Personal Talk advanced, and Group Talk advanced sections, accessible from any room. Group Talk has one global setting shared by all group rooms (including preset inclusion, off by default); each group retains its own members, linked RP, reference snapshot, and history. Existing group settings are migrated from the last selected or most recent group without deleting legacy room data. Speaker avatars now appear in all Kongtalk modes, using the shared size slider.

Group records, settings and participant identities are separate from regular Kongtalk and Guest Talk. Export/import/reset has its own “All Group Talk” scope. Empty send starts or continues the exchange; response regeneration is not offered. If the RP or persona changes, choose whether to retain the saved reference context, use the current RP/persona, or disconnect RP references. Keeping an inactive RP uses its last saved reference snapshot, not a live reread of that chat.

The parser accepts only selected numbered speakers. USER is never a generated speaker. Character cards remain intact; initial card greetings are not replayed as group history. The old short-bubble and token-memory preview settings are replaced by shared Group Talk defaults without deleting saved conversations.

Validation covered parser/history/request tests and Chromium desktop/mobile-width UI tests with simulated API responses, including scroll stability, interruption, reload, independent settings and a Guest Talk regression check. Live model behavior and the user's installed SillyTavern/iPhone environment still require validation.

</details>

## 🎛️ Panel Settings

Use `⚙` in the panel header to adjust the current character and Konggomul Talk display settings.



**Display and reply settings**

| Setting | Description |
|---|---|
| **Theme** | Selects Konggomul, Choco Strawberry, Melon Soda, Simple MacBook, or Custom. |
| **Response sentence count** | Uses automatic length or targets 1–3, 2–5, 6–10, or 11–18 sentences for normal replies. |
| **Output language** | Selects Korean, English, English/Korean bilingual, or optional **Auto** (the current SillyTavern interface language). Existing preferences are not changed. In bilingual mode, every English sentence is followed on the next line by its Korean translation in brackets. |
| **Style scrollbar (PC)** | Switches between the themed scrollbar and the browser's default scrollbar on desktop. |
| **Send with Enter** | On by default in all talk modes. Enter sends and Shift+Enter inserts a new line. When off, Enter inserts a new line and only the Send button sends. |
| **User Kongtalk nickname** | Sets the name or emoji shown beside user messages. Up to four characters are displayed; leave it blank to hide the label. |
| **Chat font size** | Adjusts the font size of Konggomul Talk messages. |

**Character and work settings**

| Setting | Description |
|---|---|
| **Character voice note** | Records speech style and answer preferences for the current speaker. Guest Talk keeps these notes per invited guest without modifying the main RP character's note. |

**Context and memory controls**

<details>
<summary>See preset, lorebook, memory, RP reference, and request-debug settings</summary>

**Context settings**

The character card, user/persona information, the current room's previous conversation, and the character voice note are included as core context. The following options can be adjusted as needed; their default values are enabled.

| Setting | Controls |
|---|---|
| **Include preset** | When a dedicated connection profile is used, determines whether the request includes that profile's preset. Turning it off can reduce token usage and the influence of RP preset style or rules. |
| **Include lorebook** | Determines whether dynamically activated lorebooks and World Info are included. |
| **Include extension memory** | Determines whether accessible memory and summary text exposed by SillyTavern or other extensions is included. If none is exposed in the current environment, this context remains empty. |
| **Recent RP messages to read** | Sets how many recent main RP messages are used as reference for the character's voice, relationship, and current situation. |
| **Kongtalk memory range** | Sets how many previous messages from the current room are used when generating a reply. |
| **View last AI request context** | In Advanced settings, shows the exact prompt parts Konggomul Talk sent on the last request for this room, without another AI call. It is kept only in memory, not chat data; a connection profile/provider may add preset material later. |
| **Target response tokens** | Sets the target capacity for Konggomul Talk responses. The selected sentence count and the current request still determine the actual length. |

</details>

## 🎨 Themes

<p align="center">
  <a href="assets/readme/guides/themes.webp"><img src="assets/readme/guides/themes.webp" alt="테마 / Themes" width="640" /></a>
</p>

| Theme | Style |
|---|---|
| **🐕 Konggomul** | A warm default messenger theme inspired by injeolmi, soybean powder, and milk tea. |
| **🍓 Choco Strawberry** | A sweet, bouncy theme inspired by strawberry chocolate. |
| **🥤 Melon Soda** | A fresh and playful theme inspired by melon soda. |
| **⌘ Simple MacBook** | A clean black-and-white, symbol-focused theme with a MacBook-like feel. |
| **🧸 Custom** | Follows the current SillyTavern theme colors, including the fixed scrollbar arrow color. Its displayed name, main icon, and send icon can also be overridden through SillyTavern custom CSS. |

Changing the theme updates the panel, send button, collapsed button, and starting icon together.

## 💾 Backup and Storage

| Feature | Description |
|---|---|
| **Conversation data management** | In Advanced settings, use a **dropdown** to choose **Current RP character**, **All Guest Talk**, or **All Group Talk**, then use the shared **Export / Import / Reset** buttons in one row. The selected scope determines which data is affected. |
| **Current RP character** | Export saves the current character's rooms, messages, modes, answer variants, pinned states and voice note. Import replaces this character's saved conversation data. Reset removes this character's rooms and messages, recreating a default room while preserving the voice note and extension settings. |
| **All Guest Talk** | Export, import and reset work on the global Guest Talk conversation store only. Backups preserve guest character identifiers, messages, answer variants, voice notes and recent guest choices. |
| **All Group Talk** | Export, import or reset the shared Group Talk store, including saved rooms, participants and conversation history. |

### Conversation files and recovery (5.5.5)

Normal rooms are stored per character in server-side JSON files; Guest Talk and Group Talk use separate shared stores. Original migration backups are retained for recovery.

<p align="center">
  <a href="assets/readme/guides/cleanup.webp"><img src="assets/readme/guides/cleanup.webp" alt="대화 데이터 정리 / Conversation data cleanup" width="640" /></a>
  <br /><sub>Floating UI · sample data in a test environment</sub>
</p>

<details>
<summary>File paths, verified migration, data cleanup, rollback, and error-handling details</summary>

### Separate server-file conversation storage (5.5.5)

**5.5.11 safety changes:** Existing unambiguous legacy character keys are retained; new lossy avatar keys use the exact avatar identifier. Ambiguous old files are not deleted or merged. Export unmatched saved data via Conversation Data Cleanup → Reset by character → Export, then import into the intended character after checking ownership. Same-origin tabs use Web Locks where available and saves validate revision plus a unique write ID. The built-in file API does not support atomic cross-device compare-and-write: avoid concurrent edits or resets on different devices. Main API cancellation discards the local reply and blocks another Konggomul request until the original request settles; it does not stop the main RP. Voice note writes are coalesced and flushed on change, room switch and disable. A failed save remains in memory; on disable a verified recovery backup is attempted, but if the server is unavailable a full reload can still lose unsaved changes.

From 5.5.2, Konggomul Talk stores ordinary rooms in one server-side JSON file per character and saves Guest Talk and Group Talk in their own shared JSON files. Files are in `data/<user-handle>/user/files/konggomul-room-*.json`; new files use the stable ASCII portion of a character/avatar key, or `guest-talk`/`group-talk`, plus a stable identifier. SillyTavern's file API rejects Hangul filenames; each snapshot and the room index retain the exact display character name, and snapshots include their save time. Existing hash-only room filenames are left unchanged, readable via the legacy path. Original conversation copies in settings.json are automatically removed only after the new files, original migration backup, and settings save/read-back are verified. On failure, the old copies remain so the cleanup can safely retry. The same user on the same SillyTavern server can still see the same rooms across phone and desktop.

The first migration uploads and reads back a full legacy backup (`konggomul-legacy-*.json`), then verifies each room file. The original settings.json conversation records are cleaned up automatically after verified migration, while the recovery backup remains on the server. If any file is missing, corrupt, or conflicts with legacy data, migration stops rather than deleting or replacing conversations. On subsequent save errors, new conversation data is kept in the current tab's memory instead of being copied into settings.json. The user is warned to export necessary conversations before reloading.

Extension Settings → **Conversation data cleanup** offers two actions: **Reset all conversation data** (all ordinary Kongtalk, Guest Talk, and Group Talk conversations stored in new files) and **Reset by character** (one character's ordinary Kongtalk records). Each destructive action requires confirmation and deletes the selected conversation JSON files from the server, removing their index entries as well; a full reset also removes the index file. No reset backup is created. A blank default room is shown in the UI but is not written as an empty conversation file or saved beside a newly created room. Interrupted deletions are recorded in the index and retried at the next startup, with a clear completion or error notice. Voice notes are preserved in extension settings. Existing `konggomul-legacy-*.json` migration backups and old `konggomul-reset-*.json` files are not automatically removed; delete these manually if no longer needed. The obsolete pre-migration reset button has been removed; theme, profile, voice notes and main SillyTavern chats are unaffected.

To roll back to 5.5.1, restore the original settings backup as well: switching code alone cannot read newer file-backed conversations. Keep backups of both `settings.json` and `user/files`. Avoid simultaneously using an older Konggomul version on another device; if legacy data changes unexpectedly, migration stops to protect records. Guest Talk still references the currently open RP for context.

The panel position and size, theme, character voice note, coworker work note, reply settings, and context settings are also retained. Quoted-message references and Guest Talk persona history are included in room backups. No automatic retrieval of old RP messages or spontaneous first messages was added.

---

</details>

# 🐕 콩고물 톡

**콩고물 톡은 현재 캐릭터와 잡담하거나, 다른 캐릭터를 따로 초대하거나, 여러 캐릭터를 한 단톡방에 모아 RP 밖에서 대화할 수 있는 SillyTavern 어시스턴트 확장입니다.**

캐릭터 카드, 페르소나와 현재 RP 맥락을 참고해 대화하지만, 콩고물 톡 메시지는 메인 RP에 섞이지 않습니다. 기존 'RP 반영' 요약·주입 기능은 제거되었습니다.


## 📸 화면

<p align="center">
  <a href="assets/readme/guides/preview.webp"><img src="assets/readme/guides/preview.webp" alt="콩고물 톡 / Konggomul Talk" width="640" /></a>
</p>

## 📥 설치 및 처음 사용하기

**현재 버전: 5.6.12.** 기존 플로팅 창이 기본값이며, 확장 설정에서 RP 입력창 위나 아래에 콩고물 톡을 배치할 수 있습니다.

**5.5.11 안정성 안내:** 기존의 소유자가 명확한 저장 키는 유지하고, 새 캐릭터의 손실성 아바타 키는 원본 식별자로 분리합니다. 소유자가 불명확한 과거 파일은 합치거나 삭제하지 않습니다. 대화 데이터 정리 → 캐릭터별 초기화 → 내보내기에서 파일을 확인한 뒤 해당 캐릭터에 수동 복원하세요. 지원 브라우저의 동일 출처 탭은 Web Locks로 저장을 직렬화하고 revision과 고유 쓰기 ID를 함께 확인합니다. 서버 파일 API에 기기 간 원자적 조건부 쓰기가 없으므로 서로 다른 기기의 동시 편집·초기화는 피하세요. 메인 API 취소는 화면에서 응답을 폐기하고 기존 요청 종료까지 콩고물톡의 새 요청을 막으며 본채팅을 중단하지 않습니다. 말투 메모는 묶어서 저장하고 입력 종료·방 전환·비활성화 시 마지막 변경을 저장합니다. 저장 실패 시 메모리에 남기고 비활성화할 때 검증된 복구 백업을 시도하나, 서버가 불통이면 새로고침 시 미저장 데이터가 유실될 수 있습니다.

1. SillyTavern의 **확장 프로그램 → 확장 설치** 메뉴를 엽니다. 버전에 따라 확장 관리 메뉴 안에 있을 수 있습니다.
2. `https://github.com/AmbasaS2/konggomul-talk`을 붙여넣어 설치하고 새로고침합니다.
3. 캐릭터 채팅을 열고 메인 API가 연결되어 있는지 확인합니다. 콩톡만 다른 모델로 쓰려면 확장 관리 → 콩고물 톡에서 별도 연결 프로필을 선택합니다. 비워두면 메인 API를 사용합니다.
4. 확장 메뉴 → **콩고물 톡** → 홈 → 새로운 대화(또는 기존 방 선택).
5. 대화 모드를 정해 채팅합니다. 이 대화들은 메인 RP와 별도로 저장됩니다.

**처음에는:** 일반 콩톡을 선택하고 메시지를 보내 보세요. 게스트톡·그룹톡·RP 참고 범위·답변 언어는 필요할 때 설정해도 됩니다.


## ✨ 한눈에 보기

- **RP 밖에서 따로 대화:** 콩톡 메시지를 메인 RP에 자동으로 넣지 않고 캐릭터와 대화합니다.
- **방마다 다른 모드:** 콩톡·RP 어시·게스트톡·평행우주 AU·그룹톡을 선택합니다.
- **필요한 맥락만 참고:** 최근 RP, 로어북, 접근 가능한 확장 메모리의 반영 여부를 조절합니다.
- **테마와 기록 관리:** 답변·화면 설정을 조절하고 대화 기록은 별도로 관리합니다.

## 🏠 홈: 새로운 대화와 대화 목록

<p align="center">
  <a href="assets/readme/guides/home.webp"><img src="assets/readme/guides/home.webp" alt="홈과 대화 목록 / Home and saved rooms" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

새로고침하면 마지막 방을 자동으로 열지 않고 **콩고물 톡 홈**으로 이동합니다.

- **새로운 대화:** 모드를 선택해 새 대화방을 만듭니다.
- **대화 목록:** 고정한 방을 먼저 보여주고, 나머지는 실제 최근 메시지 순으로 정렬합니다.
- **검색:** 방 이름이나 참여 캐릭터 이름으로 찾습니다. 도킹에서는 방 메뉴를 눌러 검색창을 엽니다.
- **방 열기 / 홈으로 돌아가기:** 방을 누르면 해당 방의 저장 기록이 열립니다. 플로팅에서는 상단 집 모양 버튼, 도킹에서는 방 메뉴로 목록을 엽니다.
- **표시되는 방:** 일반 콩톡방은 현재 RP 캐릭터의 것만 표시하며, 저장된 게스트톡과 그룹톡은 RP가 바뀌어도 열 수 있습니다.

<details>
<summary>홈 화면 구성과 데이터 관련 설명</summary>

홈 화면은 새 대화방이나 별도의 기록을 만들지 않습니다. 홈과 채팅방의 상단바 높이는 테마별로 같고, 상단·대화방 관리용 기능 아이콘에는 Font Awesome을 사용합니다. 테마 대표 이모지와 전송 버튼 이모지는 그대로 유지합니다.

</details>

## 🌍 화면 언어

콩고물 톡은 **SillyTavern에서 선택한 UI 언어를 자동으로 따라갑니다.** 콩톡에 별도 언어 선택기는 없습니다.

- 화면 지원 언어: **영어·한국어·일본어·중국어 간체·중국어 번체·스페인어**. 그 외 SillyTavern 언어에서는 영어로 표시됩니다. 오류 안내도 화면 언어를 따르며, 원본 오류 정보는 브라우저 콘솔에서 확인할 수 있습니다.
- 확장 설정, 대화방·모드 관리, 게스트톡 캐릭터 선택, 버튼 설명, 확인·오류 창에 적용됩니다.
- **AI 답변 언어는 별개의 설정**입니다. 기존 한국어·영어·영한 병기 옵션은 그대로 유지되고, 원하는 사람만 **자동(실리태번 UI 언어)**을 선택할 수 있습니다. 또한 캐릭터 시트·역할 프롬프트·저장된 대화 내용은 번역하지 않습니다.
- 기존에 저장한 대화방 이름은 변경하지 않습니다.

## ⚙️ 확장 설정

**확장 설정 → 콩고물 톡**에서 모드 선택, 도킹 위치, 연결 API, 저장된 대화 데이터 정리와 디버그 로그를 관리합니다.

| 설정 | 설명 |
|---|---|
| **모드 선택** | **플로팅 모드**(기본값), **도킹 모드 (아이콘 왼쪽)** 또는 **도킹 모드 (아이콘 오른쪽)**. 아이콘은 각각 확장 메뉴 뒤 또는 전송 버튼 앞에 표시됩니다. |
| **도킹 위치** | 도킹 모드에서만 표시되며 **입력창 위**, **입력창 아래** 중 선택합니다. 플로팅으로 전환해도 마지막 도킹 위치를 기억합니다. 도킹 상태에서는 상단바의 빈 부분을 끌어 높이를 조절하고, 최소화하면 RP 입력창 옆에 작은 테마 아이콘이 남습니다. 아이콘을 누르면 복원되고 닫으면 아이콘도 사라집니다. 플로팅 위치·크기와 위·아래 도킹의 홈·대화방 높이는 각각 저장됩니다. |
| **연결 프로필** | Connection Manager에 저장된 연결 프로필을 선택합니다. 비워두면 현재 메인 API를 사용합니다. |
| **대화 데이터 정리** | **전체 데이터 초기화**(일반 콩톡·게스트톡·그룹톡) 또는 **캐릭터별 대화 초기화**(선택한 캐릭터의 일반 콩톡방)를 선택합니다. 설치된 캐릭터와 매칭되지 않는 저장 데이터도 선택할 수 있습니다. 빈 기본 방은 화면에만 만들며 빈 파일을 저장하지 않습니다. 말투 메모·메인 RP·테마·연결 설정은 유지됩니다. |
| **🐞 디버그 로그** | 최근 요청과 오류 정보를 확인하고, 로그를 복사하거나 비웁니다. |

선택한 전용 API 프로필을 찾을 수 없으면 메인 API로 자동 변경하지 않고 오류를 표시합니다.

저장된 대화 데이터를 초기화하기 전에, 같은 사용자로 접속한 다른 기기의 SillyTavern을 닫거나 새로고침해 주세요.

## 💬 콩고물 톡 패널



확장 메뉴의 **콩고물 톡**을 누르면 패널이 열립니다.

### 플로팅과 도킹

확장 설정의 **모드 선택**과 도킹 모드에서 표시되는 **도킹 위치**로 새로고침 없이 배치를 변경할 수 있습니다. 같은 콩고물 톡 패널을 사용하므로 현재 방, 작성 중인 메시지와 읽던 위치가 유지됩니다.

| 표시 위치 | 화면 구성 |
|---|---|
| 플로팅 (기본값) | 독립된 이동식 창 |
| 입력창 위 | RP 본문 → 콩고물 톡 → RP 입력창 |
| 입력창 아래 | RP 본문 → RP 입력창 → 콩고물 톡 |

도킹 상태에서는 RP 화면의 일부 공간을 사용하며 콩톡 대화와 입력창은 독립적으로 유지됩니다. 상단바에 테마 이모지·방 메뉴(☰)·새 대화(＋)·설정·최소화·닫기를 한 줄로 표시합니다. 네 기능 버튼은 같은 아이콘 크기와 간격을 사용하며, 새 대화 버튼만 테마 배경과 얇은 테두리로 구분합니다. 대화방에서는 현재 방 이름을 표시합니다.

<p align="center">
  <a href="assets/readme/guides/dock-layout-ko.webp"><img src="assets/readme/guides/dock-layout-ko.webp" alt="입력창 위 도킹 홈과 입력창 아래 도킹 대화 예시" width="640" /></a>
</p>

채팅 중 ☰를 누르면 기존 홈 목록이 도킹 안에 표시됩니다. 홈에서는 같은 목록의 검색창만 열고 닫습니다. 방 관리는 우클릭 또는 길게 누르기로 이용합니다. 설정과 모드 선택도 도킹 안에서 스크롤되며 위로 팝업되지 않습니다.

별도의 손잡이 없이 상단바의 빈 부분을 위로 끌면 펼쳐지고 아래로 끝까지 끌면 상단바만 남습니다. 짧은 홈 목록은 처음에 필요한 높이만 사용하며 직접 조절한 홈·대화방 높이는 위·아래 배치별로 따로 저장합니다. 접힌 내용을 보려면 상단바를 끌어 펼칩니다.

<p align="center">
  <a href="assets/readme/guides/dock-compact-ko.webp"><img src="assets/readme/guides/dock-compact-ko.webp" alt="상단바만 남긴 도킹 및 왼쪽·오른쪽 최소화 이모지" width="390" /></a>
</p>

최소화는 높이 접기와 별개입니다. 도킹 공간을 RP에 돌려주고 작은 테마 이모지만 남깁니다. 확장 설정의 **모드 선택**에서 **도킹 모드 (아이콘 왼쪽)** 또는 **도킹 모드 (아이콘 오른쪽)**을 선택합니다. 이모지를 누르면 복원되고 닫으면 이모지도 사라집니다.

<p align="center">
  <a href="assets/readme/guides/dock-settings-ko.webp"><img src="assets/readme/guides/dock-settings-ko.webp" alt="확장 설정의 모드 선택과 도킹 위치" width="390" /></a>
</p>

*도킹 예시: 실제 코드와 스타일을 브라우저 테스트 환경에서 예시 데이터 및 아이리버 호스트 스타일로 렌더링했습니다. 기기별 이모지와 호스트 테마의 모양은 다를 수 있습니다.*

**패널 상단**

| 조작 | 기능 |
|---|---|
| 패널 상단 바 | 플로팅 창을 끌어서 옮깁니다. |
| `−` | 최소화합니다. 도킹 상태에서는 RP 입력바 옆에 작은 테마 이모지만 남습니다. |
| `⚙` | 패널 설정을 엽니다. |
| `×` | 패널과 최소화 이모지를 닫습니다. 확장 메뉴에서 다시 엽니다. |
| 접힌 테마 아이콘 | 패널을 다시 펼칩니다. 플로팅 상태에서는 이모지를 끌어서 옮길 수도 있습니다. |
| 크기 조절 손잡이 | 플로팅은 오른쪽 아래 모서리, 도킹은 상단바의 빈 부분을 끌어 조절합니다. |

**대화방 관리**

| 조작 | 기능 |
|---|---|
| **현재 방 이름** | 현재 캐릭터의 방과 공용 게스트톡·그룹톡 목록을 엽니다. 도킹에서는 기존 홈 목록과 검색을 같은 영역에 표시합니다. 방 관리는 우클릭 또는 길게 누르기로 열고, 새 방은 상단바의 ＋로 만듭니다. |
| `⋯` | 플로팅에서 새 방·고정·삭제 버튼을 펼치거나 접습니다. |
| `＋` | 모드를 선택해 새 대화방을 만듭니다. |
| `📌` | 현재 방을 목록 상단에 고정하거나 해제합니다. |
| `🗑️` | 현재 방을 삭제합니다. |

기존 대화방은 현재 RP 캐릭터별로 따로 저장되고, 게스트톡 대화방은 어느 RP에서도 접근할 수 있도록 별도 공통 저장 영역에 보관됩니다. 집사·펫·직장 동료 모드는 제거했지만 예전 대화방과 메시지는 삭제하지 않습니다. 기존 방은 일반 콩톡으로 동작하며 되돌리기를 위해 기존 모드 식별자는 유지합니다.

- 방 목록에서 이전 대화방으로 이동할 수 있습니다. 고정한 방은 상단에 유지되고, 고정하지 않은 방은 최근 대화 순으로 정렬됩니다.
- 방 이름을 우클릭하거나 길게 누르면 이름을 바꾸고, 모드를 변경하거나, 방을 삭제할 수 있습니다. 게스트톡 방은 초대한 캐릭터와 모드를 유지하며 모드 변경은 지원하지 않습니다.
- 기존 방의 모드를 변경해도 메시지는 유지되며 새 시작 메시지는 생성되지 않습니다.
- 각 방의 모드, 메시지, 답변 버전과 고정 상태가 그대로 유지됩니다.
- 일반 대화방을 모두 삭제하면 기본 콩톡 방이 다시 만들어집니다. 게스트톡의 마지막 방을 삭제하면 일반 대화방 목록으로 돌아갑니다.
- 게스트톡은 마지막 페르소나와 RP 캐릭터를 기록합니다. 페르소나가 바뀌면 **새 게스트톡 방 만들기 / 기존 방 이어가기**를 선택할 수 있습니다. 이전 메시지는 삭제하지 않으며, 페르소나는 그대로이고 RP만 바뀌었다면 묻지 않습니다.

## 🗂️ 대화 모드

<p align="center">
  <a href="assets/readme/guides/modes.webp"><img src="assets/readme/guides/modes.webp" alt="대화 모드 / Conversation modes" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

**어떤 모드를 고르면 될까요?**

| 모드 | 이럴 때 사용합니다 |
|---|---|
| **콩톡** | 현재 캐릭터와 RP 밖에서 편하게 잡담할 때 |
| **RP 어시** | 현재 장면과 감정선, 다음 전개를 상의할 때 |
| **게스트톡** | 다른 캐릭터를 초대해 별도로 대화할 때 |
| **평행우주 AU** | 원래 성격과 말투를 유지한 현대 AU 인물과 대화할 때 |
| **반전 성격 AU** | 성격과 말투가 반대인 현대 AU 인물과 대화할 때 |
| **그룹톡** | 두 명 이상 캐릭터가 한 방에서 함께 대화하게 할 때 |

*그룹톡의 발언 처리와 기억 방식은 아래 그룹톡 항목에서 자세히 설명합니다.*

<details>
<summary>모드별 자세한 설명과 시작 메시지 확인</summary>

| 모드 | 설명 |
|---|---|
| **콩톡** | RP 밖에서 현재 캐릭터와 자유롭게 대화하는 기본 모드입니다. |
| **RP 어시 모드** | 현재 캐릭터와 RP 밖에서 장면 상황, 감정선, 다음 전개, 가능한 행동과 예시 대사를 상의합니다. OOC는 사용자가 명시적으로 요청했을 때만 작성합니다. |
| **게스트톡** | 설치된 다른 캐릭터를 초대해 **현재 RP의 페르소나 본인**과 별도로 대화합니다. 다른 세계관 캐릭터도 초대할 수 있습니다. 게스트 캐릭터 시트는 화자의 인격, 현재 RP 캐릭터 시트·로어북·접근 가능한 메모리·최근 대화는 상황과 관계를 이해하는 자료입니다. 게스트가 RP에서 실제로 겪은 사건과 기존 관계는 유지하되, 다른 캐릭터에게 전해 들은 일을 자신의 경험처럼 말하거나 없는 친분을 만들어 내지 않도록 합니다. 방금 보낸 콩톡 질문도 로어북 키워드 검사에 포함됩니다. |
| **평행우주AU(Watching RP)** | 원래 캐릭터와 같은 이름, 얼굴, 나이, 핵심 성격과 말투를 가지지만, 다른 현대 직업과 새로 정해진 현재 사용자와의 관계를 가진 별개의 현대 AU 인물과 메인 RP를 작품처럼 함께 보며 대화합니다. |
| **평행우주AU(Watching RP)🙃** | 원래 캐릭터와 같은 이름, 얼굴과 나이를 가지지만, 핵심 성격과 말투는 반대이고 삶·직업·현재 사용자와의 관계는 새로 정해진 별개의 현대 AU 인물과 메인 RP를 작품처럼 함께 보며 대화합니다. |

새 대화방을 만들면 선택한 모드에 맞는 시작 메시지가 자동으로 준비됩니다.

- **콩톡과 게스트톡**는 현재 테마의 시작 아이콘으로 열립니다. 게스트톡는 처음에 캐릭터를 선택하며, 최근 게스트 5명·이름 검색·스크롤되는 전체 목록을 제공합니다.
- **RP 어시 모드**는 캐릭터가 부여된 역할 선언문을 읽고 자기 방식대로 반응하며 시작합니다.
- **평행우주AU**는 새로 생성된 AU 프로필과 현재 RP 장면을 작품으로 본 반응으로 시작합니다.

</details>

## ✉️ 대화하기

| 조작 | 기능 |
|---|---|
| **메시지 입력 + 전송 버튼 클릭** | 현재 방에서 캐릭터의 답변을 생성합니다. |
| **Enter 키** | **Enter 키로 전송**을 체크하면 전송하고(기본값), 해제하면 줄을 바꿉니다. Shift+Enter는 항상 줄을 바꿉니다. |
| **빈 입력창 + 전송 버튼 클릭** | 직전 대화를 자연스럽게 이어서 답변을 생성합니다. |
| **AI 답변 생성 중 전송 버튼 클릭** | 생성 중인 답변을 중지합니다. |

**메시지 메뉴**

메시지를 우클릭하거나 길게 누르면 메뉴가 열립니다.

<p align="center">
  <a href="assets/readme/guides/message.webp"><img src="assets/readme/guides/message.webp" alt="메시지 메뉴 / Message actions" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

| 메뉴 | 기능 |
|---|---|
| **복사** | 메시지 내용을 복사합니다. |
| **메시지 수정** | 수정 가능한 유저 메시지나 AI 답변을 별도 AI 호출 없이 편집합니다. 개인톡 AI 답변은 원본을 보존한 새 스와이프 버전으로 저장하고, 그룹톡은 기존 화자를 유지한 채 해당 발언을 수정합니다. 시작·오류 메시지나 생성 중인 메시지는 수정할 수 없습니다. |
| **다시 생성** | 다시 생성할 수 있는 가장 최근 AI 답변을 새로 생성합니다. 새 답변은 기존 답변을 덮어쓰지 않고 다른 답변 버전으로 저장됩니다. |
| **삭제** | 선택한 메시지를 삭제합니다. |
| **답장** | 기존 메시지를 골라 인용한 뒤 답장합니다. 인용 내용은 대화 기록과 AI 요청에도 함께 포함됩니다. |

일반 콩톡에서는 메시지 앞에 `OOC:`를 붙이고 질문하면 캐릭터의 대사 대신 장면 밖 설명을 명시적으로 요청할 수 있습니다.

하나의 답변에 여러 버전이 생기면 아래의 `‹`와 `›` 화살표로 전환합니다. 현재 선택한 버전이 그대로 유지되며 이후 답변의 대화 기록에 사용됩니다.



## 🛎️ 게스트톡 — 다른 캐릭터를 따로 초대하기

지금 RP에서 벌어진 일을 다른 캐릭터에게 상담하거나, 좋아하는 캐릭터를 따로 불러 잡담하고 싶을 때 사용해 보세요. 설치된 다른 캐릭터와 메인 RP에 섞이지 않는 1:1 대화를 할 수 있습니다.

<p align="center">
  <a href="assets/readme/guides/guest.webp"><img src="assets/readme/guides/guest.webp" alt="게스트톡 / Guest Talk" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

**어떻게 시작하나요?**

1. **홈 → 새로운 대화 → 게스트톡**을 선택합니다.
2. 초대할 캐릭터를 고릅니다. 최근에 선택한 게스트 최대 5명이 먼저 표시되며, 이름으로 검색하거나 **모든 캐릭터 보기**에서 전체 목록을 확인할 수 있습니다.
3. 새로 열린 방에서 메시지를 보냅니다. 현재 RP 캐릭터가 아니라 초대한 게스트가 자신의 성격과 말투로 답합니다.

**게스트톡의 특징**

- 현재 RP 페르소나, 선택한 최근 RP, 활성 로어북, 접근 가능한 확장 메모리 등을 참고할 수 있습니다. 기존 관계와 직접 겪은 사건을 존중하며, 전해 들은 일을 자기 경험처럼 말하거나 없는 인연을 지어내지 않도록 구성했습니다.
- 게스트톡 방은 별도로 저장되어 메인 RP 캐릭터가 바뀌어도 다시 열 수 있습니다. 말투 고정 메모도 초대한 캐릭터별로 따로 유지합니다.
- 같은 페르소나로 RP만 바꾸면 페르소나 변경 확인 창이 뜨지 않습니다. 페르소나가 달라지면 **새 방 만들기 / 기존 방 계속** 중 선택하며 이전 대화 기록은 보존합니다.
- 만든 방의 게스트와 모드는 유지됩니다. 다른 캐릭터를 초대하려면 새 게스트톡 방을 만드세요.

## 👥 그룹톡 — 여러 캐릭터를 한 단톡방에 모으기

좋아하는 캐릭터들을 친구방, 팀방, 가족방처럼 한곳에 모아 보세요. 각자 성격과 말투를 유지하며 사용자뿐 아니라 다른 캐릭터의 발언에도 자연스럽게 반응할 수 있습니다. 메인 RP와는 별개의 대화입니다.

<p align="center">
  <a href="assets/readme/guides/group.webp"><img src="assets/readme/guides/group.webp" alt="그룹톡 / Group Talk" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

**어떻게 시작하나요?**

1. **홈 → 새로운 대화 → 그룹톡**을 선택합니다.
2. 방 이름을 정하고 설치된 캐시트를 검색해 **2명 이상**을 선택합니다. 현재 RP 캐릭터를 꼭 포함할 필요는 없습니다.
3. **그룹톡 만들기**를 누른 뒤 메시지를 보내거나 빈 입력창으로 전송해 대화를 시작합니다.

**그룹톡 답변 방식**

- 캐릭터마다 API를 따로 호출하지 않고, 한 번의 요청으로 그룹 전체 답변을 생성합니다.
- 기본 목표는 **모든 화자가 함께 쓰는 총 1,000토큰**이며, 그룹톡 고급 설정에서 조절할 수 있습니다.
- 모든 캐릭터가 반드시 발언하거나 발언량을 똑같이 나눌 필요는 없습니다. 각 화자의 이름과 프로필 이미지가 표시되며 한 차례 발언은 하나의 말풍선에 담깁니다.
- 캐릭터들의 발언은 차례대로 표시됩니다. 기다리지 않고 모든 답변을 한꺼번에 보고 싶다면, 답변 표시 중 입력창 옆에 나타나는 **모두 표시** 버튼을 누르세요. 도착 중 빈 전송은 중지, 새 메시지 전송은 아직 표시되지 않은 발언을 취소하고 새 요청을 시작합니다. 개별 발언 수정은 가능하지만 그룹톡은 답변 재생성을 제공하지 않습니다.



**참여자와 RP 참고 설정**

- 그룹톡방에서 **⚙ → 이 그룹톡방 관리 → 참여 캐릭터 추가·제외**를 눌러 참여자를 바꿀 수 있습니다. 2명 이상을 선택한 뒤 **참여자 저장**을 누릅니다.
- **그룹톡 고급 설정**에서는 전체 목표 토큰(100~8,000), 기억 범위(20~320개, 기본 80개), 프리셋 포함(기본 OFF), 최근 RP·로어북·확장 데이터 참고 여부를 조절합니다. 이 설정은 모든 그룹톡방에 공통 적용됩니다.
- 참여자·대화 기록·연결된 RP와 저장된 참고 맥락은 방마다 유지됩니다. 방 관리에서 현재 RP 연결 또는 RP 연결 해제를 할 수 있습니다. RP나 페르소나가 바뀌면 이전 참고 맥락 유지, 현재 맥락 사용, RP 참고 해제 중 선택합니다.
- 그룹톡 전용 내보내기·가져오기·초기화 범위가 있으며 일반 콩톡·게스트톡·메인 RP와 기록을 따로 관리합니다.

<details>
<summary>발언 처리·기억 범위·방 관리·참고 맥락·검증 내용 자세히 보기</summary>

**API 한 번, 전체 답변 분량 하나.** 기본 목표는 캐릭터들이 나눠 쓰는 **전체 1,000토큰**입니다. 캐릭터마다 1,000토큰을 할당하지 않습니다. 그룹톡 고급 설정에서 100~8,000토큰으로 바꾸면 모든 그룹톡방에 똑같이 적용됩니다. 그룹톡은 전용 연결 프로필에서도 목표 분량에 JSON 형식용 여유만 더한 실제 출력 상한을 적용합니다. 기존 콩톡·게스트톡의 호출 방식은 유지하며, 말풍선 개수·균등한 발언량·전원 참여를 강제하지 않습니다.

**한 차례 발언을 한 말풍선에 담습니다.** 여러 문장이나 문단을 말해도 문장별로 쪼개지 않습니다. 완성된 캐릭터 발언은 순서대로 도착하지만 읽던 위치와 선택한 텍스트는 유지됩니다. 일반 콩톡·게스트톡·평행우주AU·RP 어시·그룹톡 등 모든 모드에서 화자 이름 옆에 캐시트의 원형 프로필 이미지를 표시하며, 고급 설정의 슬라이더로 크기를 전체 공통으로 18~48px(기본 26px) 조절하며 값이 실시간 반영됩니다. 맨 아래에서 시작했을 때는 첫 답변의 시작만 보여주며, 이후 도착 때문에 아래로 끌려가지 않습니다. 답변 표시 중 입력창 옆에 나타나는 ‘모두 표시’ 버튼을 누르면 추가 API 호출 없이 남은 발언을 한꺼번에 표시합니다. 도착 중 새 메시지를 보내면 아직 보이지 않은 발언만 취소하고 새 요청을 시작합니다.

**기억은 새 토큰 계산기 대신 메시지 수를 씁니다.** 모든 그룹톡방에 **이전 메시지 기본 80개**의 동일한 기억 범위를 적용합니다(20~320개 조절 가능). 실제 대화 기억은 각 그룹톡방의 자기 기록만 사용합니다. 방금 입력한 메시지는 별도로 한 번만 포함됩니다. 일반 RP 컨텍스트 수치로 그룹톡 요청을 사전 차단하지 않으며, 캐릭터별 호출이나 자동 요약 호출도 하지 않습니다.

설정은 모든 방에서 열람할 수 있는 공통 설정·개인톡 고급 설정·그룹톡 고급 설정으로 나눕니다. 그룹톡의 토큰·기억·프리셋 포함(기본 OFF)·참고 자료 설정은 모든 그룹톡방에 공통으로 적용하고, 초대 인원·연결 RP·참고 맥락·대화 기록은 방별로 유지합니다. 기존 그룹톡 설정은 마지막 선택 방 또는 최근 그룹방에서 이관하되 이전 방별 기록은 삭제하지 않습니다. 프로필 이미지는 모든 개인톡 모드에도 표시합니다.

일반 콩톡·게스트톡과 별도 영역에 방·참여자·설정·기록을 저장합니다. ‘전체 그룹톡’ 대상으로 내보내기·가져오기·초기화가 가능합니다. 빈 전송으로 대화를 시작하거나 이어갈 수 있으며 재생성은 제공하지 않습니다. RP·페르소나가 달라지면 저장된 이전 맥락 유지, 현재 맥락 사용, RP 참고 해제 중 선택합니다. 열려 있지 않은 이전 RP는 마지막으로 저장된 참고 내용을 사용하며 실시간으로 다시 읽는 것은 아닙니다.

발언자는 선택한 캐릭터의 번호로만 구분하며 USER는 생성 화자로 사용하지 않습니다. 캐시트 원본은 수정하지 않고 첫 인사를 실제 그룹 대화처럼 반복 주입하지 않습니다. 이전 미리보기의 짧은 말풍선·토큰 기억 설정은 새 방 설정으로 대체하되 저장된 대화는 삭제하지 않습니다.

파싱·기억·요청 경로 테스트와 Chromium의 데스크톱·휴대폰 폭 UI 테스트에서 스크롤 유지, 끼어들기, 새로고침 복원, 방별 설정과 기존 게스트톡 회귀를 확인했습니다. 실제 모델의 대화 품질 및 사용 중인 실리태번·아이폰 실기 환경은 별도 검증이 필요합니다.

</details>

## 🎛️ 패널 설정

패널 상단의 `⚙`에서 현재 캐릭터와 콩고물 톡 화면에 적용할 설정을 조절합니다.



**화면과 답변 설정**

| 설정 | 설명 |
|---|---|
| **테마** | 콩고물, 초코딸기, 메론소다, 심플 맥북, 커스텀 중에서 선택합니다. |
| **답변 문장 수** | 자동 길이를 사용하거나 일반 답변을 1~3, 2~5, 6~10, 11~18문장 중 하나의 범위로 생성하도록 지정합니다. |
| **출력 언어** | 한국어·영어·영한 병기 또는 **자동(실리태번 UI 언어)** 중 선택합니다. 기존 사용자 설정은 변경하지 않습니다. 영한 병기는 영문 한 문장 다음 줄에 한국어 번역을 대괄호로 표시합니다. |
| **스크롤바 꾸미기(PC)** | PC에서 테마 스타일의 스크롤바와 브라우저 기본 스크롤바를 전환합니다. |
| **Enter 키로 전송** | 모든 대화 모드에 공통 적용됩니다(기본 ON). 체크하면 Enter로 전송하고 Shift+Enter로 줄을 바꿉니다. 해제하면 Enter로 줄을 바꾸고 전송 버튼으로만 전송합니다. |
| **유저 콩톡 닉네임** | 유저 메시지 옆에 표시할 이름이나 이모지를 정합니다. 화면에는 최대 4글자까지 표시되며, 비워두면 표시하지 않습니다. |
| **채팅창 폰트 크기** | 콩고물 톡 메시지의 글씨 크기를 조절합니다. |

**캐릭터와 업무 설정**

| 설정 | 설명 |
|---|---|
| **캐릭터 말투 고정 메모** | 현재 대화 상대의 말투와 답변 성향을 적습니다. 게스트톡에서는 초대한 캐릭터별로 따로 저장되어 메인 RP 캐릭터의 메모를 덮어쓰지 않습니다. |

**반영 범위·기억 설정**

<details>
<summary>프리셋·로어북·메모리·RP 참조·요청 맥락 설정 자세히 보기</summary>

**반영 범위 설정**

캐릭터 카드, 유저·페르소나 정보, 현재 콩고물 톡 방의 이전 대화와 캐릭터 말투 고정 메모는 기본 맥락으로 반영됩니다. 아래 항목도 기본값은 모두 반영하도록 설정되어 있으며, 필요에 따라 포함 여부와 범위를 조절할 수 있습니다.

| 설정 | 조절하는 내용 |
|---|---|
| **프리셋 포함** | 전용 연결 프로필을 사용할 때 그 요청에 선택한 프로필의 프리셋을 포함할지 정합니다. 끄면 토큰 사용량과 RP 프리셋의 문체·규칙 영향을 줄일 수 있습니다. |
| **로어북 포함** | 현재 맥락에서 동적으로 활성화된 로어북과 월드 인포를 반영할지 정합니다. |
| **확장 메모리 포함** | SillyTavern이나 다른 확장이 접근 가능하게 제공한 메모리·요약 정보를 반영할지 정합니다. 현재 환경에서 노출된 정보가 없으면 이 맥락은 빈 상태로 남습니다. |
| **최근 RP 읽을 메시지 수** | 캐릭터의 말투, 관계성과 현재 상황을 참고할 메인 RP 범위를 정합니다. |
| **콩톡 기억 범위** | 답변할 때 참고할 현재 대화방의 이전 메시지 수를 정합니다. |
| **마지막 AI 요청 맥락 확인** | 고급 설정에서 현재 방의 마지막 AI 요청에 콩톡이 보낸 프롬프트를 보여줍니다. AI를 추가 호출하지 않고, 내용은 채팅 데이터가 아닌 메모리에만 남습니다. 연결 프로필·제공자가 추가하는 프리셋은 별도로 적용될 수 있습니다. |
| **답변 목표 토큰 수** | 콩고물 톡 답변의 목표 용량을 조절합니다. 실제 길이는 선택한 문장 수와 현재 요청에 따라 달라집니다. |

</details>

## 🎨 테마

<p align="center">
  <a href="assets/readme/guides/themes.webp"><img src="assets/readme/guides/themes.webp" alt="테마 / Themes" width="640" /></a>
</p>

| 테마 | 특징 |
|---|---|
| **🐕 콩고물** | 인절미·콩고물·밀크티 색감을 담은 포근한 기본 메신저 테마입니다. |
| **🍓 초코딸기** | 딸기 초콜릿 색감을 담은 달콤하고 통통 튀는 테마입니다. |
| **🥤 메론소다** | 메론소다의 청량하고 귀여운 분위기를 담은 테마입니다. |
| **⌘ 심플 맥북** | 맥북 감성을 담은 기호 중심의 깔끔한 흑백 테마입니다. |
| **🧸 커스텀** | 현재 SillyTavern 테마 색상을 따르며 고정 스크롤바 화살표 색상에도 적용됩니다. SillyTavern 커스텀 CSS로 표시 이름, 메인 아이콘과 전송 아이콘도 덮어쓸 수 있습니다. |

테마를 바꾸면 패널과 전송 버튼, 접힌 버튼과 시작 아이콘도 함께 바뀝니다.

## 💾 백업과 저장

| 기능 | 설명 |
|---|---|
| **대화 데이터 관리** | 고급 설정의 **선택 박스**에서 **현재 RP 캐릭터 / 게스트톡 전체 / 그룹톡 전체** 중 대상을 고르고, 한 줄로 배치된 **내보내기·가져오기·초기화** 버튼을 사용합니다. 선택한 대상에만 적용됩니다. |
| **현재 RP 캐릭터** | 내보내기는 현재 캐릭터의 대화방, 메시지, 모드, 답변 버전, 고정 상태와 말투 메모를 저장합니다. 가져오기는 해당 캐릭터의 데이터를 백업 내용으로 교체하고, 초기화는 대화 기록을 지우고 기본 방을 다시 만들되 말투 메모와 확장 설정을 유지합니다. |
| **게스트톡 전체** | 게스트톡 공통 저장 영역만 별도로 내보내기·가져오기·초기화합니다. 백업에는 캐릭터 식별자, 대화 기록, 답변 버전, 말투 메모와 최근 선택 목록이 포함됩니다. |
| **그룹톡 전체** | 그룹톡 공통 저장 영역의 방·참여자·대화 기록을 별도로 내보내기·가져오기·초기화합니다. |

### 대화 기록 파일과 복구 (5.5.5)

일반 콩톡은 캐릭터별 JSON 파일에, 게스트톡·그룹톡은 각각 별도의 공통 파일에 대화가 저장됩니다. 기존 기록을 옮길 때 복구 백업을 보존합니다.

<p align="center">
  <a href="assets/readme/guides/cleanup.webp"><img src="assets/readme/guides/cleanup.webp" alt="대화 데이터 정리 / Conversation data cleanup" width="640" /></a>
  <br /><sub>플로팅 UI · 테스트 환경의 예시 데이터</sub>
</p>

<details>
<summary>저장 위치·안전한 이전·데이터 정리·구버전 복구 방법 자세히 보기</summary>

### 대화 기록 별도 파일 저장 (5.5.5)

5.5.2부터 일반 콩톡은 캐릭터별, 게스트톡과 그룹톡은 각 공통 저장 영역별로 대화 기록을 서버 JSON 파일에 저장합니다. 파일 위치는 `data/<사용자>/user/files/konggomul-room-*.json`이며, 새 파일명에는 캐릭터·아바타 식별자의 영문 부분 또는 게스트톡·그룹톡 구분과 고유 번호를 넣습니다. 실리태번 기본 파일 API가 한글 파일명을 허용하지 않으므로 실제 캐릭터 이름은 JSON 파일 안과 대화 파일 목록(index)에 그대로 기록하고, 마지막 저장 시간도 파일 안에 기록합니다. 기존 숫자·문자만 있는 파일명은 변경하거나 복사하지 않고 그대로 읽습니다. 기존 `settings.json`의 중복 대화 기록은 새 저장 파일·이전 백업·설정 저장 결과를 검증한 뒤 자동으로 정리됩니다. 검증에 실패하면 옛 데이터는 유지하며 다음 실행에서 다시 시도합니다. 같은 서버·계정으로 접속하는 PC와 휴대폰의 기록 공유는 유지하도록 설계했습니다.

첫 이전 시 기존 기록 전체를 `konggomul-legacy-*.json`으로 백업하고 새 파일을 다시 읽어 검증합니다. 기존 `settings.json`의 대화 내용은 새로운 파일과 원본 백업을 검증한 뒤 자동으로 정리합니다. 복구 백업은 삭제하지 않습니다. 누락·충돌·오류가 있으면 이전을 중단하고 기존 기록을 보존합니다. 이후 대화 파일 저장에 실패하면 새 기록을 settings.json에 복사하지 않고 현재 탭의 메모리에 유지합니다. 새로고침 전에 필요한 대화를 내보내도록 경고합니다.

확장 관리 → **대화 데이터 정리**에는 **전체 데이터 초기화**(새 파일에 저장된 일반 콩톡·게스트톡·그룹톡 전체 기록)와 **캐릭터별 대화 초기화**(선택한 메인 RP 캐릭터의 일반 콩톡 기록) 두 메뉴만 표시됩니다. 구 `settings.json` 중복 데이터는 안전성 검증 후 자동으로 정리하므로 ‘261115 이전 데이터 초기화’ 버튼을 제거했습니다. 대화 초기화는 확인 창을 거쳐 해당 대화 JSON 파일을 서버에서 실제 삭제하고 저장 목록도 갱신합니다. 전체 초기화는 목록 파일까지 삭제합니다. 새 기본 대화방은 화면에만 만들며, 새 방을 만들 때 임시 기본방이 함께 저장되지 않습니다. 삭제 중 오류가 나면 새로고침 후 남은 삭제를 이어가고 완료 또는 실패 상태를 안내합니다. 복구 백업은 새로 만들지 않으며, 캐릭터 말투 메모는 확장 설정으로 옮겨 유지합니다. 기존 `konggomul-legacy-*.json` 이전 백업과 과거 `konggomul-reset-*.json` 백업은 자동 삭제하지 않으므로 불필요하면 사용자가 직접 삭제할 수 있습니다. 테마·연결 설정과 실리태번 일반 채팅은 유지됩니다.

5.5.1로 되돌릴 때는 기존 설정 백업도 함께 복원해야 합니다. 구버전 코드는 새 대화 파일을 직접 읽을 수 없습니다. `settings.json`과 `user/files`의 백업을 유지해 주세요. 다른 기기에서 구버전 콩톡을 동시에 사용하지 않는 것이 안전하며, 이전 데이터가 달라지면 기록 보호를 위해 전환을 중단합니다. 게스트톡은 계속 현재 열려 있는 RP를 참고합니다.

패널 위치와 크기, 테마, 캐릭터 말투 메모, 답변 설정과 반영 범위 설정도 유지됩니다. 이전 직장 동료 업무 메모 데이터는 삭제하지 않습니다. 인용 답장 정보와 게스트톡 페르소나 전환 기록은 백업에 포함됩니다. 오래된 RP 자동 검색이나 캐릭터 자동 선톡 기능은 추가하지 않았습니다.

---

</details>

## Copyright & License

Copyright © 2026 AmbasaS2  
Licensed under the GNU Affero General Public License v3.0.  
https://github.com/AmbasaS2

The full license text is provided in the `LICENSE` file.
