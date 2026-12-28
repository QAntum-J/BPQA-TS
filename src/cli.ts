import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { extract, apply } from './file-operations.ts'

/** Run the requested BPMN command and report its output and warnings. */
async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' } },
  })
  const [command, inputPath] = positionals
  let directory: string

  if (command === 'demo' && positionals.length === 1) {
    const sampleDecisions = JSON.parse(await readFile('examples/decisions.json', 'utf8'))
    directory = await extract('examples/payment.bpmn', values.out ?? 'output/demo', sampleDecisions)
  } else if (command === 'apply' && inputPath && positionals.length === 2 && !values.out) {
    directory = inputPath
  } else if ((command === 'extract' || command === 'parse') && inputPath && positionals.length === 2) {
    directory = await extract(inputPath, values.out)

    if (command === 'extract') {
      console.log(directory)
      return
    }
  } else {
    throw Error(
      'npm run extract -- file.bpmn [--out output/name] | npm run apply -- output/name | npm run parse -- file.bpmn | npm run demo',
    )
  }

  const { file, warnings } = await apply(directory)
  console.log(file)
  for (const warning of warnings) console.warn(warning)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
