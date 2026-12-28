import { read, id, attr, kind, verify } from './xml-processing.ts'
import { snapshot, validateDecisions, type Snapshot } from './decisions.ts'
import { applyTasks, nameElements } from './normalization.ts'
import { checkPools } from './communication.ts'

/** Normalize a BPMN model using validated decisions and report its element changes. */
export async function parseBpmn(xml: string, decisionProvider?: (elements: Snapshot) => Promise<unknown>) {
  const graph = read(xml)
  const inputElements = snapshot(graph)
  const proposedDecisions = decisionProvider ? await decisionProvider(inputElements) : []
  const decisions = validateDecisions(proposedDecisions, inputElements)
  const originalElements = graph
    .nodes()
    .filter(id)
    .map((element) => ({
      oldId: id(element),
      oldName: attr(element, 'name'),
      oldType: kind(element),
    }))

  const warnings = new Set<string>()
  for (const element of graph.nodes()) {
    if (kind(element) === 'process' && ['true', '1'].includes(attr(element, 'isExecutable'))) {
      warnings.add(
        id(element) +
          ': executable model. Check deployment keys, external references and task implementation before deployment',
      )
    }
  }

  applyTasks(graph, decisions, warnings)
  checkPools(graph, warnings)
  const renamedIds = nameElements(graph, warnings)
  const normalizedXml = graph.serialize()
  await verify(normalizedXml)

  const elementsById = new Map(
    graph
      .nodes()
      .filter(id)
      .map((element) => [id(element), element]),
  )
  const elements = originalElements.map((original) => {
    const newId = renamedIds.get(original.oldId)!
    const element = elementsById.get(newId)!
    return { ...original, id: id(element), name: attr(element, 'name'), type: kind(element) }
  })

  return { xml: normalizedXml, decisions, elements, warnings: [...warnings] }
}
