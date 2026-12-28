// A private Codex app-server for one job (listening or speaking), with the user's own tools switched off.
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { codexBinary } from './codex.js'
import { WORK_DIR } from './translate.js'

// app-server has no --ignore-user-config, so it would load the user's own tools and servers.
// Chat messages are untrusted input and must not reach any of them: switch everything off here,
// and check it in open() before anything from a chat is sent.
const OFF = ['plugins', 'apps', 'hooks', 'memories', 'shell_tool', 'unified_exec', 'browser_use', 'browser_use_external',
  'in_app_browser', 'computer_use', 'image_generation', 'multi_agent', 'view_image', 'goals', 'skill_mcp_dependency_install',
  'tool_suggest'].flatMap(f => ['-c', `features.${f}=false`]).concat('-c', 'web_search="disabled"', '-c', 'notify=[]')

async function isolation(bin) {
  const { stdout } = await promisify(execFile)(bin, ['mcp', 'list', '--json', '-c', 'features.plugins=false', '-c', 'features.apps=false'],
    { cwd: WORK_DIR, timeout: 15000, maxBuffer: 16 * 1024 * 1024 })
  const names = JSON.parse(stdout).map(s => s.name)
  const servers = names.map(n => `${JSON.stringify(n)}={enabled=false}`).join(',')
  return { names: new Set(names), args: names.length ? [...OFF, '-c', `mcp_servers={${servers}}`] : OFF }
}

/**
 * Starts Codex and, unless `thread` is false, opens an empty, read-only thread.
 * `onEvent(method, params, fail)` gets Codex's notifications. `failed` rejects if anything goes wrong at any point.
 */
export async function openCodex({ model, thread: withThread = true, timeout, onEvent = () => {} }) {
  const bin = await codexBinary
  const { names, args } = await isolation(bin)
  const child = spawn(bin, ['app-server', '--stdio', ...args], {
    cwd: WORK_DIR,
    env: { ...process.env, OPENAI_API_KEY: undefined }, // this route is the ChatGPT sign-in, never the paid API
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const pending = new Map()
  let nextId = 0
  let buffer = ''
  let stderr = ''
  let fail
  const failed = new Promise((resolve, reject) => { fail = reject })
  failed.catch(() => {}) // callers may only look at it later
  const timer = setTimeout(() => fail(new Error('Codex took too long')), timeout)
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n')
  const call = (method, params) => Promise.race([failed, new Promise((resolve, reject) => {
    pending.set(++nextId, { resolve, reject })
    send({ id: nextId, method, params })
  })])
  const close = () => {
    clearTimeout(timer)
    fail(new Error('Stopped'))
    child.kill()
  }

  const receive = msg => {
    if (msg.method && msg.id != null) return fail(new Error('Codex asked for a permission it doesn’t need')) // never approve anything
    if (msg.method) return onEvent(msg.method, msg.params, fail)
    const p = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? p?.reject(new Error(msg.error.message)) : p?.resolve(msg.result)
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000) })
  child.on('close', code => fail(new Error(`Codex stopped (${code}): ${stderr.trim().split('\n').at(-1)}`)))
  child.stdout.setEncoding('utf8').on('data', d => {
    buffer += d
    const lines = buffer.split('\n')
    buffer = lines.pop()
    try { for (const line of lines) if (line.trim()) receive(JSON.parse(line)) } catch (err) { fail(err) }
  })

  try {
    await call('initialize', { clientInfo: { name: 'whatsapp-translate', version: '1' }, capabilities: { experimentalApi: true } })
    send({ method: 'initialized' })
    if (!withThread) return { call, failed, close }
    const { thread } = await call('thread/start', { model, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', cwd: WORK_DIR })
    const { data: servers } = await call('mcpServerStatus/list', { threadId: thread.id })
    if (servers.some(s => !names.has(s.name) || Object.keys(s.tools || {}).length)) {
      throw new Error('Stopped: Codex still had other tools connected, so nothing was sent')
    }
    return { call, failed, close, threadId: thread.id }
  } catch (err) {
    close()
    throw err
  }
}
