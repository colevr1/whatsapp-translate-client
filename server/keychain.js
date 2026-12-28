// The OpenAI API key lives in the macOS Keychain, never in the app's own files.
import { execFile, spawn } from 'node:child_process'

const SERVICE = process.env.WA_KEYCHAIN_SERVICE || 'WhatsApp Translate OpenAI API key'
const ACCOUNT = 'openai'
const SECURITY = '/usr/bin/security'
const NOT_FOUND = 44

function readStored() {
  return new Promise((resolve, reject) => {
    execFile(SECURITY, ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], (err, stdout) => {
      if (!err) return resolve(stdout.trim() || null)
      if (err.code === NOT_FOUND) return resolve(null)
      reject(new Error('Couldn’t read the API key from your Keychain. Unlock it and try again.'))
    })
  })
}

export async function readKey() {
  return process.env.OPENAI_API_KEY || readStored()
}

export function saveKey(key) {
  // also keeps anything but a key out of the command below
  if (!/^sk-[\w-]{16,400}$/.test(key)) return Promise.reject(new Error('That doesn’t look like an OpenAI API key. It should start with sk-'))
  return new Promise((resolve, reject) => {
    // over stdin, because command arguments are visible to other programs
    const p = spawn(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] })
    p.on('error', reject)
    p.on('close', async () => {
      // `security -i` doesn't report failures reliably, so check
      const saved = await readStored().catch(() => null)
      if (saved === key) resolve()
      else reject(new Error('Couldn’t save the API key in your Keychain'))
    })
    p.stdin.end(`add-generic-password -U -s "${SERVICE}" -a "${ACCOUNT}" -w "${key}"\n`)
  })
}

export function deleteKey() {
  return new Promise((resolve, reject) => {
    execFile(SECURITY, ['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT], err => {
      if (!err || err.code === NOT_FOUND) resolve()
      else reject(new Error('Couldn’t remove the API key from your Keychain'))
    })
  })
}
