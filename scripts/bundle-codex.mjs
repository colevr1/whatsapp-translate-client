import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

function download(url, file) {
  return execFileSync('curl', ['-fsSL', '--retry', '2', ...(file ? ['-o', file] : []), url], { encoding: 'utf8' })
}

// Resolve stable once per build. Keep executables outside app.asar so Finder
// launches don't depend on Node, a shell profile or a separate CLI install.
export function bundleCodex(appPath, arch, cache) {
  const { tag_name: tag, assets } = JSON.parse(download('https://api.github.com/repos/openai/codex/releases/latest'))
  if (!/^rust-v\d+\.\d+\.\d+$/.test(tag)) throw new Error('Expected a stable Codex release')
  const dir = path.join(appPath, 'Contents', 'Resources', 'codex')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(cache, { recursive: true })
  for (const file of ['LICENSE', 'NOTICE']) {
    download(`https://raw.githubusercontent.com/openai/codex/${tag}/${file}`, path.join(dir, file))
  }
  for (const cpu of arch === 'universal' ? ['arm64', 'x64'] : [arch]) {
    const name = `codex-${cpu === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`
    const asset = assets.find(a => a.name === name + '.tar.gz')
    if (!asset?.digest?.startsWith('sha256:')) throw new Error(`Missing Codex checksum for ${cpu}`)
    const archive = path.join(cache, asset.name)
    const valid = () => fs.existsSync(archive) &&
      'sha256:' + createHash('sha256').update(fs.readFileSync(archive)).digest('hex') === asset.digest
    if (!valid()) download(asset.browser_download_url, archive)
    if (!valid()) throw new Error('Codex download failed verification')
    const destination = path.join(dir, cpu)
    fs.mkdirSync(destination)
    execFileSync('tar', ['-xzf', archive, '-C', destination, name])
    fs.renameSync(path.join(destination, name), path.join(destination, 'codex'))
    console.log(`Bundled Codex ${tag} (${cpu})`)
  }
}
