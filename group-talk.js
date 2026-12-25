export const GROUP_MEMORY_DEFAULT = 80;
export const GROUP_OUTPUT_DEFAULT = 1000;

function boundedInteger(value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : fallback;
}

export function groupRoomFields(room, memoryDefault = GROUP_MEMORY_DEFAULT) {
  const keys = Array.isArray(room?.groupCharacterKeys) ? room.groupCharacterKeys : [];
  const snapshot = room?.groupSnapshot && typeof room.groupSnapshot === 'object' ? room.groupSnapshot : {};
  return {
    groupCharacterKeys: [...new Set(keys.filter(key => typeof key === 'string' && key.trim()))],
    groupOptions: {
      recentRp: room?.groupOptions?.recentRp === true,
      lorebook: room?.groupOptions?.lorebook === true,
      extensionMemory: room?.groupOptions?.extensionMemory === true,
    },
    groupMemoryMessages: boundedInteger(room?.groupMemoryMessages, 20, 320, boundedInteger(memoryDefault, 20, 320, GROUP_MEMORY_DEFAULT)),
    groupOutputTokens: boundedInteger(room?.groupOutputTokens, 100, 8000, GROUP_OUTPUT_DEFAULT),
    groupSeenContext: String(room?.groupSeenContext || ''),
    groupSnapshot: {
      persona: String(snapshot.persona || ''),
      recent: String(snapshot.recent || ''),
      lorebook: String(snapshot.lorebook || ''),
      extensionMemory: String(snapshot.extensionMemory || ''),
    },
  };
}

export function getGroupHistory(messages, requestedLimit, latestUserText = '') {
  const limit = boundedInteger(requestedLimit, 20, 320, GROUP_MEMORY_DEFAULT);
  const usable = message => {
    if (!message || message.loading || message.error || !String(message.content || '').trim()) return false;
    if (message.role === 'assistant' && !message.speakerKey) return false;
    // Preserve old preview data on disk but exclude accidentally stored transport JSON from prompts.
    if (message.role === 'assistant' && /^\s*\{\s*["'](?:messages|speaker)["']\s*:/u.test(String(message.content))) return false;
    return message.role === 'user' || message.role === 'assistant';
  };
  const valid = [];
  if (!Array.isArray(messages)) return valid;
  for (let i = messages.length - 1, first = true; i >= 0 && valid.length < limit; i--) {
    const message = messages[i];
    if (!usable(message)) continue;
    const latest = first;
    first = false;
    if (latest && latestUserText && message.role === 'user' && String(message.content).trim() === String(latestUserText).trim()) continue;
    valid.push(message);
  }
  return valid.reverse();
}

export function extractGroupResponse(value) {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  if (Array.isArray(value) && value.every(p => p && typeof p.type === 'string' && !Object.hasOwn(p,'speaker') && !Object.hasOwn(p,'id'))) {
    return value.filter(p => !p.thought && (p.type === 'text' || p.type === 'output_text') && typeof p.text === 'string').map(p => p.text).join('');
  }
  if (Array.isArray(value?.messages) || Array.isArray(value) || Object.hasOwn(value, 'speaker')) return JSON.stringify(value);
  const wrapped = value?.choices?.[0]?.message?.content ?? value?.choices?.[0]?.text
    ?? value?.message?.content ?? value?.data?.content ?? value?.data?.text
    ?? value?.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || '').join('')
    ?? value?.assistantText ?? value?.content ?? value?.text ?? value?.response ?? value?.output;
  return wrapped !== undefined && wrapped !== value ? extractGroupResponse(wrapped) : JSON.stringify(value);
}

export function parseGroupCompletion(raw, participants) {
  let source = extractGroupResponse(raw).trim();
  // Reasoning envelopes are outside dialogue. Preserve quoted tags and
  // don't salvage fabricated turns from an unfinished reasoning block.
  if (/<think\b/i.test(source)) {
    const tokens = /"(?:\\.|[^"\\])*"|<think\b[^>]*>|<\/think>/gi;
    let depth = 0, from = 0;
    const parts = [];
    for (const token of source.matchAll(tokens)) {
      if (token[0][0] === '"') continue;
      if (token[0][1] === '/') {
        if (depth && --depth === 0) from = token.index + token[0].length;
      } else if (!depth++) parts.push(source.slice(from, token.index));
    }
    if (!depth) parts.push(source.slice(from));
    source = parts.join('').trim();
  }
  const ids = new Map((participants || []).map((person, index) => [String(index + 1), person]));
  const result = [];
  const add = (id, content) => {
    if (typeof id !== 'string' && typeof id !== 'number') return;
    const key = String(id).trim().replace(/^0+(?=[1-9]\d*$)/u, '');
    if (!/^[1-9]\d*$/u.test(key)) return;
    const person = ids.get(key);
    const text = typeof content === 'string' ? content.trim() : '';
    if (!person || !text) return;
    const previous = result.at(-1);
    // Adjacent fragments by one speaker are still one complete speaking turn.
    if (previous?.speakerKey === person.key) previous.text += '\n\n' + text;
    else result.push({ speakerKey: person.key, speakerName: person.name, text });
  };
  const parse = text => {
    try {
      const value = JSON.parse(text);
      return Array.isArray(value) ? value : Array.isArray(value?.messages) ? value.messages : null;
    } catch { return null; }
  };
  const objectStart = source.indexOf('{'), objectEnd = source.lastIndexOf('}');
  const arrayStart = source.indexOf('['), arrayEnd = source.lastIndexOf(']');
  const items = parse(source)
    || (objectStart >= 0 && objectEnd > objectStart ? parse(source.slice(objectStart, objectEnd + 1)) : null)
    || (arrayStart >= 0 && arrayEnd > arrayStart ? parse(source.slice(arrayStart, arrayEnd + 1)) : null);
  if (items) {
    for (const item of items) if (item && typeof item === 'object') add(item.speaker ?? item.id, item.text ?? item.message ?? item.content);
    return result;
  }
  // Salvage complete turns from a truncated container. Braces inside dialogue
  // are characters, not JSON boundaries; preserve order and avoid duplicates.
  const recovered = new Map();
  const stack = [];
  let inString = false, escaped = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') stack.push(index);
    else if (character === '}' && stack.length) {
      const start = stack.pop();
      try {
        const item = JSON.parse(source.slice(start, index + 1));
        if (Object.hasOwn(item, 'speaker')) recovered.set(start, [item.speaker, item.text ?? item.message ?? item.content]);
      } catch { /* incomplete object */ }
    }
  }
  const completePair = /\{\s*"speaker"\s*:\s*("0*[1-9]\d*"|[1-9]\d*)\s*,\s*"(?:text|message|content)"\s*:\s*("(?:\\.|[^"\\])*")/gu;
  for (const match of source.matchAll(completePair)) {
    if (recovered.has(match.index)) continue;
    try { recovered.set(match.index, [JSON.parse(match[1]), JSON.parse(match[2])]); } catch { /* no complete string */ }
  }
  for (const [, [id, text]] of [...recovered].sort((a, b) => a[0] - b[0])) add(id, text);
  if (!result.length) {
    const numbered = /(?:^|\n)\s*\[(0*[1-9]\d*)\]\s*:\s*([\s\S]*?)(?=\n\s*\[0*[1-9]\d*\]\s*:|$)/gu;
    for (const match of source.matchAll(numbered)) add(match[1], match[2]);
  }
  return result;
}

// Only count against a limit belonging to the selected chat-completion route.
export function groupBudgetRoute(context, selected, includePreset, models = []) {
  const settings = context.chatCompletionSettings || {};
  const profile = selected && context.extensionSettings?.connectionManager?.profiles?.find(p => p.id === selected.id);
  const api = profile ? context.CONNECT_API_MAP?.[profile.api] : null;
  if (selected ? !profile || api?.selected !== 'openai' || profile.exclude?.includes('model') || profile['custom-connection']?.excluded
    : context.mainApi !== 'openai' || typeof context.generateRaw !== 'function') return {};
  const model = String(profile ? profile['custom-connection']?.settings?.custom_model || profile.model || ''
    : context.getChatCompletionModel?.() || '').trim();
  const source = profile ? api.source || profile.api : settings.chat_completion_source;
  const ownPreset = profile && includePreset && profile.preset
    ? context.getPresetManager?.('openai')?.getCompletionPresetByName?.(profile.preset) : null;
  const userLimit = profile ? ownPreset?.openai_max_context : settings.openai_max_context;
  const active = !profile || (source !== 'custom' && source === settings.chat_completion_source
    && model === context.getChatCompletionModel?.());
  const record = active && model && Array.isArray(models) ? models.find(item => item?.id === model) : null;
  const valid = n => Number.isSafeInteger(Number(n)) && Number(n) > 0;
  const limits = [userLimit, profile?.context_length, profile?.max_context_length, record?.context_length,
    record?.max_context_length, record?.max_model_len, record?.info?.contextLength].filter(valid).map(Number);
  const modelId = model.replace(/^openai\//i, '');
  // Unrecognized model names silently select a default tokenizer on some hosts.
  const tokenizer = /^(?:gpt-(?:3\.5-turbo|4(?:o|\.1|\.5)?|5)|o1(?:$|-(?:mini|preview))|o3|o4-mini)(?:[-.]|$)/i.test(modelId)
    && !/gpt-3\.5-turbo-0301/i.test(modelId) ? modelId.toLowerCase() : '';
  return { limit: limits.length ? Math.min(...limits) : 0, tokenizer };
}

export function isGroupContextError(error) {
  for (let e = error, depth = 0; e && depth < 5; e = e.cause, depth++) {
    if (e.name === 'AbortError') return false;
    const codes = [e.code, e.error?.code, e.response?.data?.error?.code];
    if (codes.some(code => code === 'context_length_exceeded' || code === 'context_window_exceeded')
      || /\bcontext_(?:length|window)_exceeded\b|maximum context length is \d+ tokens|exceeds? (?:the )?(?:model['’]s )?(?:maximum )?context (?:length|window)/i.test(String(e.message || '').slice(0, 1024))) return true;
  }
  return false;
}

// Rows are complete turns. Keep the newest turn and any directly quoted source
// in their original order, even if they occur on opposite sides of the cutoff.
export async function fitGroupHistory({ rows, quoteIndex, limit, output, makeMessages, count, manualLimit }) {
  const removable = [];
  for (let i = 0; i + 1 < rows.length; i++) if (i !== quoteIndex) removable.push(i);
  const keep = dropped => rows.filter((_, i) => i === quoteIndex || !dropped || i > removable[dropped - 1]);
  let dropped = manualLimit > 0 ? Math.min(removable.length, Math.max(0, rows.length - manualLimit)) : 0;
  const result = (tokens, blocked = false) => ({
    rows: dropped ? keep(dropped) : rows, dropped, tokens, blocked,
  });
  if (limit && limit <= output) return result(undefined, true);
  if (!limit || !count) return result();
  const messages = makeMessages(dropped ? keep(dropped) : rows);
  const budget = limit - output;
  // A UTF-16 code unit contributes at most three bytes to a byte-level encoding.
  const units = messages.reduce((n, m) => n + m.content.length + m.role.length, 0);
  if (3 * units + 4 * messages.length + 3 <= budget) return result();
  const original = await count(messages);
  if (!Number.isFinite(original) || original <= budget) return result(original);
  if (dropped === removable.length) return result(original, true);

  // Estimate only the next measurement point. A measured token count decides
  // which side to retain. Subsequent checks cover smaller spans of history.
  let low = dropped, high = removable.length + 1, needed = original - budget;
  let density = original / units;
  for (let step = 0; high - low > 1; step++) {
    let mid = low, length = 0;
    if (step < 3) {
      do { length += rows[removable[mid++]].length + 2; }
      while (mid < high - 1 && length * density < needed);
    } else mid = Math.floor((low + high) / 2);
    const block = removable.slice(low, mid).map(i => rows[i]).join('\n\n') + '\n\n';
    const cost = await count([{ content:block }]);
    if (!Number.isFinite(cost) || cost <= 6) return result(original, true);
    const removed = cost - 6; // one message envelope and reply priming, no role field
    density = removed / block.length;
    if (removed < needed) { low = mid; needed -= removed; }
    else {
      high = mid;
      if (removed === needed) break;
    }
  }
  dropped = Math.min(removable.length, high);
  // Verify the final join and all fixed prompt sections before generation.
  let tokens = await count(makeMessages(keep(dropped)));
  // A token can cross a join. Use complete prompts if the measured spans differ.
  if (tokens > budget && dropped < removable.length) {
    let left = dropped, right = removable.length + 1;
    while (right - left > 1) {
      const mid = Math.floor((left + right) / 2);
      const measured = await count(makeMessages(keep(mid)));
      if (!Number.isFinite(measured)) return result(undefined, true);
      if (measured > budget) left = mid;
      else { right = mid; tokens = measured; }
    }
    dropped = Math.min(right, removable.length);
  }
  return result(tokens, !Number.isFinite(tokens) || tokens > budget);
}
