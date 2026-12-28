import type { Element } from '@xmldom/xmldom'
import {
  attr,
  ancestor,
  changeTag,
  children,
  descriptor,
  id,
  is,
  kind,
  upper,
  updateReferences,
  type Graph,
} from './xml-processing.ts'
import type { Decision } from './decisions.ts'

/** Turn camel case and separators into readable words. */
function words(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
}

/** Create a reusable ID suffix from a label. */
export function slug(value: string) {
  return value
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map(upper)
    .join('')
    .slice(0, 84)
}
/** Choose the canonical ID prefix for an element. */
function prefix(element: Element) {
  if (is(element, 'Task')) return 'Task'

  const aliases: Record<string, string> = {
    participant: 'Pool',
    sequenceFlow: 'Flow',
    BPMNShape: 'Shape',
    BPMNEdge: 'Edge',
    BPMNDiagram: 'Diagram',
    BPMNPlane: 'Plane',
    BPMNLabel: 'Label',
  }
  const elementKind = kind(element)
  return aliases[elementKind] ?? upper(elementKind)
}

/** Infer a task subtype from an action-oriented name. */
function guessTask(name: string) {
  if (/^(run|execute) (a |the )?(\w+ )*script\b/i.test(name)) return 'scriptTask'
  if (/^(evaluate|apply) .*\b(DMN|decision table)\b/i.test(name)) return 'businessRuleTask'
  if (/^(send|dispatch) (a |the )?.*\b(message|notification|request|response)\b/i.test(name))
    return 'sendTask'
  if (/^(receive|wait for) .*\b(message|request|response)\b/i.test(name)) return 'receiveTask'
  if (
    /^(call|invoke) .*\b(service|api|endpoint)\b|\b(GET|POST|PUT|PATCH|DELETE)\s+\/|service\s+(GET|POST|PUT|PATCH|DELETE)\b/i.test(
      name,
    )
  )
    return 'serviceTask'
  if (/^(enter|click|select|fill in|type|choose)\s/i.test(name)) return 'userTask'
  if (/^(manually |hand deliver |physically )/i.test(name)) return 'manualTask'
}


/** Apply task naming decisions and specialize generic tasks where possible. */
export function applyTasks(graph: Graph, decisions: Decision[], warnings: Set<string>) {
  for (const element of graph.nodes().filter(id)) {
    const decision = decisions.find((candidate) => candidate.id === id(element))

    if (decision?.name) {
      if (is(element, 'Task')) element.setAttribute('name', decision.name.trim())
      else warnings.add(id(element) + ': ignored non-task rename; retained original label')
    }

    if (is(element, 'Task') && !goodName(attr(element, 'name'))) {
      const match =
        /^(?:Activity|(?:User|Service|Send|Receive|Script|Manual|BusinessRule)?Task)_([A-Z][a-z]+(?:[A-Z][A-Za-z]*)+)(?:_\d+)?$/.exec(
          id(element),
        )
      if (match) element.setAttribute('name', words(match[1]))
    }

    if (kind(element) !== 'task') continue

    const taskType = decision?.taskType ?? guessTask(attr(element, 'name'))
    if (taskType) changeTag(element, taskType)
    else warnings.add(id(element) + ': review generic task type')
  }
}

/** Check whether a label is meaningful rather than a generic placeholder. */
function goodName(name: string) {
  return (
    /\p{L}/u.test(name) &&
    !/^(?:task|activity|gateway|flow|sequence flow|event|start event|end event|process|pool|participant|message|lane|untitled|unnamed|undefined|test|tbd)(?:[ _-]*\d+|_[a-z\d]+)?$/i.test(
      name,
    )
  )
}

/** Assign stable IDs and task names, then update references to renamed elements. */
export function nameElements(graph: Graph, warnings: Set<string>) {
  const elements = graph.nodes().filter(id)
  const elementsById = new Map(elements.map((element) => [id(element), element]))
  const names = new Map<Element, string>()
  const ids = new Map<string, string>()
  const takenIds = new Set<string>()

  /** Reserve a new ID and record its original ID. */
  function reserveId(element: Element, value: string) {
    takenIds.add(value)
    ids.set(id(element), value)
  }

  // Existing canonical IDs remain stable across edits, including a change of task subtype.
  for (const element of elements) {
    const elementId = id(element)
    const elementPrefix = prefix(element)
    const suffix = elementId.slice(elementPrefix.length + 1)

    if (
      elementId.startsWith(elementPrefix + '_') &&
      /^[A-Z][A-Za-z0-9]*(?:_\d+)?$/.test(suffix) &&
      !/^[A-Z][a-z0-9]*\d[a-z0-9]+$/.test(suffix) &&
      !/^(Task|Activity|Unknown|Test)\d*$/.test(suffix)
    )
      reserveId(element, elementId)
  }

  for (const element of elements) {
    const label = attr(element, 'name').trim()
    if (goodName(label)) names.set(element, label)
    else if (ids.has(id(element)) && descriptor(element)?.propertiesByName.name)
      names.set(element, words(id(element).slice(prefix(element).length + 1)))
  }

  /** Find the name of an element referenced by an attribute. */
  function relatedName(element: Element, attribute: string) {
    const related = elementsById.get(attr(element, attribute))
    return related ? names.get(related) : undefined
  }

  const participants = elements.filter((element) => kind(element) === 'participant')
  for (const participant of participants) {
    const process = elementsById.get(attr(participant, 'processRef'))
    if (process && names.has(participant) && !names.has(process))
      names.set(process, names.get(participant)!)
    if (process && names.has(process) && !names.has(participant))
      names.set(participant, names.get(process)!)
  }

  const firstProcess = elements.find((element) => kind(element) === 'process')
  const context =
    participants.map((participant) => names.get(participant)).filter(Boolean).join(' and ') ||
    (firstProcess && names.get(firstProcess)) ||
    'Business process'

  for (const element of elements) {
    if (
      names.has(element) ||
      !descriptor(element)?.propertiesByName.name ||
      ['sequenceFlow', 'messageFlow'].includes(kind(element))
    )
      continue

    const process = ancestor(element, 'process')
    const scope = process && names.get(process)
    const message = children(element)
      .map((child) => relatedName(child, 'messageRef'))
      .find(Boolean)
    const fallback: Record<string, string> = {
      definitions: context,
      collaboration: context,
      BPMNDiagram: context,
      startEvent: message ? message + ' received' : (scope || 'Process') + ' started',
      endEvent: message ? message + ' sent' : (scope || 'Process') + ' ended',
    }

    let label =
      fallback[kind(element)] ||
      relatedName(element, 'messageRef') ||
      relatedName(element, 'dataObjectRef') ||
      relatedName(element, 'dataStoreRef')

    if (!label) {
      label = [scope, words(upper(kind(element)))].filter(Boolean).join(' ')
      if (is(element, 'Task')) warnings.add(id(element) + ': review fallback name "' + label + '"')
    }
    names.set(element, label)
  }

  for (const element of elements) {
    if (names.has(element) || !['sequenceFlow', 'messageFlow'].includes(kind(element))) continue

    const source = relatedName(element, 'sourceRef')
    const target = relatedName(element, 'targetRef')
    const label =
      relatedName(element, 'messageRef') || (source && target ? source + ' → ' + target : 'Connection')
    names.set(element, label)
  }

  // Only task names are written to the diagram; other names are used to generate IDs.
  for (const [element, name] of names) {
    if (is(element, 'Task')) element.setAttribute('name', name)
  }

  for (const element of elements) {
    if (ids.has(id(element))) continue

    const parent = element.parentNode as Element
    const referencedElement = elementsById.get(attr(element, 'bpmnElement'))
    const contextName =
      names.get(element) ||
      (referencedElement && (ids.get(id(referencedElement)) || names.get(referencedElement))) ||
      children(element).find((child) => kind(child) === 'text')?.textContent ||
      (parent && (names.get(parent) || ids.get(id(parent)))) ||
      context
    const origin = elementsById.get(attr(element, 'sourceRef'))
    const destination = elementsById.get(attr(element, 'targetRef'))
    const route =
      origin && destination && kind(element) === 'sequenceFlow'
        ? [
            names.get(origin),
            'To',
            names.get(destination),
            names.get(element)?.includes('→') ? '' : names.get(element),
          ]
            .filter(Boolean)
            .join(' ')
        : contextName
    const base = slug(route)

    if (!base) warnings.add(id(element) + ': provide a Latin-script name for a reusable ID')

    const stem = prefix(element) + '_' + (base || 'Element')
    let value = stem
    let suffix = 2
    while (takenIds.has(value)) value = stem + '_' + suffix++
    reserveId(element, value)
  }

  updateReferences(graph, ids, warnings)
  return ids
}
