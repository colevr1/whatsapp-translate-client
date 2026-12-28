import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { generateWAMessageContent } from 'baileys'

const RATE = 24000
const tone = seconds => {
  const pcm = Buffer.alloc(RATE * seconds * 2)
  for (let i = 0; i < RATE * seconds; i++) pcm.writeInt16LE(Math.round(12000 * Math.sin(i / 10) * (i / (RATE * seconds))), i * 2)
  return pcm
}

/** Stands in for OpenAI's Realtime API. `reply` decides how a reading ends. */
async function fakeOpenAI(t) {
  const fake = { sessions: [], reply: text => ({ transcript: text }) }
  const wss = new WebSocketServer({ port: 0, verifyClient: ({ req }, done) => done(req.headers.authorization === 'Bearer sk-good', 401) })
  await once(wss, 'listening')
  wss.on('connection', ws => {
    const send = e => ws.send(JSON.stringify(e))
    let text
    ws.on('message', data => {
      const e = JSON.parse(data)
      if (e.type === 'session.update') { fake.sessions.push(e.session); send({ type: 'session.updated' }) }
      if (e.type === 'conversation.item.create') text = e.item.content[0].text.replace(/<\/?text>/g, '')
      if (e.type === 'response.create') {
        const { transcript, status = 'completed', details } = fake.reply(text)
        const pcm = tone(2)
        // an odd split, to check that chunks are joined before being read as samples
        for (const part of [pcm.subarray(0, 1001), pcm.subarray(1001)]) send({ type: 'response.output_audio.delta', delta: part.toString('base64') })
        send({ type: 'response.output_audio_transcript.done', transcript })
        send({ type: 'response.done', response: { status, status_details: details } })
      }
    })
  })
  t.after(() => wss.close())
  process.env.OPENAI_REALTIME_URL = `ws://127.0.0.1:${wss.address().port}`
  return fake
}

test('reads a translation aloud and packs it as a WhatsApp voice message', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  process.env.WA_DATA_DIR = dir
  process.env.OPENAI_API_KEY = 'sk-good'
  const fake = await fakeOpenAI(t)
  const { speak, saveVoiceSettings, voiceSettings } = await import('../server/voice.js')

  await assert.rejects(async () => saveVoiceSettings({ ...(await voiceSettings()), speed: 3 }), /Speed/)
  await assert.rejects(async () => saveVoiceSettings({ ...(await voiceSettings()), voice: 'nobody' }), /voice/)
  saveVoiceSettings({ ...(await voiceSettings()), voice: 'cedar', speed: 1.2, style: 'cheerful' })

  const note = await speak('Ça va, Marie ?', 'French')
  const [session] = fake.sessions
  assert.equal(session.model, 'gpt-realtime-2.1-mini')
  assert.deepEqual(session.audio.output, { format: { type: 'audio/pcm', rate: RATE }, voice: 'cedar', speed: 1.2 })
  assert.match(session.instructions, /French[^]*cheerful/)
  assert.equal(note.matches, true)
  assert.equal(note.seconds, 2)
  assert.equal(note.waveform.length, 64)
  assert.ok(note.waveform[63] > note.waveform[0])
  assert.equal(note.ogg.toString('latin1', 0, 4), 'OggS')
  assert.equal(note.ogg.toString('latin1', 28, 36), 'OpusHead')
  const { parseBuffer } = await import('music-metadata')
  const { format } = await parseBuffer(note.ogg, 'audio/ogg', { duration: true })
  assert.equal(format.codec, 'Opus')
  assert.ok(Math.abs(format.duration - 2) < 0.05, `duration ${format.duration}`)

  // what the contact's phone receives
  const { audioMessage } = await generateWAMessageContent(
    { audio: note.ogg, ptt: true, mimetype: 'audio/ogg; codecs=opus', seconds: note.seconds, waveform: note.waveform },
    { upload: async () => ({ mediaUrl: 'https://example.test/x', directPath: '/x' }) }
  )
  assert.equal(audioMessage.ptt, true)
  assert.equal(audioMessage.seconds, 2)
  assert.equal(audioMessage.waveform.length, 64)

  fake.reply = () => ({ transcript: 'Très bien, et toi ?' })
  assert.equal((await speak('Ça va, Marie ?', 'French')).matches, false)

  fake.reply = text => ({ transcript: text, status: 'incomplete', details: { reason: 'max_output_tokens' } })
  await assert.rejects(speak('Ça va ?', 'French'), /max_output_tokens/)

  process.env.OPENAI_API_KEY = 'sk-wrong'
  await assert.rejects(speak('Ça va ?', 'French'), err => /rejected the API key/.test(err.message) && !err.message.includes('sk-wrong'))
})
