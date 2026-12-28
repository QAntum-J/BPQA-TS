import type { Element } from '@xmldom/xmldom'
import { ancestor, attr, changeTag, children, DI, id, is, kind, type Graph } from './xml-processing.ts'

/** Identify a frontend or backend from its pool or process name and ID. */
function matchesRole(pool: Element, process: Element | undefined, side: 'front' | 'back') {
  const pattern = new RegExp('(?:^|[^a-z])(?:' + side + '[ _-]*end|' + side[0] + 'e)(?:[^a-z]|$)', 'i')
  return [pool, process].some(
    (element) =>
      element &&
      [id(element), attr(element, 'name')].some((value) =>
        pattern.test(value.replace(/([a-z])([A-Z])/g, '$1 $2')),
      ),
  )
}

/** Create elements using an existing namespace and unique temporary IDs when needed. */
function createElementFactory(graph: Graph) {
  const usedIds = new Set(graph.nodes().map(id))
  let nextId = 0

  return (template: Element, tag: string, attributes: Record<string, string> = {}, withId = false) => {
    const qualifiedName = template.prefix ? template.prefix + ':' + tag : tag
    const element = graph.doc.createElementNS(template.namespaceURI!, qualifiedName)

    if (withId) {
      let temporaryId: string
      do temporaryId = '__start_' + ++nextId
      while (usedIds.has(temporaryId))
      usedIds.add(temporaryId)
      element.setAttribute('id', temporaryId)
    }

    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    return element
  }
}

/** Update diagram shapes and message routing using the existing diagram namespaces. */
function updateDiagramRouting(
  graph: Graph,
  flow: Element,
  pool: Element,
  event: Element,
  firstTask?: Element,
  localFlow?: Element,
  makeElement = createElementFactory(graph),
) {
  const diagramElements = graph.nodes().filter((element) => element.namespaceURI === DI)
  const shapes = diagramElements.filter((element) => kind(element) === 'BPMNShape')

  /** Find the bounds of a diagram shape. */
  function getBounds(shape: Element) {
    return children(shape).find((element) => kind(element) === 'Bounds')!
  }

  /** Read a shape's numeric position and size. */
  function getPosition(bounds: Element) {
    return {
      x: +attr(bounds, 'x'),
      y: +attr(bounds, 'y'),
      width: +attr(bounds, 'width'),
      height: +attr(bounds, 'height'),
    }
  }

  /** Format diagram coordinates for XML attributes. */
  function point(x: number, y: number) {
    return { x: String(x), y: String(y) }
  }

  const changes: (() => void)[] = []
  for (const plane of diagramElements.filter((element) => kind(element) === 'BPMNPlane')) {
    const planeShapes = shapes.filter((shape) => shape.parentNode === plane)

    /** Find the shape for an element in the current plane. */
    function findShape(element: Element) {
      return planeShapes.find((shape) => attr(shape, 'bpmnElement') === id(element))
    }

    const edge = children(plane).find(
      (element) => kind(element) === 'BPMNEdge' && attr(element, 'bpmnElement') === id(flow),
    )
    const referenceShape = findShape(firstTask ?? event)
    if (!referenceShape && !edge) continue
    if (!referenceShape || !getBounds(referenceShape)) return false

    const position = getPosition(getBounds(referenceShape))
    let x = position.x + position.width / 2
    let y = position.y + position.height / 2
    let newShape: Element | undefined
    const points = edge ? children(edge).filter((element) => kind(element) === 'waypoint') : []
    if (edge && points.length < 2) return false

    if (firstTask && localFlow) {
      const poolShape = findShape(pool)
      const poolBounds = poolShape && getBounds(poolShape) ? getPosition(getBounds(poolShape)) : undefined
      const occupied = planeShapes
        .filter((shape) => getBounds(shape) && shape !== poolShape && shape !== referenceShape)
        .map((shape) => getPosition(getBounds(shape)))
      const candidates = [
        [-1, 0],
        [0, -1],
        [0, 1],
        [1, 0],
      ]
      const direction = candidates.find(([dx, dy]) => {
        const candidateX = x + dx * (position.width / 2 + 68)
        const candidateY = y + dy * (position.height / 2 + 68)
        if (
          poolBounds &&
          (candidateX < poolBounds.x + 54 ||
            candidateY < poolBounds.y + 22 ||
            candidateX > poolBounds.x + poolBounds.width - 22 ||
            candidateY > poolBounds.y + poolBounds.height - 22)
        )
          return false

        return !occupied.some((other) => {
          const containsReference =
            other.x <= position.x &&
            other.y <= position.y &&
            other.x + other.width >= position.x + position.width &&
            other.y + other.height >= position.y + position.height

          if (containsReference)
            return (
              candidateX < other.x + 22 ||
              candidateX > other.x + other.width - 22 ||
              candidateY < other.y + 22 ||
              candidateY > other.y + other.height - 22
            )
          return (
            candidateX > other.x - 24 &&
            candidateX < other.x + other.width + 24 &&
            candidateY > other.y - 24 &&
            candidateY < other.y + other.height + 24
          )
        })
      })

      const template =
        points[0] ?? diagramElements.flatMap(children).find((element) => kind(element) === 'waypoint')
      if (!direction || !template) return false

      const [dx, dy] = direction
      const end = point(x + (dx * position.width) / 2, y + (dy * position.height) / 2)
      x += dx * (position.width / 2 + 68)
      y += dy * (position.height / 2 + 68)
      const eventShape = makeElement(referenceShape, 'BPMNShape', { bpmnElement: id(event) }, true)
      newShape = eventShape
      eventShape.appendChild(
        makeElement(getBounds(referenceShape), 'Bounds', { ...point(x - 18, y - 18), width: '36', height: '36' }),
      )
      const localEdge = makeElement(referenceShape, 'BPMNEdge', { bpmnElement: id(localFlow) }, true)
      localEdge.appendChild(makeElement(template, 'waypoint', point(x - dx * 18, y - dy * 18)))
      localEdge.appendChild(makeElement(template, 'waypoint', end))
      changes.push(() => {
        plane.appendChild(eventShape)
        plane.appendChild(localEdge)
      })
    }

    if (edge) {
      const previous = points.at(-2)!
      const last = points.at(-1)!
      const dx = +attr(previous, 'x') - x
      const dy = +attr(previous, 'y') - y
      const length = Math.hypot(dx, dy) || 1
      changes.push(() => {
        if (edge.hasAttribute('targetElement'))
          edge.setAttribute('targetElement', id(newShape ?? referenceShape))
        last.setAttribute('x', String(x + (18 * dx) / length))
        last.setAttribute('y', String(y + (18 * dy) / length))
      })
    }
  }

  for (const change of changes) change()
  return true
}

/** Reuse or create a message start for an unambiguous backend entry. */
export function backendStart(
  graph: Graph,
  flow: Element,
  source: Element,
  target: Element,
  frontendPool: Element,
  backendPool: Element,
  warn: (message: string) => void,
) {
  const nodes = graph.nodes()

  /** Find a model element by its ID. */
  function findById(value: string) {
    return nodes.find((element) => value && id(element) === value)
  }

  const process = findById(attr(backendPool, 'processRef'))
  if (
    !process ||
    !is(source, 'Activity') ||
    !matchesRole(frontendPool, ancestor(source, 'process'), 'front') ||
    !matchesRole(backendPool, process, 'back')
  )
    return target
  if (target !== backendPool && target.parentNode !== process) return target

  const localFlows = children(process).filter((element) => kind(element) === 'sequenceFlow' && element !== flow)

  /** Find local sequence flows leading to an element. */
  function incomingFlows(element: Element) {
    return localFlows.filter((sequence) => attr(sequence, 'targetRef') === id(element))
  }

  const startEvents = children(process).filter((element) => kind(element) === 'startEvent')

  /** Keep the original target when the backend entry is ambiguous. */
  function reviewEntry() {
    warn('Review ambiguous backend start; original entry retained')
    return target
  }

  let entry = target
  if (target === backendPool) {
    const choices = startEvents.length
      ? startEvents
      : children(process).filter(
          (element) =>
            is(element, 'FlowNode') && kind(element) !== 'boundaryEvent' && !incomingFlows(element).length,
        )
    if (choices.length !== 1) return reviewEntry()
    entry = choices[0]
  }

  if (is(entry, 'Task') && incomingFlows(entry).length) {
    const before = incomingFlows(entry)
    const previous = findById(attr(before[0], 'sourceRef'))
    // An ordinary downstream task or wait receives a message during a running process.
    if (
      before.length !== 1 ||
      !previous ||
      kind(previous) !== 'startEvent' ||
      kind(entry) === 'receiveTask'
    )
      return target
    if (localFlows.filter((element) => attr(element, 'sourceRef') === id(previous)).length !== 1)
      return reviewEntry()
    entry = previous
  }

  if (incomingFlows(entry).length) return target
  if (!is(entry, 'Task') && !['startEvent', 'intermediateCatchEvent'].includes(kind(entry)))
    return target
  if (kind(entry) !== 'startEvent' && startEvents.length) return reviewEntry()
  if (
    nodes.some(
      (element) =>
        element !== flow &&
        (kind(element) === 'messageFlow' ||
          (kind(element) === 'sequenceFlow' && element.parentNode !== process)) &&
        [id(entry), id(target)].includes(attr(element, 'targetRef')),
    )
  )
    return reviewEntry()

  const eventDefinitions = children(entry).filter(
    (element) => is(element, 'EventDefinition') || kind(element) === 'eventDefinitionRef',
  )
  if (
    eventDefinitions.length > 1 ||
    (eventDefinitions.length && kind(eventDefinitions[0]) !== 'messageEventDefinition')
  )
    return reviewEntry()

  const messageReferences = new Set(
    [
      attr(flow, 'messageRef'),
      attr(source, 'messageRef'),
      attr(entry, 'messageRef'),
      eventDefinitions[0] && attr(eventDefinitions[0], 'messageRef'),
    ].filter(Boolean),
  )
  if (messageReferences.size > 1) return reviewEntry()

  const makeElement = createElementFactory(graph)
  let start = entry
  if (kind(entry) === 'intermediateCatchEvent' || kind(entry) === 'receiveTask') {
    // Replace a pure initial wait, never erase task implementation or additional behavior.
    if (
      children(entry).some(
        (child) =>
          !['documentation', 'incoming', 'outgoing', 'messageEventDefinition'].includes(kind(child)),
      ) ||
      Array.from(entry.attributes).some(
        (attribute) => !['id', 'name', 'messageRef', 'instantiate'].includes(attribute.name),
      ) ||
      nodes.some((element) => attr(element, 'attachedToRef') === id(entry))
    )
      return reviewEntry()

    if (kind(entry) === 'receiveTask') {
      for (const shape of nodes.filter(
        (element) => kind(element) === 'BPMNShape' && attr(element, 'bpmnElement') === id(entry),
      )) {
        const bounds = children(shape).find((element) => kind(element) === 'Bounds')
        if (bounds) {
          bounds.setAttribute('x', String(+attr(bounds, 'x') + +attr(bounds, 'width') / 2 - 18))
          bounds.setAttribute('y', String(+attr(bounds, 'y') + +attr(bounds, 'height') / 2 - 18))
          bounds.setAttribute('width', '36')
          bounds.setAttribute('height', '36')
          const centerX = +attr(bounds, 'x') + 18
          const centerY = +attr(bounds, 'y') + 18
          const outgoing = localFlows.filter((sequence) => attr(sequence, 'sourceRef') === id(entry)).map(id)
          for (const edge of nodes.filter(
            (element) =>
              element.parentNode === shape.parentNode &&
              kind(element) === 'BPMNEdge' &&
              outgoing.includes(attr(element, 'bpmnElement')),
          )) {
            const [begin, next] = children(edge).filter((child) => kind(child) === 'waypoint')
            if (!next) continue

            const dx = +attr(next, 'x') - centerX
            const dy = +attr(next, 'y') - centerY
            const length = Math.hypot(dx, dy) || 1
            begin.setAttribute('x', String(centerX + (18 * dx) / length))
            begin.setAttribute('y', String(centerY + (18 * dy) / length))
          }
        }
      }
    }

    start = changeTag(entry, 'startEvent')
    start.removeAttribute('messageRef')
    start.removeAttribute('instantiate')
    if (!updateDiagramRouting(graph, flow, backendPool, start)) warn('Review event docking')
  } else if (is(entry, 'Task')) {
    if (
      children(process).some(
        (element) =>
          is(element, 'FlowNode') &&
          element !== entry &&
          kind(element) !== 'boundaryEvent' &&
          !incomingFlows(element).length,
      )
    )
      return reviewEntry()

    start = makeElement(process, 'startEvent', {}, true)
    const connection = makeElement(
      process,
      'sequenceFlow',
      { sourceRef: id(start), targetRef: id(entry) },
      true,
    )
    if (!updateDiagramRouting(graph, flow, backendPool, start, entry, connection, makeElement))
      return reviewEntry()

    process.insertBefore(start, entry)
    process.insertBefore(connection, entry)
    const outgoingReference = makeElement(process, 'outgoing')
    const incomingReference = makeElement(process, 'incoming')
    outgoingReference.textContent = incomingReference.textContent = id(connection)
    start.appendChild(outgoingReference)
    entry.insertBefore(
      incomingReference,
      children(entry).find(
        (child) =>
          ![
            'documentation',
            'extensionElements',
            'auditing',
            'monitoring',
            'categoryValueRef',
            'incoming',
          ].includes(kind(child)),
      ) ?? null,
    )

    for (const reference of nodes.filter(
      (element) => kind(element) === 'flowNodeRef' && element.textContent?.trim() === id(entry),
    )) {
      const copy = reference.cloneNode(false)
      copy.textContent = id(start)
      reference.parentNode!.insertBefore(copy, reference)
    }
  } else if (entry !== target && !updateDiagramRouting(graph, flow, backendPool, entry)) {
    return reviewEntry()
  }

  let definition = eventDefinitions[0]
  if (!definition) {
    definition = createElementFactory(graph)(process, 'messageEventDefinition', {}, true)
    start.appendChild(definition)
  }
  if (messageReferences.size && !attr(definition, 'messageRef'))
    definition.setAttribute('messageRef', [...messageReferences][0])

  if (kind(flow) === 'messageFlow') {
    for (const node of nodes) {
      if (['incoming', 'outgoing'].includes(kind(node)) && node.textContent?.trim() === id(flow))
        node.parentNode?.removeChild(node)
    }
  }

  flow.setAttribute('targetRef', id(start))
  return start
}
