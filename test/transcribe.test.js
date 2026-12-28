import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('transcribes through Codex with every outside tool off, or not at all', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const log = path.join(dir, 'log.jsonl')
  const mode = path.join(dir, 'mode')
  const setMode = m => fs.writeFileSync(mode, JSON.stringify(m))
  process.env.CODEX_BIN = path.join(dir, 'codex')
  fs.writeFileSync(process.env.CODEX_BIN, `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const mode = JSON.parse(fs.readFileSync(${JSON.stringify(mode)}, 'utf8'))
const log = o => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(o) + '\\n')
if (args[0] === '--version') console.log('codex-cli 9.9.9')
else if (args[0] === 'debug') console.log(JSON.stringify({ models: [
  { slug: 'text-only', visibility: 'list', priority: 1, input_modalities: ['text'] },
  { slug: 'listener', visibility: 'list', priority: 2, input_modalities: ['text', 'audio'], supported_reasoning_levels: [{ effort: 'low' }] }] }))
else if (args[0] === 'mcp') console.log(JSON.stringify([{ name: 'bank' }, { name: 'my "odd" one' }]))
else {
  log({ args })
  const out = o => process.stdout.write(JSON.stringify(o) + '\\n')
  require('node:readline').createInterface({ input: process.stdin }).on('line', l => {
    const m = JSON.parse(l); log(m)
    if (m.id == null) return
    const result = { 'thread/start': { thread: { id: 'T' } }, 'mcpServerStatus/list': { data: mode.servers } }[m.method] || {}
    out({ id: m.id, result })
    if (m.method !== 'turn/start') return
    if (mode.ask) return out({ id: 99, method: 'item/commandExecution/requestApproval', params: {} })
    out({ method: 'item/completed', params: { threadId: 'T', item: { type: 'agentMessage', text: JSON.stringify({ transcript: mode.text }) } } })
    out({ method: 'turn/completed', params: { threadId: 'T', turn: { status: mode.status || 'completed', error: { message: 'usage limit reached' } } } })
  })
}
`, { mode: 0o700 })
  const { transcribe } = await import('../server/transcribe.js')
  const entries = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  const off = [{ name: 'bank', tools: {} }]

  setMode({ servers: off, text: ' Salut, ça va ? ' })
  assert.equal(await transcribe('/x/note.ogg', { model: 'text-only', contactLang: 'French' }), 'Salut, ça va ?')
  const [{ args }, ...calls] = entries()
  assert.ok(args.includes('mcp_servers={"bank"={enabled=false},"my \\"odd\\" one"={enabled=false}}'))
  assert.ok(args.includes('features.shell_tool=false'))
  const start = calls.find(c => c.method === 'thread/start').params
  assert.deepEqual([start.model, start.ephemeral, start.sandbox, start.approvalPolicy], ['listener', true, 'read-only', 'never'])
  const turn = calls.find(c => c.method === 'turn/start').params
  assert.deepEqual(turn.input[1], { type: 'localAudio', path: '/x/note.ogg' })
  assert.doesNotMatch(turn.input[0].text, /Darija/)

  for (const servers of [[{ name: 'bank', tools: { pay: {} } }], [{ name: 'unexpected', tools: {} }]]) {
    fs.rmSync(log)
    setMode({ servers, text: 'x' })
    await assert.rejects(transcribe('/x/note.ogg'), /nothing was sent/)
    assert.equal(entries().some(c => c.method === 'turn/start'), false, 'no audio may be sent')
  }

  setMode({ servers: off, text: '' })
  await assert.rejects(transcribe('/x/note.ogg'), /No speech/)
  setMode({ servers: off, text: 'x', status: 'failed' })
  await assert.rejects(transcribe('/x/note.ogg'), /usage limit/)
  setMode({ servers: off, ask: true })
  await assert.rejects(transcribe('/x/note.ogg'), /permission/)
})
