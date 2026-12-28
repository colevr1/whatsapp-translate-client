// Reads translations aloud through the user's Codex sign-in, with Codex's (experimental) live voice.
// With a ChatGPT sign-in it only speaks over a WebRTC call, so the page holds the call and records it;
// this side starts it, gives it the text and checks what was said.
import { randomUUID } from 'node:crypto'
import { openCodex } from './appserver.js'
import { resolveModel } from './translate.js'

export const RATE = 24000
let current // one recording at a time

const failure = err => new Error(`Codex couldn’t create the audio: ${err.message}. You can use the OpenAI API instead (see Settings).`)

async function withAccount(fn) {
  const codex = await openCodex({ thread: false, timeout: 20_000 })
  try { return await fn(codex) } finally { codex.close() }
}

// These calls always use the voice chosen in the user's ChatGPT account. Codex ignores its
// own `realtime.voice` setting for them, so changing the voice means changing it in the account.
const readVoices = codex => codex.call('account/voiceSettings/read', {})

/** The voices the ChatGPT account offers, and the one in use. */
export async function codexVoices() {
  const { selected, voices } = await withAccount(readVoices)
  return { selected, voices: voices.map(v => ({ id: v.voice, name: [v.name, v.accent, v.description].filter(Boolean).join(' · ') })) }
}

/** Changes the voice in the user's ChatGPT account. Only call this when they pick one. */
export function chooseCodexVoice(voice) {
  return withAccount(async codex => {
    if (!(await readVoices(codex)).voices.some(v => v.voice === voice)) throw new Error('Unknown voice')
    await codex.call('account/voiceSettings/write', { voice })
    if ((await readVoices(codex)).selected !== voice) throw new Error('ChatGPT didn’t save the new voice. Try again.')
  })
}

export function hangUp(id) {
  if (!current || (id && current.id !== id)) return
  current.codex?.close()
  current = null
}

function session(id) {
  if (!current || current.id !== id) throw new Error('This recording was stopped. Create it again.')
  return current
}

/** Answers the page's WebRTC offer. `text` may be a promise, so it can be translated meanwhile. */
export async function startCall({ offer, text, instructions }) {
  hangUp()
  const call = current = { id: randomUUID() }
  let answered, spoken
  const answer = new Promise(resolve => { answered = resolve })
  call.transcript = new Promise(resolve => { spoken = resolve })
  try {
    const [codex, words] = await Promise.all([resolveModel(null).then(model => openCodex({
      model,
      timeout: 5 * 60_000, // it records in real time
      onEvent(method, params, fail) {
        if (method === 'thread/realtime/sdp') answered(params.sdp)
        if (method === 'thread/realtime/transcript/done' && params.role === 'assistant') spoken(params.text)
        if (method === 'thread/realtime/error') fail(new Error(params.message))
        if (method === 'thread/realtime/closed') fail(new Error('the voice call ended early'))
      }
    })), text])
    call.codex = codex
    call.text = words
    if (current !== call) { codex.close(); throw new Error('stopped') }
    await codex.call('thread/realtime/start', {
      threadId: codex.threadId,
      version: 'v3',
      outputModality: 'audio',
      transport: { type: 'webrtc', sdp: offer },
      includeStartupContext: false,
      clientManagedHandoffs: true, // Codex itself must not join in
      prompt: instructions
    })
    return { call: call.id, answer: await Promise.race([answer, codex.failed]) }
  } catch (err) {
    hangUp(call.id)
    throw failure(err)
  }
}

/** Once the page is connected: speak. Resolves when Codex has said everything (the sound may still be arriving). */
export async function say(id) {
  const call = session(id)
  try {
    await call.codex.call('thread/realtime/appendText', { threadId: call.codex.threadId, role: 'user', text: `Read this aloud: <text>${call.text}</text>` })
    call.said = (await Promise.race([call.transcript, call.codex.failed])).trim()
  } catch (err) {
    hangUp(id)
    throw failure(err)
  }
}

/** The page's recording is complete. Ends the call. */
export function endCall(id) {
  const { text, said } = session(id)
  hangUp(id)
  if (!said) throw new Error('This recording was stopped. Create it again.')
  return { text, transcript: said }
}
