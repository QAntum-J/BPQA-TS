import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom'
import { BpmnModdle } from 'bpmn-moddle'

export const BPMN = 'http://www.omg.org/spec/BPMN/20100524/MODEL'
export const DI = 'http://www.omg.org/spec/BPMN/20100524/DI'
const model = new BpmnModdle()

/** Read an attribute, returning an empty string when it is absent. */
export function attr(element: Element, key: string) {
  return element.getAttribute(key) ?? ''
}

/** Read an element's ID. */
export function id(element: Element) {
  return attr(element, 'id')
}

/** Read an element's local tag name. */
export function kind(element: Element) {
  return element.localName!
}

/** Return the direct child elements of an element. */
export function children(element: Element) {
  return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1)
}

/** Capitalize the first character of a string. */
export function upper(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** Look up the moddle descriptor for a supported BPMN or diagram element. */
export function descriptor(element: Element) {
  const typeName =
    element.namespaceURI === BPMN
      ? 'bpmn:' + upper(kind(element))
      : element.namespaceURI === DI
        ? 'bpmndi:' + kind(element)
        : ''
  if (!typeName) return

  try {
    return model.getType(typeName).$descriptor
  } catch {
    return
  }
}

/** Check whether an element has a given BPMN base type. */
export function is(element: Element, base: string) {
  return !!descriptor(element)?.allTypes.some((type) => type.name === 'bpmn:' + base)
}

/** Find the nearest BPMN ancestor with the requested tag name. */
export function ancestor(element: Element, type: string) {
  for (let parent = element.parentNode; parent && parent.nodeType === 1; parent = parent.parentNode) {
    if (parent.localName === type && parent.namespaceURI === BPMN) return parent as Element
  }
}

/** Replace an element's BPMN tag while retaining its attributes and children. */
export function changeTag(element: Element, name: string) {
  const qualifiedName = element.prefix ? element.prefix + ':' + name : name
  const replacement = element.ownerDocument!.createElementNS(BPMN, qualifiedName)

  for (const attribute of Array.from(element.attributes)) {
    replacement.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value)
  }
  while (element.firstChild) replacement.appendChild(element.firstChild)
  element.parentNode!.replaceChild(replacement, element)
  return replacement
}

/** Parse a BPMN document, validate IDs, and assign temporary IDs where needed. */
export function read(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('DTD and entity declarations are unsupported')

  const doc = new DOMParser({
    onError: (_, message) => {
      throw Error(message)
    },
  }).parseFromString(xml, 'application/xml')
  const root = doc.documentElement!

  if (root.namespaceURI !== BPMN || kind(root) !== 'definitions')
    throw Error('Expected BPMN 2.0 definitions')

  /** Return all elements in the document. */
  function all() {
    return Array.from(doc.getElementsByTagName('*'))
  }

  /** Return managed BPMN and diagram elements outside extension content. */
  function nodes() {
    return all().filter(
      (element) =>
        (element.namespaceURI === BPMN || element.namespaceURI === DI) &&
        !ancestor(element, 'extensionElements'),
    )
  }

  /** Serialize the current document. */
  function serialize() {
    return new XMLSerializer().serializeToString(doc)
  }

  const usedIds = new Set<string>()
  for (const element of nodes()) {
    if (id(element)) {
      if (usedIds.has(id(element))) throw Error('Duplicate ID: ' + id(element))
      usedIds.add(id(element))
    }
  }

  let nextId = 0
  for (const element of nodes()) {
    const properties = descriptor(element)?.propertiesByName
    if (
      id(element) ||
      !properties?.id ||
      !(
        properties.name ||
        is(element, 'Artifact') ||
        is(element, 'EventDefinition') ||
        is(element, 'DataAssociation') ||
        element.namespaceURI === DI
      )
    )
      continue

    let temporaryId: string
    do temporaryId = '__temp_' + ++nextId
    while (usedIds.has(temporaryId))
    element.setAttribute('id', temporaryId)
    usedIds.add(temporaryId)
  }

  return { doc, root, nodes, all, serialize }
}
export type Graph = ReturnType<typeof read>

/** Update known references in one pass and flag changed IDs in opaque content. */
export function updateReferences(graph: Graph, ids: Map<string, string>, warnings: Set<string>) {
  /** Rewrite each reference token using the original-to-new ID mapping. */
  function rewrite(value: string) {
    return value.replace(/\S+/g, (token) => ids.get(token) ?? token)
  }

  const managed = new Set(graph.nodes())
  const changedIds = new Set([...ids].filter(([oldId, newId]) => oldId !== newId).map(([oldId]) => oldId))

  /** Warn when custom content may contain a changed ID. */
  function checkOpaque(value: string) {
    for (const token of value.split(/[^\p{L}\p{N}_.-]+/u))
      if (changedIds.has(token)) warnings.add('Check custom expression or extension referencing ' + token)
  }

  for (const element of graph.all()) {
    if (!managed.has(element)) {
      for (const attribute of Array.from(element.attributes)) checkOpaque(attribute.value)
      if (!children(element).length) checkOpaque(element.textContent ?? '')
      continue
    }

    const properties = descriptor(element)?.propertiesByName
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.name === 'id') continue

      if (
        !attribute.namespaceURI &&
        (properties?.[attribute.name]?.isReference ||
          attribute.name === 'calledElement' ||
          /^(sourceRef|targetRef|bpmnElement|default|attachedToRef|processRef|messageRef)$/.test(
            attribute.name,
          ))
      ) {
        element.setAttribute(attribute.name, rewrite(attribute.value))
      } else if (attribute.namespaceURI) {
        checkOpaque(attribute.value)
      }
    }

    const parent = element.parentNode as Element
    if (
      parent?.nodeType === 1 &&
      descriptor(parent)?.propertiesByName[kind(element)]?.isReference &&
      !children(element).length
    )
      element.textContent = rewrite(element.textContent ?? '')
    else if (/script|expression|condition/i.test(kind(element))) checkOpaque(element.textContent ?? '')
  }

  for (const element of managed) {
    if (ids.has(id(element))) element.setAttribute('id', ids.get(id(element))!)
  }
}

/** Reject BPMN XML that produces moddle validation warnings. */
export async function verify(xml: string) {
  const { warnings } = await model.fromXML(xml, { lax: false })
  if (warnings.length) throw Error(warnings.map((warning) => warning.message).join('\n'))
}
