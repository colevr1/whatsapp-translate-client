import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('legacy defaults follow the catalog without losing manual choices or language settings', async t => {
  const dir = tempDir(t)
  process.env.WA_DATA_DIR = dir
  const fixture = new DatabaseSync(path.join(dir, 'whatsapp.db'))
  fixture.exec(`
    CREATE TABLE chat_settings (chat_id TEXT PRIMARY KEY, enabled INTEGER, model TEXT, origin_lang TEXT, dest_lang TEXT);
    INSERT INTO chat_settings VALUES ('first', 1, 'gpt-6-luna', 'Italian', 'Moroccan Darija');
    INSERT INTO chat_settings VALUES ('other', 0, 'custom', 'Spanish', 'French');
  `)
  fixture.close()
  const { db } = await import('../server/db.js')
  const store = await import('../server/store.js')
  assert.deepEqual(store.getChatSettings('first'), {
    enabled: true, model: null, originLang: 'Italian', destLang: 'Moroccan Darija'
  })
  assert.equal(store.getChatSettings('other').model, 'custom')
  assert.equal(store.getChatSettings('other').enabled, false)
  store.setChatSettings('first', { ...store.getChatSettings('first'), model: 'gpt-6-luna' })
  const arabic = 'Moroccan Darija'
  const latin = 'Moroccan Darija (Latin)'
  store.setChatSettings('first', { ...store.getChatSettings('first'), originLang: arabic, destLang: latin })
  assert.equal(store.getChatSettings('first').destLang, latin)
  store.saveTranslation('first', 'msg', arabic, 'سلام', 'test')
  store.saveTranslation('first', 'msg', latin, 'Salam', 'test')
  const row = { chat_id: 'first', id: 'msg', from_me: 1 }
  assert.equal(store.decorate(row, arabic).translation, 'سلام')
  assert.equal(store.decorate(row, latin).translation, 'Salam')
  db.close()
  const { db: reopened } = await import('../server/db.js?reopened')
  assert.equal(reopened.prepare("SELECT model FROM chat_settings WHERE chat_id='first'").get().model, 'gpt-6-luna')
  reopened.close()
})

test('coalesces discovery, refreshes the catalog and translates Darija through the selected CLI', async t => {
  const dir = tempDir(t)
  process.env.CODEX_BIN = path.join(dir, 'codex')
  delete process.env.TRANSLATE_MODEL
  const catalog = path.join(dir, 'catalog.json')
  const calls = path.join(dir, 'calls')
  const setModels = slug => fs.writeFileSync(catalog, JSON.stringify({ models: [
    { slug: 'hidden', visibility: 'hide', priority: 0 },
    { slug: 'pinned', visibility: 'list', priority: 5 },
    { slug, visibility: 'list', priority: 1 }
  ] }))
  fs.writeFileSync(process.env.CODEX_BIN, `#!/bin/sh
case "$1" in
  --version) echo 'codex-cli 1.2.3' ;;
  debug) echo models >> "${calls}"; cat "${catalog}" ;;
  exec)
    while [ "$1" != -o ]; do shift; done
    cat > "${dir}/prompt"
    if grep -q 'in Latin script only' "${dir}/prompt"; then
      echo '{"translations":[{"id":"0","text":"Salam"}]}' > "$2"
    else
      echo '{"translations":[{"id":"0","text":"سلام"}]}' > "$2"
    fi ;;
esac
`, { mode: 0o700 })
  setModels('first')
  const { listModels, resolveModel, translate } = await import('../server/translate.js')
  const [first, automatic] = await Promise.all([listModels(), resolveModel(null)])
  assert.equal(automatic, 'first')
  assert.equal(first.version, '1.2.3')
  assert.equal(first.models.length, 2)
  assert.equal(fs.readFileSync(calls, 'utf8'), 'models\n')
  setModels('new')
  await listModels(true)
  assert.equal(await resolveModel('first'), 'new')
  assert.equal(await resolveModel('pinned'), 'pinned')
  assert.equal(await translate('Salam', { model: 'new', lang: 'Moroccan Darija', urgent: true }), 'سلام')
  const prompt = () => fs.readFileSync(path.join(dir, 'prompt'), 'utf8')
  assert.match(prompt(), /Moroccan Darija in Arabic script/)
  assert.doesNotMatch(prompt(), /return it unchanged/)
  assert.equal(await translate('سلام', { model: 'new', lang: 'Moroccan Darija (Latin)', urgent: true }), 'Salam')
  assert.match(prompt(), /Moroccan Darija in Latin script only/)
  assert.doesNotMatch(prompt(), /return it unchanged/)
})
