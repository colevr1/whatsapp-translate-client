import express from 'express'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { MEDIA_DIR, PUBLIC_DIR } from './paths.js'
import * as store from './store.js'
import { WhatsApp } from './whatsapp.js'
import { transcribe } from './transcribe.js'
import { resolveModel, listModels, translate } from './translate.js'
import { deleteKey, readKey, saveKey } from './keychain.js'
import { chooseCodexVoice, codexVoices, hangUp, say } from './codexvoice.js'
import { finishCodexSpeech, OPTIONS as VOICE_OPTIONS, saveVoiceSettings, speak, startCodexSpeech, voiceSettings } from './voice.js'

const PORT = process.env.PORT ? Number(process.env.PORT) : 3210 // 0 = any free port (desktop app)
const HOST = process.env.HOST || '127.0.0.1' // local only: this server has full access to your WhatsApp

const app = express()
app.use(express.json({ limit: '80mb' }))
app.use(express.static(PUBLIC_DIR))
app.get('/icon.png', (req, res) => res.sendFile(path.join(PUBLIC_DIR, '../build/icon.png')))
app.use('/media', express.static(MEDIA_DIR, { maxAge: '7d' }))

const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws' })
const wa = new WhatsApp()

function broadcast(msg) {
  const data = JSON.stringify(msg)
  for (const c of wss.clients) if (c.readyState === 1) c.send(data)
}

wss.on('connection', ws => ws.send(JSON.stringify({ type: 'state', state: wa.state })))

// ---------- translation settings ----------

// New chats start translated with these (override with env vars).
function defaults() {
  return {
    enabled: true,
    model: null, // follow Codex's recommended model unless the user pins one
    originLang: process.env.MY_LANGUAGE || 'Italian',
    destLang: process.env.THEIR_LANGUAGE || 'French'
  }
}

function effectiveSettings(chatId) {
  const d = defaults()
  const s = store.getChatSettings(chatId)
  return s ? { ...d, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v != null)) } : { ...d, enabled: false }
}

/** First time a chat is opened, switch translation on with the defaults. */
function initChatSettings(chatId) {
  if (store.getChatSettings(chatId)) return
  store.setChatSettings(chatId, defaults())
  chatsChanged()
}

const inflight = new Set()

function ensureTranslations(chatId, messages) {
  const s = effectiveSettings(chatId)
  if (!s.enabled || !s.originLang) return
  for (const m of messages) {
    if (m.from_me || !m.text?.trim() || m.translation != null) continue
    const key = `${chatId}|${m.id}|${s.originLang}`
    if (inflight.has(key)) continue
    inflight.add(key)
    resolveModel(s.model)
      .then(async model => {
        const current = effectiveSettings(chatId)
        if (!current.enabled || current.originLang !== s.originLang) return
        const context = store.contextBefore(chatId, m.ts, m.id)
        const text = await translate(m.text, { model, lang: s.originLang, context })
        store.saveTranslation(chatId, m.id, s.originLang, text, model)
        broadcast({ type: 'translation', chatId, msgId: m.id, lang: s.originLang, text })
      })
      .catch(err => broadcast({ type: 'translation-error', chatId, msgId: m.id, error: err.message }))
      .finally(() => inflight.delete(key))
  }
}

// ---------- WhatsApp events -> clients ----------

let chatsTimer = null
function chatsChanged() {
  if (chatsTimer) return
  chatsTimer = setTimeout(() => {
    chatsTimer = null
    broadcast({ type: 'chats-changed' })
  }, 400)
}

function pushMessage(type, chatId, id) {
  const row = store.getMessage(chatId, id)
  if (!row) return
  const s = effectiveSettings(chatId)
  const { raw_json, key_json, ...rest } = row
  const message = store.decorate(rest, s.enabled ? s.originLang : null)
  broadcast({ type, chatId, message })
  return message
}

wa.on('state', state => broadcast({ type: 'state', state }))
wa.on('chats-changed', chatsChanged)
wa.on('sync', info => { broadcast({ type: 'sync', ...info }); chatsChanged() })
wa.on('message', (chatId, id) => {
  const message = pushMessage('message', chatId, id)
  chatsChanged()
  if (message) ensureTranslations(chatId, [message])
})
wa.on('message-changed', (chatId, id, opts) => {
  const message = pushMessage('message-changed', chatId, id)
  if (opts?.retranslate && message) ensureTranslations(chatId, [message])
})

// ---------- REST API ----------

const route = fn => async (req, res) => {
  try {
    res.json((await fn(req, res)) ?? { ok: true })
  } catch (err) {
    console.error('[api]', req.method, req.path, err.message)
    res.status(400).json({ error: err.message })
  }
}

app.get('/api/state', route(() => wa.state))
app.get('/api/models', route(req => listModels(req.query.refresh === '1')))

app.get('/api/chats', route(() => store.listChats()))

app.get('/api/chats/:id', route(req => {
  const chat = store.getChat(req.params.id)
  if (!chat) throw new Error('chat not found')
  initChatSettings(req.params.id)
  const settings = effectiveSettings(chat.id)
  if (!req.query.messages) return { ...chat, settings }
  const messages = store.listMessages(chat.id, { lang: settings.enabled ? settings.originLang : null })
  setImmediate(() => ensureTranslations(chat.id, messages))
  return { ...chat, settings, messages }
}))

app.get('/api/chats/:id/messages', route(req => {
  const chatId = req.params.id
  const s = effectiveSettings(chatId)
  const messages = store.listMessages(chatId, {
    before: Number(req.query.before) || undefined,
    limit: Math.min(Number(req.query.limit) || 60, 200),
    lang: s.enabled ? s.originLang : null
  })
  setImmediate(() => ensureTranslations(chatId, messages))
  return messages
}))

app.put('/api/chats/:id/settings', route(req => {
  const chatId = req.params.id
  const { enabled, model, originLang, destLang } = req.body
  store.setChatSettings(chatId, { enabled, model, originLang, destLang })
  chatsChanged()
  return effectiveSettings(chatId)
}))

app.post('/api/chats/:id/read', route(req => wa.markRead(req.params.id).then(() => { chatsChanged() })))

// Translate my draft into the contact's language (destination language).
app.post('/api/chats/:id/translate', route(async req => {
  const s = effectiveSettings(req.params.id)
  const model = await resolveModel(s.model)
  const text = String(req.body.text || '').trim()
  if (!text) throw new Error('Nothing to translate')
  const context = store.contextBefore(req.params.id, Math.floor(Date.now() / 1000))
  return { text: await translate(text, { model, lang: s.destLang, urgent: true, context }), lang: s.destLang }
}))

// Send text. If `original` is given, it is stored locally as the in-my-language version.
app.post('/api/chats/:id/send', route(async req => {
  const { text, original, replyTo } = req.body
  if (!text?.trim()) throw new Error('Empty message')
  const sent = await wa.sendText(req.params.id, text, { replyTo })
  const s = effectiveSettings(req.params.id)
  if (original && original !== text && s.originLang) {
    store.saveTranslation(sent.chatId, sent.id, s.originLang, original, s.model)
  }
  pushMessage('message-changed', sent.chatId, sent.id)
  chatsChanged()
  return sent
}))

app.post('/api/chats/:id/send-media', route(async req => {
  const { data, mimetype, fileName, caption, captionOriginal, replyTo } = req.body
  if (!data) throw new Error('No file')
  const buffer = Buffer.from(data, 'base64')
  const sent = await wa.sendMedia(req.params.id, { buffer, mimetype: mimetype || 'application/octet-stream', fileName, caption, replyTo })
  const s = effectiveSettings(req.params.id)
  if (captionOriginal && captionOriginal !== caption && s.originLang) {
    store.saveTranslation(sent.chatId, sent.id, s.originLang, captionOriginal, s.model)
  }
  pushMessage('message-changed', sent.chatId, sent.id)
  chatsChanged()
  return sent
}))

// ---------- voice messages ----------

const VOICE_MIME = 'audio/ogg; codecs=opus'
const voiceNotes = new Map() // created but not sent yet

async function voiceConfig() {
  return {
    settings: await voiceSettings(),
    options: VOICE_OPTIONS,
    hasKey: !!(await readKey()), // the key itself never leaves the server
    keyFromEnv: !!process.env.OPENAI_API_KEY
  }
}

app.get('/api/voice', route(voiceConfig))
app.put('/api/voice', route(async req => {
  const { key, codexVoice, ...settings } = req.body
  if (codexVoice) await chooseCodexVoice(String(codexVoice))
  saveVoiceSettings(settings)
  if (key) await saveKey(String(key).trim())
  return voiceConfig()
}))
app.get('/api/voice/codex', route(codexVoices))
app.delete('/api/voice/key', route(async () => { await deleteKey(); return voiceConfig() }))
// Codex only speaks over a live call that the page records, so its requests come in steps:
// one with an `offer` (below) → say → one with the `call` and its recording.
app.post('/api/voice/calls/:call/say', route(req => say(req.params.call)))
app.delete('/api/voice/calls/:call', route(req => hangUp(req.params.call)))

app.post('/api/voice/test', route(async req => {
  const { offer, call, pcm } = req.body || {}
  if (call) return { audio: (await finishCodexSpeech(call, Buffer.from(pcm, 'base64'))).ogg.toString('base64') }
  const lang = defaults().originLang
  const text = resolveModel(null).then(model => translate('Hi! This is how your voice messages will sound.', { model, lang, urgent: true }))
  if (offer) return startCodexSpeech(text, lang, offer)
  return { audio: (await speak(await text, lang)).ogg.toString('base64') }
}))

// Read a translated draft aloud, for me to listen to before sending.
app.post('/api/chats/:id/voice', route(async req => {
  const chatId = req.params.id
  const { text, offer, call, pcm } = req.body
  const { destLang } = effectiveSettings(chatId)
  if (offer) return startCodexSpeech(text, destLang, offer)
  const note = call ? await finishCodexSpeech(call, Buffer.from(pcm, 'base64')) : await speak(text, destLang)
  const id = randomUUID()
  voiceNotes.set(id, { chatId, note })
  if (voiceNotes.size > 10) voiceNotes.delete(voiceNotes.keys().next().value)
  return { id, audio: note.ogg.toString('base64'), transcript: note.transcript, matches: note.matches }
}))

app.post('/api/chats/:id/send-voice', route(async req => {
  const { voiceId, original, replyTo } = req.body
  const voice = voiceNotes.get(voiceId)
  if (!voice || voice.chatId !== req.params.id) throw new Error('Create the voice message again')
  const { note } = voice
  const sent = await wa.sendMedia(req.params.id, { buffer: note.ogg, mimetype: VOICE_MIME, fileName: 'voice.ogg', replyTo, voice: note })
  voiceNotes.delete(voiceId)
  store.setLocalText(sent.chatId, sent.id, note.text) // the contact only gets the voice
  const s = effectiveSettings(req.params.id)
  if (original) store.saveTranslation(sent.chatId, sent.id, s.originLang, original, s.model)
  pushMessage('message-changed', sent.chatId, sent.id)
  chatsChanged()
  return sent
}))

// Write down a contact's voice message, then translate it like any other message.
app.post('/api/chats/:id/messages/:msgId/transcribe', route(async req => {
  const { id: chatId, msgId } = req.params
  const row = store.getMessage(chatId, msgId)
  if (row?.type !== 'audio') throw new Error('This isn’t a voice message')
  if (!row.text) {
    const s = effectiveSettings(chatId)
    const file = await wa.downloadMedia(chatId, msgId)
    const text = await transcribe(path.join(MEDIA_DIR, file), { model: s.model, contactLang: s.destLang })
    store.setLocalText(chatId, msgId, text)
    chatsChanged()
  }
  const message = pushMessage('message-changed', chatId, msgId)
  ensureTranslations(chatId, [message])
}))

app.post('/api/chats/:id/messages/:msgId/download', route(async req => {
  const file = await wa.downloadMedia(req.params.id, req.params.msgId)
  return { file }
}))

app.post('/api/chats/:id/messages/:msgId/react', route(async req => {
  await wa.react(req.params.id, req.params.msgId, req.body.emoji || '')
  pushMessage('message-changed', req.params.id, req.params.msgId)
}))

app.post('/api/chats/:id/messages/:msgId/translate', route(async req => {
  const { id: chatId, msgId } = req.params
  const s = effectiveSettings(chatId)
  const row = store.getMessage(chatId, msgId)
  if (!row?.text) throw new Error('No text to translate')
  const model = await resolveModel(s.model)
  const context = store.contextBefore(chatId, row.ts, row.id)
  const text = await translate(row.text, { model, lang: s.originLang, urgent: true, context })
  store.saveTranslation(chatId, msgId, s.originLang, text, model)
  broadcast({ type: 'translation', chatId, msgId, lang: s.originLang, text })
  return { text }
}))

app.post('/api/logout', route(() => wa.logout()))

app.get(/^(?!\/api|\/media|\/ws).*/, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')))

/** Resolves with the port the server is listening on. */
export const ready = new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(PORT, HOST, () => {
    const { port } = server.address()
    console.log(`WhatsApp Translate client running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${port}`)
    resolve(port)
  })
})
// Only run the parser upgrade once, after the window can show saved chats.
setTimeout(() => {
  try {
    if (store.reparseUnknown()) chatsChanged()
  } catch (err) { console.error('[store] Could not update old messages', err.message) }
}, 3000)
listModels().then(m => console.log(`[translate] ${m.models.length} Codex models available (default: ${m.default})`))
wa.start().catch(err => console.error('[wa] failed to start', err))
