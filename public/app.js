const $ = sel => document.querySelector(sel)

// Keep the original key for saved Arabic-script settings and translations.
function languageLabel(lang) {
  return lang === 'Moroccan Darija' ? 'Moroccan Darija (Arabic)' : lang
}

const LANGS = [
  'English', 'Italian', 'Spanish', 'French', 'German', 'Portuguese', 'Portuguese (Brazil)', 'Dutch', 'Russian',
  'Ukrainian', 'Polish', 'Romanian', 'Greek', 'Turkish', 'Arabic', 'Moroccan Darija', 'Moroccan Darija (Latin)', 'Hebrew', 'Persian', 'Hindi', 'Bengali', 'Urdu',
  'Chinese (Simplified)', 'Chinese (Traditional)', 'Japanese', 'Korean', 'Vietnamese', 'Thai', 'Indonesian', 'Malay',
  'Filipino', 'Swahili', 'Czech', 'Slovak', 'Hungarian', 'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Albanian',
  'Serbian', 'Croatian', 'Bulgarian', 'Catalan'
].sort().map(id => ({ id, name: languageLabel(id) }))
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

const S = {
  state: null,
  chats: [],
  listReady: false,
  chatVersion: 0,
  drafts: new Map(),
  models: [],
  defaultModel: null,
  currentId: null,
  settings: null,
  msgs: new Map(), // id -> message
  order: [], // ids, oldest first
  noMore: false,
  loadingOlder: false,
  trErrors: new Map(),
  transcribing: new Set(), // voice messages being written down
  reply: null,
  attach: null,
  busy: false
}

// ---------- utils ----------

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    signal: opts.method ? undefined : AbortSignal.timeout(25000),
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
}
const enc = encodeURIComponent

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
function linkify(s) {
  return esc(s).replace(/\bhttps?:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`)
}
function toast(msg) {
  const t = $('#toast')
  t.textContent = msg
  t.classList.remove('hidden')
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => t.classList.add('hidden'), 4000)
}
function hue(str) {
  let h = 0
  for (const c of str || '') h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h % 360
}
function avatar(el, name, id) {
  const clean = (name || '').replace(/[^\p{L}\p{N} ]/gu, '').trim()
  el.textContent = clean ? clean.split(/\s+/).slice(0, 2).map(w => w[0]).join('') : '#'
  el.style.background = `hsl(${hue(id)} 50% 88%)`
  el.style.color = `hsl(${hue(id)} 54% 26%)`
}
function fmtTime(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
function fmtListTime(ts) {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const now = new Date()
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000)
  if (days === 0) return fmtTime(ts)
  if (days === 1) return 'Yesterday'
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' })
  return d.toLocaleDateString()
}
function fmtDay(ts) {
  const d = new Date(ts * 1000)
  const days = Math.floor((new Date(new Date().toDateString()) - new Date(d.toDateString())) / 86400000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return d.toLocaleDateString([], { weekday: days < 7 ? 'long' : undefined, day: 'numeric', month: 'long', year: 'numeric' })
}
function chatName(c) {
  if (c.display_name) return c.display_name
  const [user, server] = (c.id || '').split('@')
  if (server === 's.whatsapp.net') return '+' + user
  if (server === 'lid') return 'Unknown contact'
  return user
}
function normalize(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
}
const TYPE_LABEL = {
  image: '📷 Photo', video: '🎥 Video', audio: '🎤 Audio', document: '📄 Document', sticker: '🏷️ Sticker',
  revoked: '🚫 This message was deleted'
}
function autoGrow(el) {
  el.style.height = 'auto'
  const h = el.scrollHeight + (el.offsetHeight - el.clientHeight) // include borders
  el.style.height = Math.min(h, 140) + 'px'
  el.style.overflowY = h > 140 ? 'auto' : 'hidden'
}

// ---------- connection state ----------

function status(el, message, retry) {
  el.classList.toggle('hidden', !message)
  el.replaceChildren()
  if (!message) return
  if (!retry) el.innerHTML = '<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>'
  el.append(message)
  if (retry) {
    const button = document.createElement('button')
    button.className = 'btn ghost'
    button.textContent = 'Try again'
    button.onclick = retry
    el.append(button)
  }
}

function applyState(state) {
  if (state.connection === 'qr' && S.state?.connection !== 'qr') {
    // Drop the previous account's draft and view before another phone can link.
    S.chatVersion++
    S.currentId = S.settings = null
    S.drafts.clear()
    S.msgs.clear()
    S.order = []
    S.chats = []
    $('#input').value = $('#search').value = ''
    $('#messages').replaceChildren()
    $('#app').classList.remove('in-chat')
    $('#chat').classList.add('hidden')
    $('#empty').classList.remove('hidden')
    closePreview()
    cancelAttach()
    cancelReply()
    renderChats()
  }
  S.state = state
  const showLogin = state.connection === 'qr' || (!state.me && S.listReady && !S.chats.length)
  if (!showLogin && !state.me && !S.listReady) return
  $('#startup').classList.add('hidden')
  $('#login').classList.toggle('hidden', !showLogin)
  $('#app').classList.toggle('hidden', showLogin)
  if (showLogin) {
    $('#qr').classList.toggle('hidden', !state.qr)
    $('#qr-wait').classList.toggle('hidden', !!state.qr)
    if (state.qr) $('#qr').src = state.qr
    $('#login-status').textContent = state.qr ? 'Waiting for scan… (the code refreshes automatically)' : 'Connecting to WhatsApp…'
  }
  if (state.me) {
    const name = state.me.name || state.me.id?.split(':')[0].split('@')[0]
    $('#me-name').textContent = name || 'Chats'
    avatar($('#me-avatar'), name, state.me.id)
  }
  if (!state.me) $('#me-name').textContent = 'Chats'
  renderSyncStatus()
  renderListStatus()
}

function renderSyncStatus(extra) {
  const st = S.state
  let text = ''
  if (!st) text = ''
  else if (st.connection === 'open') text = st.syncing ? `Syncing history…${extra ? ' ' + extra : ''}` : 'Connected'
  else if (st.connection === 'connecting') text = 'Reconnecting…'
  const empty = $('.empty-thread')
  if (empty) renderEmptyThread(empty)
  $('#sync-status').textContent = text
  $('#sync-status').classList.toggle('working', !!st && (st.syncing || st.connection === 'connecting'))
}

// ---------- chat list ----------

let listRequest = 0
async function loadChats() {
  const request = ++listRequest
  try {
    const chats = await api('/api/chats')
    if (request !== listRequest) return
    S.chats = chats
    S.listReady = true
    renderChats()
    if (S.state) applyState(S.state)
  } catch {
    if (request !== listRequest) return
    const target = $('#app').classList.contains('hidden') ? $('#startup') : $('#list-status')
    status(target, 'Couldn’t load chats.', () => {
      status(target, 'Loading chats…')
      loadChats()
    })
  }
}
let chatsTimer
function loadChatsSoon() {
  if (chatsTimer) return
  chatsTimer = setTimeout(() => { chatsTimer = null; loadChats() }, 200)
}

function renderListStatus() {
  const el = $('#list-status')
  if (!S.listReady || (!S.chats.length && (S.state?.syncing || S.state?.connection !== 'open'))) {
    return status(el, 'Loading chats…')
  }
  status(el, '')
  if (!filteredChats.length) {
    el.classList.remove('hidden')
    el.textContent = S.chats.length ? 'No matching chats' : 'No chats yet'
  }
}

let filteredChats = []
function renderChats() {
  const q = normalize($('#search').value)
  filteredChats = S.chats.filter(c => !q || normalize(chatName(c)).includes(q) || c.id.includes(q))
  const list = $('#chat-list')
  const count = Math.max(50, Math.ceil(list.scrollTop / 72) + 35)
  list.replaceChildren()
  appendChats(count)
  renderListStatus()
}

function appendChats(count) {
  const list = $('#chat-list')
  const frag = document.createDocumentFragment()
  const start = list.childElementCount
  for (const c of filteredChats.slice(start, start + count)) {
    const name = chatName(c)
    const li = document.createElement('li')
    li.className = 'chat-item' + (c.id === S.currentId ? ' active' : '')
    li.dataset.id = c.id
    li.tabIndex = 0
    li.setAttribute('role', 'button')
    li.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); li.click() }
    }
    const av = document.createElement('div')
    av.className = 'avatar'
    avatar(av, name, c.id)
    const last = c.last_type && c.last_type !== 'text' ? (TYPE_LABEL[c.last_type] || '') + (c.last_text ? ' ' + c.last_text : '') : (c.last_text || '')
    const unread = c.unread > 0 && c.id !== S.currentId
    li.innerHTML = `<div class="meta">
      <div class="row"><span class="name">${esc(name)}${c.tr_enabled ? '<span class="globe" title="Translation on">⇄</span>' : ''}</span>
        <span class="time ${unread ? 'unread' : ''}">${fmtListTime(c.last_ts)}</span></div>
      <div class="row"><span class="last" dir="auto">${c.last_from_me ? 'You: ' : ''}${esc(last)}</span>
        ${unread ? `<span class="badge">${c.unread}</span>` : ''}</div>
    </div>`
    li.prepend(av)
    li.onclick = () => openChat(c.id)
    frag.append(li)
  }
  list.append(frag)
}

$('#chat-list').onscroll = ({ target }) => {
  if (target.scrollHeight - target.scrollTop - target.clientHeight < 600) appendChats(50)
}

// ---------- open chat ----------

function showChatHeader(chat) {
  $('#chat-name').textContent = chatName(chat)
  $('#chat-sub').textContent = chat.is_group ? 'Group' :
    chat.id.endsWith('@s.whatsapp.net') ? '+' + chat.id.split('@')[0] : 'Contact'
  avatar($('#chat-avatar'), chatName(chat), chat.id)
}

function saveDraft() {
  if (!S.currentId) return
  const text = $('#input').value
  if (text) S.drafts.set(S.currentId, text)
  else S.drafts.delete(S.currentId)
}

async function openChat(id) {
  saveDraft()
  const version = ++S.chatVersion
  S.currentId = id
  S.settings = null
  S.loadingOlder = S.busy = S.saving = false
  S.msgs.clear()
  S.order = []
  S.noMore = false
  S.trErrors.clear()
  cancelReply()
  cancelAttach()
  closePreview()
  $('#input').value = S.drafts.get(id) || ''
  $('#app').classList.add('in-chat')
  $('#empty').classList.add('hidden')
  $('#chat').classList.remove('hidden')
  $('#chat').classList.add('opening')
  $('#messages').replaceChildren()
  $('#options').setAttribute('aria-expanded', 'false')
  $('#model-panel').classList.add('hidden')
  showChatHeader(S.chats.find(c => c.id === id) || { id })
  status($('#chat-status'), 'Loading messages…')
  $('#chat-list .active')?.classList.remove('active')
  $(`#chat-list [data-id="${CSS.escape(id)}"]`)?.classList.add('active')
  try {
    const chat = await api(`/api/chats/${enc(id)}?messages=1`)
    if (S.chatVersion !== version) return
    S.settings = chat.settings
    showChatHeader(chat)
    status($('#chat-status'), '')
    $('#chat').classList.remove('opening')
    renderSettings()
    autoGrow($('#input'))
    addMessages(chat.messages)
    S.noMore = chat.messages.length < 60
    renderMessages()
    scrollToBottom()
    $('#input').focus()
    api(`/api/chats/${enc(id)}/read`, { method: 'POST' }).catch(() => {})
  } catch {
    if (S.chatVersion === version) status($('#chat-status'), 'Couldn’t open this chat.', () => openChat(id))
  }
}

async function reloadMessages() {
  const id = S.currentId
  const version = S.chatVersion
  const count = Math.max(S.order.length, 60)
  const msgs = await api(`/api/chats/${enc(id)}/messages?limit=${Math.min(count, 200)}`)
  if (S.chatVersion !== version) return
  S.msgs.clear()
  S.order = []
  S.noMore = msgs.length < Math.min(count, 200)
  addMessages(msgs)
  const box = $('#messages')
  const fromBottom = box.scrollHeight - box.scrollTop
  renderMessages()
  box.scrollTop = box.scrollHeight - fromBottom
}

function addMessages(list) {
  let added = 0
  for (const m of list) {
    if (!S.msgs.has(m.id)) { S.order.push(m.id); added++ }
    S.msgs.set(m.id, m)
  }
  S.order.sort((a, b) => S.msgs.get(a).ts - S.msgs.get(b).ts)
  return added
}

async function loadOlder() {
  if (S.noMore || S.loadingOlder || !S.order.length) return
  S.loadingOlder = true
  const version = S.chatVersion
  const button = $('.load-more')
  if (button) {
    button.disabled = true
    status(button, 'Loading older messages…')
  }
  const id = S.currentId
  try {
    const oldest = S.msgs.get(S.order[0]).ts
    const msgs = await api(`/api/chats/${enc(id)}/messages?before=${oldest}&limit=60`)
    if (S.chatVersion !== version) return
    const added = addMessages(msgs)
    if (!added || msgs.length < 60) S.noMore = true
    if (added) {
      const box = $('#messages')
      const fromBottom = box.scrollHeight - box.scrollTop
      renderMessages()
      box.scrollTop = box.scrollHeight - fromBottom
    }
    if (S.noMore) button?.remove()
  } catch {
    if (button) { button.disabled = false; button.textContent = 'Try loading older messages again' }
  } finally {
    if (version === S.chatVersion) S.loadingOlder = false
  }
}

// ---------- translation settings ----------

function fillSelect(sel, values, current) {
  sel.innerHTML = ''
  const vals = [...values]
  if (current && !vals.some(v => (v.id ?? v) === current)) vals.unshift(current)
  for (const v of vals) {
    const o = document.createElement('option')
    o.value = v.id ?? v
    o.textContent = v.name ?? v
    if (v.description) o.title = v.description
    sel.append(o)
  }
  if (current) sel.value = current
}

function renderModel() {
  const selected = S.settings?.model
  const recommended = S.models.find(m => m.id === S.defaultModel)
  const auto = { id: '', name: recommended ? `Automatic · ${recommended.name}` : 'Automatic' }
  fillSelect($('#tr-model'), [auto, ...S.models], S.models.some(m => m.id === selected) ? selected : '')
  $('#tr-model').disabled = S.saving || !S.models.length
}

async function loadModels(force = false) {
  const button = $('#refresh-models')
  button.disabled = true
  $('#model-status').textContent = 'Checking Codex…'
  try {
    const catalog = await api('/api/models' + (force ? '?refresh=1' : ''))
    S.models = catalog.models
    S.defaultModel = catalog.default
    renderModel()
    $('#model-status').textContent = catalog.error || `Codex CLI ${catalog.version || ''}`
    if (force && S.settings?.enabled && !catalog.error) await reloadMessages()
  } catch {
    $('#model-status').textContent = 'Couldn’t check Codex. Try refreshing.'
  } finally {
    button.disabled = false
  }
}

function renderComposer() {
  const s = S.settings
  if (!s) return
  const preview = s.enabled && (!S.attach || $('#input').value.trim())
  $('#input').placeholder = S.attach ? 'Add a caption' : s.enabled ? `Write in ${languageLabel(s.originLang)}` : 'Type a message'
  $('#send').textContent = preview ? 'Preview' : 'Send'
  $('#send').title = preview ? `Preview in ${languageLabel(s.destLang)} before sending` : 'Send now'
  $('#input').readOnly = S.busy
  $('#attach-btn').disabled = S.busy
  $('#send').disabled = S.saving || S.busy || (!S.attach && !$('#input').value.trim())
}

function renderSettings() {
  const s = S.settings
  $('#tr-enabled').checked = !!s.enabled
  renderModel()
  fillSelect($('#tr-origin'), LANGS, s.originLang)
  fillSelect($('#tr-dest'), LANGS, s.destLang)
  $('.tr-bar').classList.toggle('hidden', !s.enabled)
  if (!s.enabled) $('#options').setAttribute('aria-expanded', 'false')
  $('#model-panel').classList.toggle('hidden', $('#options').getAttribute('aria-expanded') !== 'true')
  for (const id of ['#tr-origin', '#tr-dest', '#tr-enabled']) $(id).disabled = S.saving
  renderComposer()
}
$('#options').onclick = () => {
  const hidden = $('#model-panel').classList.toggle('hidden')
  $('#options').setAttribute('aria-expanded', String(!hidden))
  if (!hidden) loadModels()
}
$('#refresh-models').onclick = () => loadModels(true)

async function saveSettings() {
  const body = {
    enabled: $('#tr-enabled').checked,
    model: S.models.length ? $('#tr-model').value || null : S.settings.model,
    originLang: $('#tr-origin').value,
    destLang: $('#tr-dest').value
  }
  const id = S.currentId
  const version = S.chatVersion
  const reload = body.originLang !== S.settings.originLang || body.enabled !== S.settings.enabled || body.model !== S.settings.model
  closePreview()
  S.saving = true
  for (const el of document.querySelectorAll('#chat select, #tr-enabled, #send')) el.disabled = true
  try {
    const settings = await api(`/api/chats/${enc(id)}/settings`, { method: 'PUT', body })
    if (version !== S.chatVersion) return
    S.settings = settings
    S.trErrors.clear()
    if (reload) await reloadMessages()
  } finally {
    if (version === S.chatVersion) { S.saving = false; renderSettings() }
  }
}

// ---------- messages rendering ----------

function statusTicks(m) {
  if (!m.from_me) return ''
  const st = m.status
  if (st === 0) return '<span class="ticks" title="Failed" style="color:var(--danger)">!</span>'
  if (st === 1) return '<span class="ticks" title="Sending">🕓</span>'
  if (st >= 4) return '<span class="ticks read" title="Read">✓✓</span>'
  if (st === 3) return '<span class="ticks" title="Delivered">✓✓</span>'
  return '<span class="ticks" title="Sent">✓</span>'
}

function mediaHtml(m) {
  if (!['image', 'video', 'audio', 'document', 'sticker'].includes(m.type)) return ''
  if (m.media_state !== 'ok' || !m.media_path) {
    const label = TYPE_LABEL[m.type]
    if (m.media_state === 'pending') return `<div class="media-missing">${label} · downloading…</div>`
    if (m.media_state === 'gone') return `<div class="media-missing">${label} · no longer available on your phone</div>`
    return `<div class="media-missing">${label} · <button class="btn ghost" data-act="download">Download</button></div>`
  }
  const url = '/media/' + enc(m.media_path)
  switch (m.type) {
    case 'image': return `<div class="media"><img src="${url}" loading="lazy" data-act="zoom" alt=""></div>`
    case 'sticker': return `<div class="media sticker"><img src="${url}" loading="lazy" alt="sticker"></div>`
    case 'video': return `<div class="media"><video src="${url}" controls preload="metadata"></video></div>`
    case 'audio': {
      const button = S.settings?.enabled && !m.from_me && !m.text
        ? `<button class="btn ghost voice-translate" data-act="transcribe"${S.transcribing.has(m.id) ? ' disabled>Listening…' : ' title="Sends this recording to OpenAI through Codex">Translate'}</button>`
        : ''
      return `<div class="media"><audio src="${url}" controls preload="none"></audio></div>${button}`
    }
    case 'document': return `<a class="doc" href="${url}" download="${esc(m.media_name || m.media_path)}" target="_blank">📄 <span>${esc(m.media_name || 'Document')}</span></a>`
  }
  return ''
}

function translationHtml(m) {
  const s = S.settings
  // my own voice messages have no text, but show what I wrote
  if (!s?.enabled || m.type === 'revoked' || (!m.text && !(m.from_me && m.translation))) return ''
  if (m.from_me) {
    if (!m.translation || normalize(m.translation) === normalize(m.text)) return ''
    return `<div class="translation out"><div class="tr-label">Original · ${esc(languageLabel(s.originLang))}</div><div class="tr-text" dir="auto">${linkify(m.translation)}</div></div>`
  }
  if (m.translation != null) {
    if (normalize(m.translation) === normalize(m.text)) return ''
    return `<div class="translation"><div class="tr-label">${esc(languageLabel(s.originLang))}</div><div class="tr-text" dir="auto">${linkify(m.translation)}</div></div>`
  }
  if (S.trErrors.has(m.id)) return `<div class="translation error"><div class="tr-text">Couldn’t translate. <button class="btn ghost" data-act="retranslate">Retry</button></div></div>`
  return '<div class="translation pending"><div class="tr-text">Translating…</div></div>'
}

function messageEl(m, prev) {
  const el = document.createElement('div')
  el.className = 'msg ' + (m.from_me ? 'out' : 'in')
  el.dataset.id = m.id
  if (!prev || prev.from_me !== m.from_me || prev.sender !== m.sender) el.classList.add('gap')
  if (m.reactions?.length) el.classList.add('has-reactions')
  const isGroup = S.currentId?.endsWith('@g.us')
  const showSender = isGroup && !m.from_me && (!prev || prev.sender !== m.sender || prev.from_me)
  const spoken = m.from_me && m.type === 'audio' && m.text // my AI voice message: its text was never sent
  const body = spoken
    ? `<div class="translation out"><div class="tr-label">Voice text · only you see this</div><div class="tr-text" dir="auto">${linkify(m.text)}</div></div>`
    : m.type === 'revoked'
    ? '<div class="text revoked">🚫 This message was deleted</div>'
    : (m.text ? `<div class="text" dir="auto">${linkify(m.text)}</div>` : (!['image', 'video', 'audio', 'document', 'sticker', 'text'].includes(m.type) ? `<div class="text revoked">Unsupported message (${esc(m.type)})</div>` : ''))
  el.innerHTML = `
    <div class="bubble">
      ${showSender ? `<div class="sender" style="color:hsl(${hue(m.sender)} 55% 45%)">${esc(m.sender_name)}</div>` : ''}
      ${m.quoted_text ? `<div class="quote" dir="auto">${esc(m.quoted_text)}</div>` : ''}
      ${mediaHtml(m)}
      ${body}
      ${translationHtml(m)}
      <span class="foot">${fmtTime(m.ts)}${statusTicks(m)}</span>
      ${m.reactions?.length ? `<div class="reactions">${m.reactions.map(r => `<span>${esc(r.emoji)}${r.n > 1 ? r.n : ''}</span>`).join('')}</div>` : ''}
    </div>
    <div class="actions">
      <button data-act="reply" title="Reply">↩</button>
      <button data-act="react" title="React">☺</button>
      ${S.settings?.enabled && m.text && !m.from_me ? '<button data-act="retranslate" title="Translate again">🌐</button>' : ''}
    </div>`
  return el
}

function renderEmptyThread(el) {
  if (S.state?.syncing) return status(el, 'Loading messages…')
  el.textContent = 'No messages yet'
}

function renderMessages() {
  const box = $('#messages')
  box.innerHTML = ''
  const frag = document.createDocumentFragment()
  if (!S.noMore && S.order.length) {
    const b = document.createElement('button')
    b.className = 'btn ghost load-more'
    b.textContent = 'Load older messages'
    b.onclick = loadOlder
    frag.append(b)
  }
  if (!S.order.length) {
    const empty = document.createElement('div')
    empty.className = 'empty-thread muted loading'
    renderEmptyThread(empty)
    frag.append(empty)
  }
  let prev = null
  for (const id of S.order) {
    const m = S.msgs.get(id)
    if (!prev || fmtDay(prev.ts) !== fmtDay(m.ts)) {
      const d = document.createElement('div')
      d.className = 'day'
      d.textContent = fmtDay(m.ts)
      frag.append(d)
    }
    frag.append(messageEl(m, prev))
    prev = m
  }
  box.append(frag)
}

function rerenderMessage(id) {
  const old = $(`#messages .msg[data-id="${CSS.escape(id)}"]`)
  if (!old) return
  const idx = S.order.indexOf(id)
  const prev = idx > 0 ? S.msgs.get(S.order[idx - 1]) : null
  old.replaceWith(messageEl(S.msgs.get(id), prev))
}

function appendMessage(m) {
  $('.empty-thread')?.remove()
  const box = $('#messages')
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 150
  const prev = S.order.length ? S.msgs.get(S.order[S.order.length - 1]) : null
  if (prev && m.ts < prev.ts) { // out of order: full render
    addMessages([m])
    renderMessages()
    return
  }
  addMessages([m])
  if (!prev || fmtDay(prev.ts) !== fmtDay(m.ts)) {
    const d = document.createElement('div')
    d.className = 'day'
    d.textContent = fmtDay(m.ts)
    box.append(d)
  }
  box.append(messageEl(m, prev))
  if (nearBottom || m.from_me) scrollToBottom()
}

function scrollToBottom() {
  const box = $('#messages')
  box.scrollTop = box.scrollHeight
  // images load later and change height
  setTimeout(() => { box.scrollTop = box.scrollHeight }, 150)
}

// message actions (delegated)
$('#messages').addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]')
  if (!btn) return
  const msgEl = btn.closest('.msg')
  const id = msgEl?.dataset.id
  const m = S.msgs.get(id)
  const act = btn.dataset.act
  try {
    if (act === 'zoom') {
      $('#lightbox img').src = btn.src
      $('#lightbox').classList.remove('hidden')
    } else if (act === 'download') {
      btn.disabled = true
      btn.textContent = 'Downloading…'
      await api(`/api/chats/${enc(S.currentId)}/messages/${enc(id)}/download`, { method: 'POST' })
    } else if (act === 'transcribe') {
      S.transcribing.add(id)
      rerenderMessage(id)
      try {
        await api(`/api/chats/${enc(S.currentId)}/messages/${enc(id)}/transcribe`, { method: 'POST' })
      } finally {
        S.transcribing.delete(id)
        if (S.msgs.has(id)) rerenderMessage(id)
      }
    } else if (act === 'reply') {
      S.reply = m
      $('#reply-text').textContent = m.text || TYPE_LABEL[m.type] || ''
      $('#reply-box').classList.remove('hidden')
      $('#input').focus()
    } else if (act === 'react') {
      showReactPicker(msgEl, m)
    } else if (act === 'pick-reaction') {
      const emoji = btn.dataset.emoji
      msgEl.querySelector('.react-pop')?.remove()
      await api(`/api/chats/${enc(S.currentId)}/messages/${enc(id)}/react`, { method: 'POST', body: { emoji } })
    } else if (act === 'retranslate') {
      S.trErrors.delete(id)
      m.translation = null
      rerenderMessage(id)
      await api(`/api/chats/${enc(S.currentId)}/messages/${enc(id)}/translate`, { method: 'POST' })
    }
  } catch (err) {
    if (act === 'retranslate') { S.trErrors.set(id, err.message); rerenderMessage(id) }
    toast(err.message)
  }
})

function showReactPicker(msgEl, m) {
  document.querySelectorAll('.react-pop').forEach(p => p.remove())
  const pop = document.createElement('div')
  pop.className = 'react-pop'
  pop.innerHTML = QUICK_REACTIONS.map(e => `<button data-act="pick-reaction" data-emoji="${e}">${e}</button>`).join('')
  msgEl.append(pop)
  setTimeout(() => document.addEventListener('click', function close(ev) {
    if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('click', close) }
  }), 0)
}

$('#messages').addEventListener('scroll', e => { if (e.target.scrollTop < 80) loadOlder() })
$('#lightbox').onclick = () => $('#lightbox').classList.add('hidden')

// ---------- composer ----------

function cancelReply() {
  S.reply = null
  $('#reply-box').classList.add('hidden')
}
function cancelAttach() {
  S.attach = null
  $('#file').value = ''
  $('#attach-box').classList.add('hidden')
  renderComposer()
}
function closePreview() {
  $('#preview').classList.add('hidden')
  $('#preview-text').value = ''
  S.previewOriginal = null
  S.previewRequest = null
  resetVoice()
}

$('#reply-cancel').onclick = cancelReply
$('#attach-cancel').onclick = cancelAttach
$('#attach-btn').onclick = () => $('#file').click()
$('#file').onchange = () => {
  const f = $('#file').files[0]
  if (!f) return
  if (f.size > 60 * 1024 * 1024) { toast('File too large (max 60 MB)'); return cancelAttach() }
  S.attach = f
  $('#attach-name').textContent = `${f.name} · ${(f.size / 1024).toFixed(0)} KB`
  const thumb = $('#attach-thumb')
  if (f.type.startsWith('image/')) {
    thumb.src = URL.createObjectURL(f)
    thumb.classList.remove('hidden')
  } else thumb.classList.add('hidden')
  $('#attach-box').classList.remove('hidden')
  renderComposer()
  $('#input').focus()
}

$('#input').addEventListener('input', e => { autoGrow(e.target); renderComposer() })
$('#input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); onSend() }
  if (e.key === 'Escape') { cancelReply(); closePreview() }
})
$('#send').onclick = onSend

$('#preview-text').addEventListener('input', e => { autoGrow(e.target); resetVoice() })
$('#preview-text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); (S.voice ? $('#voice-send') : $('#preview-send')).click() }
  if (e.key === 'Escape') { closePreview(); $('#input').focus() }
})
$('#preview-cancel').onclick = () => { closePreview(); $('#input').focus() }
$('#preview-send').onclick = () => {
  const translated = $('#preview-text').value.trim()
  if (!translated) return
  doSend(translated, S.previewOriginal)
}
$('#preview-send-original').onclick = () => doSend(S.previewOriginal, null)

async function onSend() {
  if (!S.settings || S.saving || S.busy) return
  const text = $('#input').value.trim()
  if (!text && !S.attach) return
  if (S.settings?.enabled && text) {
    // translate my message into their language and show it for review first
    const request = S.previewRequest = {}
    S.previewOriginal = text
    $('#preview-original').textContent = text
    $('#preview-lang').textContent = `${languageLabel(S.settings.destLang)} · translating…`
    $('#preview-text').readOnly = true
    $('#preview-text').value = ''
    $('#preview-text').placeholder = 'Translating…'
    $('#preview-send').disabled = true
    resetVoice()
    $('#preview').classList.remove('hidden')
    try {
      const r = await api(`/api/chats/${enc(S.currentId)}/translate`, { method: 'POST', body: { text } })
      if (S.previewRequest !== request) return
      $('#preview-text').readOnly = false
      $('#preview-lang').textContent = `${languageLabel(r.lang)} · edit before sending`
      $('#preview-text').value = r.text
      $('#preview-send').disabled = false
      resetVoice()
      autoGrow($('#preview-text'))
      $('#preview-text').focus()
    } catch {
      if (S.previewRequest !== request) return
      $('#preview-lang').textContent = 'Couldn’t translate. Check Codex in translation settings.'
      $('#preview-text').placeholder = 'Edit the original to try again.'
    }
    return
  }
  doSend(text, null)
}

async function doSend(text, original, voiceId = null) {
  if (S.busy || S.saving || !S.settings) return
  S.busy = true
  const version = S.chatVersion
  const replyTo = S.reply?.id
  renderComposer()
  const chatId = S.currentId
  try {
    if (voiceId) {
      await api(`/api/chats/${enc(chatId)}/send-voice`, { method: 'POST', body: { voiceId, original, replyTo } })
    } else if (S.attach) {
      const f = S.attach
      const data = await fileToBase64(f)
      await api(`/api/chats/${enc(chatId)}/send-media`, {
        method: 'POST',
        body: { data, mimetype: f.type || 'application/octet-stream', fileName: f.name, caption: text || undefined, captionOriginal: original || undefined, replyTo }
      })
    } else {
      await api(`/api/chats/${enc(chatId)}/send`, { method: 'POST', body: { text, original, replyTo } })
    }
    if (version !== S.chatVersion) {
      if (S.drafts.get(chatId)?.trim() === (original || text)) S.drafts.delete(chatId)
      return
    }
    cancelAttach()
    $('#input').value = ''
    cancelReply()
    closePreview()
    autoGrow($('#input')) // after closePreview: the box can't be measured while hidden
    renderSettings()
    $('#input').focus()
  } catch (err) {
    toast('Send failed: ' + err.message)
  } finally {
    if (version === S.chatVersion) { S.busy = false; renderComposer() }
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1])
    r.onerror = reject
    r.readAsDataURL(file)
  })
}

// ---------- voice messages ----------

function playable(base64) {
  return URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'audio/ogg' }))
}
function setAudio(el, base64) {
  if (el.src) URL.revokeObjectURL(el.src)
  el.pause()
  if (base64) el.src = playable(base64)
  else el.removeAttribute('src')
  el.classList.toggle('hidden', !base64)
}

/** Asks the server for speech, through whichever service is chosen in Settings. */
async function createSpeech(path, body = {}) {
  const { settings } = await api('/api/voice')
  if (settings.provider === 'api') return api(path, { method: 'POST', body })
  const { recordCall } = await import('/voicecall.js')
  let id
  try {
    const { call, pcm } = await recordCall(
      async offer => { const r = await api(path, { method: 'POST', body: { ...body, offer } }); id = r.call; return r },
      call => api(`/api/voice/calls/${call}/say`, { method: 'POST' })
    )
    return await api(path, { method: 'POST', body: { call, pcm: await fileToBase64(pcm) } })
  } catch (err) {
    if (id) api(`/api/voice/calls/${id}`, { method: 'DELETE' }).catch(() => {})
    throw err
  }
}

/** Drop the current recording, e.g. because the text it reads has changed. */
function resetVoice() {
  S.voice = null
  S.voiceRequest = null
  setAudio($('#voice-audio'), null)
  $('#voice-box').classList.add('hidden')
  $('#voice-send').classList.add('hidden')
  $('#preview-send').classList.replace('ghost', 'primary')
  const create = $('#voice-create')
  create.textContent = 'Create voice message'
  create.disabled = $('#preview-send').disabled
  create.classList.toggle('hidden', !!S.attach) // voice messages can't carry a file
}

$('#voice-create').onclick = async () => {
  const text = $('#preview-text').value.trim()
  if (!text) return
  resetVoice()
  const request = S.voiceRequest = {}
  $('#voice-create').disabled = true
  $('#voice-box').classList.remove('hidden')
  $('#voice-status').textContent = 'Creating voice message…'
  try {
    const v = await createSpeech(`/api/chats/${enc(S.currentId)}/voice`, { text })
    if (S.voiceRequest !== request) return
    S.voice = v.id
    setAudio($('#voice-audio'), v.audio)
    $('#voice-status').textContent = v.matches ? 'Listen before you send it.' : `Check this one: the voice may have said something different. It said: “${v.transcript}”`
    $('#voice-send').classList.remove('hidden')
    $('#preview-send').classList.replace('primary', 'ghost')
    $('#voice-create').textContent = 'Create again'
  } catch (err) {
    if (S.voiceRequest !== request) return
    $('#voice-status').textContent = err.message
    if (/in Settings/.test(err.message)) openSettings()
  } finally {
    if (S.voiceRequest === request) $('#voice-create').disabled = false
  }
}
$('#voice-send').onclick = () => {
  if (S.voice) doSend($('#preview-text').value.trim(), S.previewOriginal, S.voice)
}

// ---------- settings ----------

function renderVoiceSettings({ settings: s, options: o, hasKey, keyFromEnv }) {
  $('#v-provider').value = s.provider
  fillSelect($('#v-model'), o.models, s.model)
  fillSelect($('#v-voice'), o.voices.map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) + (['marin', 'cedar'].includes(id) ? ' (best quality)' : '') })), s.voice)
  fillSelect($('#v-effort'), o.efforts.map(id => ({ id, name: id === 'minimal' ? 'Minimal (recommended)' : id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) })), s.effort)
  Object.assign($('#v-speed'), { min: o.speed.min, max: o.speed.max, value: s.speed })
  $('#v-style').value = s.style
  $('#v-key').value = ''
  $('#v-key').disabled = keyFromEnv
  $('#v-key').placeholder = hasKey ? '••••••••••••••••' : 'sk-…'
  $('#v-key-status').textContent = keyFromEnv ? 'Using OPENAI_API_KEY from your environment.' : hasKey ? 'Saved in your Mac’s Keychain. Enter a new key to replace it.' : 'It will be stored in your Mac’s Keychain.'
  $('#v-key-remove').classList.toggle('hidden', !hasKey || keyFromEnv)
  renderSpeed()
  renderProvider()
}
function renderProvider() {
  const provider = $('#v-provider').value
  for (const el of document.querySelectorAll('#settings [data-provider]')) el.classList.toggle('hidden', el.dataset.provider !== provider)
  if (provider === 'codex' && !codexVoice) loadCodexVoices()
}
let codexVoice = null // the one in use in the ChatGPT account, once known
async function loadCodexVoices() {
  const select = $('#v-codex-voice')
  const show = text => { select.disabled = true; fillSelect(select, [{ id: '', name: text }], '') }
  show('Loading voices…')
  try {
    const { voices, selected } = await api('/api/voice/codex')
    fillSelect(select, voices, selected)
    codexVoice = selected
    select.disabled = false
  } catch (err) {
    show('Couldn’t load the voices')
    $('#v-status').textContent = err.message
  }
}
$('#v-provider').addEventListener('change', renderProvider)
function renderSpeed() { $('#v-speed-label').textContent = `${Number($('#v-speed').value).toFixed(2)}×` }
$('#v-speed').addEventListener('input', renderSpeed)

async function openSettings() {
  try {
    if (!$('#settings').open) codexVoice = null // it may have changed in ChatGPT
    renderVoiceSettings(await api('/api/voice'))
    $('#v-status').textContent = ''
    if (!$('#settings').open) $('#settings').showModal()
  } catch (err) { toast(err.message) }
}
$('#settings-btn').onclick = openSettings
$('#v-close').onclick = () => $('#settings').close()
$('#settings').addEventListener('close', () => { $('#v-key').value = ''; setAudio($('#v-audio'), null) })

/** Runs a settings action with its buttons disabled, showing progress and errors in the window. */
async function settingsAction(progress, fn) {
  const buttons = ['#v-save', '#v-test', '#v-key-remove'].map($)
  for (const b of buttons) b.disabled = true
  $('#v-status').textContent = progress
  try { $('#v-status').textContent = await fn() } catch (err) { $('#v-status').textContent = err.message }
  for (const b of buttons) b.disabled = false
}
async function saveVoice() {
  const picked = $('#v-codex-voice').value
  const newVoice = $('#v-provider').value === 'codex' && codexVoice && picked !== codexVoice && picked // changes ChatGPT too
  renderVoiceSettings(await api('/api/voice', { method: 'PUT', body: {
    key: $('#v-key').value.trim() || undefined,
    provider: $('#v-provider').value,
    codexVoice: newVoice || undefined,
    model: $('#v-model').value,
    voice: $('#v-voice').value,
    speed: Number($('#v-speed').value),
    effort: $('#v-effort').value,
    style: $('#v-style').value
  } }))
  if (newVoice) codexVoice = newVoice
  resetVoice() // a recording made with the old settings
}
$('#settings-form').onsubmit = e => {
  e.preventDefault()
  settingsAction('Saving…', async () => { await saveVoice(); return 'Saved.' })
}
$('#v-test').onclick = () => settingsAction('Creating a test recording…', async () => {
  setAudio($('#v-audio'), null)
  await saveVoice()
  const { audio } = await createSpeech('/api/voice/test')
  setAudio($('#v-audio'), audio)
  $('#v-audio').play().catch(() => {})
  return 'This is how it sounds.'
})
$('#v-key-remove').onclick = () => settingsAction('Removing…', async () => {
  renderVoiceSettings(await api('/api/voice/key', { method: 'DELETE' }))
  return 'Key removed.'
})

// ---------- misc UI ----------

$('#search').addEventListener('input', renderChats)
$('#back').onclick = () => {
  $('#app').classList.remove('in-chat')
  saveDraft()
  S.chatVersion++
  S.currentId = null
  S.settings = null
  $('#empty').classList.remove('hidden')
  $('#chat').classList.add('hidden')
  renderChats()
}
for (const id of ['#tr-enabled', '#tr-model', '#tr-origin', '#tr-dest']) {
  $(id).addEventListener('change', () => saveSettings().catch(err => toast(err.message)))
}
$('#logout').onclick = async () => {
  if (!confirm('Log out of WhatsApp on this client?\n\nYour chats stay on this Mac if you link the same account again. Linking a different account deletes them.')) return
  await api('/api/logout', { method: 'POST' }).catch(err => toast(err.message))
}
window.addEventListener('focus', () => {
  if (S.currentId && S.settings) api(`/api/chats/${enc(S.currentId)}/read`, { method: 'POST' }).catch(() => {})
})

// ---------- live updates ----------

function connectWs() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
  ws.onmessage = e => {
    const msg = JSON.parse(e.data)
    switch (msg.type) {
      case 'state': {
        const wasOpen = S.state?.connection === 'open'
        applyState(msg.state)
        if (S.listReady && !wasOpen && msg.state.connection === 'open') loadChatsSoon()
        break
      }
      case 'chats-changed':
        loadChatsSoon()
        break
      case 'sync':
        renderSyncStatus(msg.progress != null ? `${msg.progress}%` : '')
        if (S.settings && !S.order.length && msg.messages) reloadMessages().catch(() => {})
        break
      case 'message':
        if (msg.chatId === S.currentId && !S.msgs.has(msg.message.id)) {
          appendMessage(msg.message)
          if (!msg.message.from_me && document.hasFocus()) api(`/api/chats/${enc(S.currentId)}/read`, { method: 'POST' }).catch(() => {})
        }
        break
      case 'message-changed':
        if (msg.chatId === S.currentId) {
          const had = S.msgs.has(msg.message.id)
          // keep a translation we already have if the server copy has none yet
          if (had && msg.message.translation == null) msg.message.translation = S.msgs.get(msg.message.id).translation
          if (had) { S.msgs.set(msg.message.id, msg.message); rerenderMessage(msg.message.id) } else appendMessage(msg.message)
        }
        break
      case 'translation':
        if (msg.chatId === S.currentId && S.msgs.has(msg.msgId) && msg.lang === S.settings?.originLang) {
          S.msgs.get(msg.msgId).translation = msg.text
          S.trErrors.delete(msg.msgId)
          rerenderMessage(msg.msgId)
        }
        break
      case 'translation-error':
        if (msg.chatId === S.currentId && S.msgs.has(msg.msgId)) {
          S.trErrors.set(msg.msgId, msg.error)
          rerenderMessage(msg.msgId)
        }
        break
    }
  }
  ws.onclose = () => setTimeout(connectWs, 1500)
}

// Show the local history as soon as it arrives, even while Codex is starting.
connectWs()
loadChats()
loadModels()
api('/api/state').then(state => { if (!S.state) applyState(state) }).catch(() => {
  if (!S.state) status($('#startup'), 'Couldn’t connect.', () => location.reload())
})
