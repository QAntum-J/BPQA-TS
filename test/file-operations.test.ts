import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, readdir, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { apply, extract } from '../src/file-operations.ts'

const decisions = '[{"id":"Activity_2","name":"Submit transfer","taskType":"serviceTask"}]\n'
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'bpqa files '))
  t.after(() => rm(root, { recursive: true, force: true }))
  const input = join(root, 'payment.bpmn')
  await copyFile(new URL('../examples/payment.bpmn', import.meta.url), input)
  const dir = join(root, 'output', 'payment')
  return { root, input, dir }
}
test('saved inputs work independently of original, replay is identical', async (t) => {
  const { input, dir } = await setup(t)
  await extract(input, dir)
  assert.equal(await readFile(join(dir, 'source.bpmn'), 'utf8'), await readFile(input, 'utf8'))
  await writeFile(join(dir, 'decisions.json'), decisions)
  const { file } = await apply(dir)
  const xml = await readFile(file, 'utf8')
  assert.match(xml, /Task_SubmitTransfer/)
  await rm(input)
  await rm(file)
  await apply(dir)
  assert.equal(await readFile(file, 'utf8'), xml)
  assert.deepEqual((await readdir(dir)).sort(), [
    'decisions.json',
    'elements.json',
    'normalized.bpmn',
    'source.bpmn',
  ])
})
test('re-extract preserves decisions and apply uses current edits', async (t) => {
  const { dir, input } = await setup(t)
  await extract(input, dir)
  const path = join(dir, 'decisions.json')
  await writeFile(path, decisions)
  await extract(input, dir)
  assert.equal(await readFile(path, 'utf8'), decisions)
  const { file } = await apply(dir)
  await writeFile(path, decisions.replace('Submit transfer', 'Send transfer instruction'))
  await apply(dir)
  assert.match(await readFile(file, 'utf8'), /Task_SendTransferInstruction/)
})
test('bad decisions or mismatched index or source preserve previous output', async (t) => {
  const { dir, input } = await setup(t)
  await extract(input, dir)
  const { file } = await apply(dir)
  const xml = await readFile(file, 'utf8')
  for (const [name, value] of [
    ['decisions.json', '[{"id":"wrong","name":"Override"}]'],
    ['elements.json', '{}'],
    ['source.bpmn', '<invalid/>'],
  ]) {
    const path = join(dir, name)
    const previous = await readFile(path, 'utf8')
    await writeFile(path, value)
    await assert.rejects(apply(dir))
    assert.equal(await readFile(file, 'utf8'), xml)
    await writeFile(path, previous)
  }
})
test('a different BPMN with identical filename gets a separate folder', async (t) => {
  const { root, dir, input } = await setup(t)
  const run = () => {
    const p = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'extract', input],
      { cwd: root, encoding: 'utf8' },
    )
    assert.equal(p.status, 0, p.stderr)
    return p.stdout.trim()
  }
  assert.equal(run(), dir)
  await writeFile(join(dir, 'decisions.json'), decisions)
  const original = await readFile(input, 'utf8')
  await writeFile(input, original.replace('Enter payment details', 'Enter invoice number'))
  const other = run()
  assert.notEqual(other, dir)
  assert.equal(run(), other)
  assert.equal(await readFile(join(dir, 'decisions.json'), 'utf8'), decisions)
  assert.equal(await readFile(join(dir, 'source.bpmn'), 'utf8'), original)
  assert.equal((await readFile(join(other, 'decisions.json'), 'utf8')).trim(), '[]')
  await assert.rejects(extract(input, dir), /Different source/)
})
