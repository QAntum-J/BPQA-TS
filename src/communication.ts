import { backendStart } from './backend-initialization.ts'
import type { Element } from '@xmldom/xmldom'
import { ancestor, attr, BPMN, changeTag, children, id, is, kind, type Graph } from './xml-processing.ts'

/** Check whether an element can send or receive a message. */
function isMessageEndpoint(element: Element, sending: boolean) {
  if (is(element, 'Activity') || kind(element) === 'participant') {
    return kind(element) !== (sending ? 'receiveTask' : 'sendTask')
  }

  return (
    (sending ? is(element, 'ThrowEvent') : is(element, 'CatchEvent')) &&
    children(element).some((child) => kind(child) === 'messageEventDefinition')
  )
}

/** Validate communication between pools and convert unambiguous cross-process flows. */
export function checkPools(graph: Graph, warnings: Set<string>) {
  const elements = graph.nodes()
  const elementsById = new Map(elements.filter(id).map((element) => [id(element), element]))
  const pools = elements.filter((element) => kind(element) === 'participant')

  /** Find the unique pool that owns an element. */
  function findPool(element: Element) {
    if (kind(element) === 'participant') return element

    const process = ancestor(element, 'process')
    const candidates = process && pools.filter((pool) => attr(pool, 'processRef') === id(process))
    if (candidates?.length === 1) return candidates[0]
  }

  /** Identify a flow by its source and target. */
  function flowKey(flow: Element) {
    return JSON.stringify([attr(flow, 'sourceRef'), attr(flow, 'targetRef')])
  }

  const linkedFlows = new Set<string>()
  const connectedEndpoints = new Set<string>()
  for (const flow of elements.filter((element) => kind(element) === 'messageFlow')) {
    linkedFlows.add(flowKey(flow))
  }

  for (const flow of elements.filter((element) => ['sequenceFlow', 'messageFlow'].includes(kind(element)))) {
    const source = elementsById.get(attr(flow, 'sourceRef'))
    let target = elementsById.get(attr(flow, 'targetRef'))

    /** Add a warning for the current flow. */
    function warn(message: string) {
      warnings.add(id(flow) + ': ' + message)
    }

    if (!source || !target) throw Error(id(flow) + ': missing endpoint')

    const sourcePool = findPool(source)
    const targetPool = findPool(target)
    const collaboration = sourcePool && ancestor(sourcePool, 'collaboration')
    const validPools =
      sourcePool &&
      targetPool &&
      sourcePool !== targetPool &&
      collaboration &&
      collaboration === ancestor(targetPool, 'collaboration')

    // A message flow cannot carry sequence conditions or be a default path.
    const unsafeSequence =
      kind(flow) === 'sequenceFlow' &&
      (children(flow).some((child) => kind(child) !== 'documentation') ||
        elements.some((element) => attr(element, 'default') === id(flow)) ||
        linkedFlows.has(flowKey(flow)) ||
        Array.from(flow.attributes).some(
          (attribute) => !['sourceRef', 'targetRef', 'id', 'name'].includes(attribute.name),
        ) ||
        [source, target].some((element) =>
          ['true', '1'].includes(attr(ancestor(element, 'process') ?? element, 'isExecutable')),
        ))

    if (
      validPools &&
      sourcePool &&
      targetPool &&
      !unsafeSequence &&
      (kind(flow) === 'sequenceFlow' || flow.parentNode === collaboration) &&
      isMessageEndpoint(source, true)
    ) {
      target = backendStart(graph, flow, source, target, sourcePool, targetPool, warn)
      elementsById.set(id(target), target)
    }

    const compatible = isMessageEndpoint(source, true) && isMessageEndpoint(target, false)
    if (kind(flow) === 'messageFlow') {
      if (!validPools || collaboration !== flow.parentNode || !compatible) {
        warn('Message flow requires compatible endpoints in distinct pools of its collaboration')
      } else {
        connectedEndpoints.add('out:' + id(source))
        connectedEndpoints.add('in:' + id(target))
      }
      continue
    }

    if (
      ancestor(source, 'process') === ancestor(target, 'process') &&
      kind(source) !== 'participant' &&
      kind(target) !== 'participant'
    ) {
      if (source.parentNode !== target.parentNode || source.parentNode !== flow.parentNode)
        warn('Sequence flow crosses a scope boundary')
      continue
    }

    if (!validPools || !compatible || unsafeSequence) {
      warn('Cross-process sequence flow needs manual review')
      continue
    }

    const message = changeTag(flow, 'messageFlow')
    const before = children(collaboration).find(
      (element) => !['documentation', 'extensionElements', 'participant', 'messageFlow'].includes(kind(element)),
    )
    const anchor = before ?? (collaboration.lastChild?.nodeType === 3 ? collaboration.lastChild : null)
    collaboration.insertBefore(graph.doc.createTextNode('\n    '), anchor)
    collaboration.insertBefore(message, anchor)

    for (const reference of elements) {
      if (
        reference.namespaceURI === BPMN &&
        ['incoming', 'outgoing'].includes(kind(reference)) &&
        reference.textContent?.trim() === id(message)
      )
        reference.parentNode!.removeChild(reference)
    }

    linkedFlows.add(flowKey(message))
    connectedEndpoints.add('out:' + id(source))
    connectedEndpoints.add('in:' + id(target))

    for (const [element, attribute, direction] of [
      [source, 'sourceRef', 'outgoing'],
      [target, 'targetRef', 'incoming'],
    ] as const) {
      if (kind(element) === 'participant' || is(element, 'Event')) continue
      if (
        !elements.some(
          (sequence) =>
            kind(sequence) === 'sequenceFlow' && sequence.parentNode && attr(sequence, attribute) === id(element),
        )
      )
        warn('Check local ' + direction + ' sequence for ' + id(element))
    }
  }

  for (const element of elements) {
    if (!findPool(element)) continue

    const messageEvent = children(element).some((child) => kind(child) === 'messageEventDefinition')
    const direction =
      kind(element) === 'sendTask' || (messageEvent && is(element, 'ThrowEvent'))
        ? 'out'
        : kind(element) === 'receiveTask' || (messageEvent && is(element, 'CatchEvent'))
          ? 'in'
          : undefined

    if (direction && !connectedEndpoints.has(direction + ':' + id(element)))
      warnings.add(id(element) + ': check missing ' + direction + ' message flow')
  }
}
