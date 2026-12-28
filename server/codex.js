import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Finder has a minimal PATH. Discover newer user-installed Codex versions
// in the background, without holding up the window or WhatsApp sync.
async function selectCodex() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN
  if (!process.resourcesPath) return 'codex'
  const bundled = path.join(process.resourcesPath, 'codex', process.arch, 'codex')
  const run = promisify(execFile)
  let shellPath = ''
  try {
    const { stdout } = await run(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "__P__%s__P__" "$PATH"'], { timeout: 3000 })
    shellPath = stdout.match(/__P__(.*)__P__/)?.[1] || ''
  } catch {}
  const dirs = [...shellPath.split(':'), path.join(os.homedir(), '.local/bin'),
    '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH || '').split(':')]
  process.env.PATH = [...new Set(dirs.filter(Boolean))].join(':')
  if (!fs.existsSync(bundled)) return 'codex'
  async function version(bin) {
    try {
      const { stdout } = await run(bin, ['--version'], { timeout: 3000 })
      return stdout.trim().match(/^codex-cli (\d+\.\d+\.\d+)$/)?.[1]
    } catch {}
  }
  const [installed, included] = await Promise.all([version('codex'), version(bundled)])
  return installed && (!included || installed.localeCompare(included, 'en', { numeric: true }) > 0) ? 'codex' : bundled
}

export const codexBinary = selectCodex()
