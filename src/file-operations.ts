import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, parse, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { read } from './xml-processing.ts'
import { snapshot } from './decisions.ts'
import { parseBpmn } from './parser.ts'

/** Build the source fingerprint and element index for a BPMN model. */
function createModelIndex(xml: string) {
  return {
    sourceSha256: createHash('sha256').update(xml, 'utf8').digest('hex'),
    elements: snapshot(read(xml)),
  }
}

/** Serialize JSON consistently for generated files. */
function serializeJson(value: unknown) {
  return JSON.stringify(value, null, 2) + '\n'
}

/** Read JSON, allowing an optional UTF-8 byte order mark. */
async function readJson(file: string) {
  const contents = await readFile(file, 'utf8')
  return JSON.parse(contents.replace(/^\uFEFF/, ''))
}

/** Create a file without replacing an existing one. */
async function initialize(file: string, contents: string) {
  try {
    await writeFile(file, contents, { flag: 'wx' })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')
      return
    throw error
  }
}

/** Extract a source and its index while preserving existing decisions for the same model. */
export async function extract(inputPath: string, outputDirectory?: string, seed: unknown = []) {
  const name = parse(inputPath).name
  if (!name || /^\.+$/.test(name)) throw Error('Expected a BPMN file name')

  const xml = await readFile(inputPath, 'utf8')
  const index = createModelIndex(xml)
  const defaultDirectory = resolve('output', name)
  let directory = outputDirectory ? resolve(outputDirectory) : defaultDirectory

  while (true) {
    if (resolve(inputPath) === join(directory, 'normalized.bpmn'))
      throw Error('Choose a different output directory to protect your original.')

    await mkdir(directory, { recursive: true })
    const sourceFile = join(directory, 'source.bpmn')
    await initialize(sourceFile, xml)
    if ((await readFile(sourceFile, 'utf8')) === xml) break

    if (outputDirectory || directory !== defaultDirectory)
      throw Error('Different source in ' + directory + '. Choose a new --out directory.')
    directory = defaultDirectory + '-' + index.sourceSha256.slice(0, 12)
  }

  const elementsFile = join(directory, 'elements.json')
  await initialize(elementsFile, serializeJson(index))
  if (!isDeepStrictEqual(await readJson(elementsFile), index))
    throw Error('elements.json differs from source.bpmn. Use a fresh --out directory.')

  await initialize(join(directory, 'decisions.json'), serializeJson(seed))
  return directory
}

/** Validate saved inputs and atomically write the normalized BPMN. */
export async function apply(directory: string) {
  const xml = await readFile(join(directory, 'source.bpmn'), 'utf8')
  const index = await readJson(join(directory, 'elements.json'))
  const decisions = await readJson(join(directory, 'decisions.json'))
  const digest = createHash('sha256').update(xml, 'utf8').digest('hex')

  if (index?.sourceSha256 !== digest) throw Error('Source changed. Extract the current BPMN again.')

  const result = await parseBpmn(xml, async (elements) => {
    if (!isDeepStrictEqual(index.elements, elements))
      throw Error('elements.json differs from source.bpmn. Extract a new copy.')
    return decisions
  })

  const file = join(directory, 'normalized.bpmn')
  const temporaryFile = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporaryFile, result.xml, { flag: 'wx' })
    await rename(temporaryFile, file)
  } finally {
    await rm(temporaryFile, { force: true })
  }

  return { file, warnings: result.warnings }
}
