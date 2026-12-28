import { ancestor, attr, id, kind, is, descriptor, type Graph } from './xml-processing.ts'

export const taskTypes = [
  'userTask',
  'serviceTask',
  'scriptTask',
  'manualTask',
  'businessRuleTask',
  'sendTask',
  'receiveTask',
] as const
export type Decision = { id: string; name?: string; taskType?: (typeof taskTypes)[number] }


/** Summarize identifiable BPMN elements, their process, and their references. */
export function snapshot(graph: Graph) {
  const referenceAttributes = ['sourceRef', 'targetRef', 'processRef', 'messageRef', 'attachedToRef']

  return graph
    .nodes()
    .filter((element) => {
      return id(element) && descriptor(element)?.propertiesByName.name && !kind(element).startsWith('BPMN')
    })
    .map((element) => {
      const process = ancestor(element, 'process')
      const references: Record<string, string> = {}

      for (const attribute of referenceAttributes) {
        const value = attr(element, attribute)
        if (value) references[attribute] = value
      }

      return {
        id: id(element),
        type: kind(element),
        name: attr(element, 'name'),
        ...(process ? { process: process.getAttribute('id') } : {}),
        ...references,
        ...(is(element, 'Task') ? { task: true } : {}),
      }
    })
}
export type Snapshot = ReturnType<typeof snapshot>

/** Validate unique element decisions and their proposed names and task types. */
export function validateDecisions(raw: unknown, elements: Snapshot): Decision[] {
  if (!Array.isArray(raw)) throw Error('Expected a decisions array')

  const allowedFields = ['id', 'name', 'taskType']
  const seen = new Set<string>()

  for (const decision of raw) {
    const element = elements.find((entry) => entry.id === decision?.id)
    const invalidDecision = () => Error('Invalid or duplicate decision for ' + String(decision?.id))

    if (!element || seen.has(decision.id)) throw invalidDecision()
    if (Object.keys(decision).some((field) => !allowedFields.includes(field))) throw invalidDecision()
    if (decision.name === undefined && decision.taskType === undefined) throw invalidDecision()

    if (decision.name !== undefined) {
      if (
        typeof decision.name !== 'string' ||
        !decision.name.trim() ||
        decision.name.length > 150 ||
        /[\x00-\x1f]/.test(decision.name)
      )
        throw invalidDecision()
    }

    if (decision.taskType !== undefined) {
      if (element.type !== 'task' || !taskTypes.includes(decision.taskType)) throw invalidDecision()
    }

    seen.add(decision.id)
  }

  return raw
}
