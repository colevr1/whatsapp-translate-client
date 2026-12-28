import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('speaks through Codex: your ChatGPT voice, no API key, and only a finished recording', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const log = path.join(dir, 'log.jsonl')
  const mode = path.join(dir, 'mode')
  const setMode = m => { fs.writeFileSync(mode, JSON.stringify(m)); fs.rmSync(log, { force: true }) }
  process.env.WA_DATA_DIR = dir
  process.env.OPENAI_API_KEY = 'sk-paid'
  process.env.WA_KEYCHAIN_SERVICE = 'WhatsApp Translate test (no such key)'
  process.env.CODEX_BIN = path.join(dir, 'codex')
  fs.writeFileSync(process.env.CODEX_BIN, `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(mode)}, 'utf8'))
const log = o => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(o) + '\\n')
if (args[0] === '--version') console.log('codex-cli 9.9.9')
else if (args[0] === 'debug') console.log(JSON.stringify({ models: [{ slug: 'm', visibility: 'list', priority: 1 }] }))
else if (args[0] === 'mcp') console.log('[]')
else {
  log({ args, key: process.env.OPENAI_API_KEY })
  const out = o => process.stdout.write(JSON.stringify(o) + '\\n')
  const event = (k, params) => out({ method: 'thread/realtime/' + k, params: { threadId: 'T', ...params } })
  require('node:readline').createInterface({ input: process.stdin }).on('line', l => {
    const m = JSON.parse(l); log(m)
    if (m.id == null) return
    const voices = ${JSON.stringify(path.join(dir, 'voice'))}
    if (m.method === 'account/voiceSettings/write' && !mode.stuck) fs.writeFileSync(voices, m.params.voice)
    if (m.method === 'account/voiceSettings/read') return out({ id: m.id, result: { selected: fs.existsSync(voices) ? fs.readFileSync(voices, 'utf8') : 'sol', voices: [{ voice: 'sol', name: 'Sol', accent: 'English' }, { voice: 'rivage', name: 'Rivage', accent: 'French', description: 'French male' }] } })
    out({ id: m.id, result: { 'thread/start': { thread: { id: 'T' } }, 'mcpServerStatus/list': { data: mode.servers || [] } }[m.method] || {} })
    if (m.method === 'thread/realtime/start') mode.error ? event('error', { message: mode.error }) : event('sdp', { sdp: 'ANSWER' })
    if (m.method === 'thread/realtime/appendText') {
      event('transcript/done', { role: 'user', text: 'not this' })
      mode.dies ? event('closed', { reason: 'x' }) : event('transcript/done', { role: 'assistant', text: mode.said })
    }
  })
}
`, { mode: 0o700 })
  const { startCodexSpeech, finishCodexSpeech, saveVoiceSettings, voiceSettings } = await import('../server/voice.js')
  const { chooseCodexVoice, codexVoices, hangUp, say } = await import('../server/codexvoice.js')
  t.after(() => hangUp())
  const entries = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  const pcm = Buffer.alloc(48000)

  assert.equal((await voiceSettings()).provider, 'api', 'people with a key keep the API until they switch')
  delete process.env.OPENAI_API_KEY
  assert.equal((await voiceSettings()).provider, 'codex')
  process.env.OPENAI_API_KEY = 'sk-paid'
  await assert.rejects(async () => saveVoiceSettings({ ...(await voiceSettings()), provider: 'other' }), /service/)
  saveVoiceSettings({ ...(await voiceSettings()), provider: 'codex', style: 'cheerful' })
  assert.equal((await voiceSettings()).provider, 'codex')

  setMode({ said: 'Ça va, Marie ?' })
  const { call, answer } = await startCodexSpeech(Promise.resolve(' Ça va Marie ? '), 'French', 'OFFER')
  assert.equal(answer, 'ANSWER')
  await say(call)
  const note = await finishCodexSpeech(call, pcm)
  assert.deepEqual([note.text, note.matches, note.seconds], ['Ça va Marie ?', true, 1])
  const [run, ...calls] = entries()
  assert.equal(run.key, undefined, 'the paid key stays out of Codex')
  const start = calls.find(c => c.method === 'thread/realtime/start').params
  assert.deepEqual(start.transport, { type: 'webrtc', sdp: 'OFFER' })
  assert.match(start.prompt, /French[^]*cheerful/)
  assert.match(calls.find(c => c.method === 'thread/realtime/appendText').params.text, /<text>Ça va Marie \?<\/text>/)
  await assert.rejects(finishCodexSpeech(call, pcm), /Create it again/)

  setMode({ said: 'Très bien !' })
  const other = await startCodexSpeech('Ça va ?', 'Moroccan Darija', 'OFFER')
  await assert.rejects(finishCodexSpeech(other.call, pcm), /Create it again/, 'not before everything is said')
  const third = await startCodexSpeech('Ça va ?', 'French', 'OFFER')
  await say(third.call)
  assert.equal((await finishCodexSpeech(third.call, pcm)).matches, false)

  assert.equal(entries().some(c => c.method === 'account/voiceSettings/write'), false, 'speaking never changes the account')

  setMode({})
  assert.deepEqual(await codexVoices(), { selected: 'sol', voices: [{ id: 'sol', name: 'Sol · English' }, { id: 'rivage', name: 'Rivage · French · French male' }] })
  await chooseCodexVoice('rivage')
  assert.equal((await codexVoices()).selected, 'rivage')
  await assert.rejects(chooseCodexVoice('nobody'), /Unknown voice/)
  assert.equal(entries().filter(c => c.method === 'account/voiceSettings/write').length, 1)
  setMode({ stuck: true })
  await assert.rejects(chooseCodexVoice('sol'), /didn’t save/)

  setMode({ dies: true })
  const cut = await startCodexSpeech('Ça va ?', 'French', 'OFFER')
  await assert.rejects(say(cut.call), /ended early/)
  await assert.rejects(finishCodexSpeech(cut.call, pcm), /Create it again/)
  setMode({ error: 'not included in your plan' })
  await assert.rejects(startCodexSpeech('Ça va ?', 'French', 'OFFER'), /not included in your plan.*Settings/)
  setMode({ servers: [{ name: 'bank', tools: { pay: {} } }] })
  await assert.rejects(startCodexSpeech('Ça va ?', 'French', 'OFFER'), /nothing was sent/)
  assert.equal(entries().some(c => c.method?.startsWith('thread/realtime')), false)
  await assert.rejects(startCodexSpeech('  ', 'French', 'OFFER'), /Nothing to say/)
})
