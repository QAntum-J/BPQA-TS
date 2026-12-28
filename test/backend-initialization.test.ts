import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseBpmn } from '../src/parser.ts'
import { attr, BPMN, children, id, kind, read } from '../src/xml-processing.ts'
const demo = await readFile(new URL('../examples/payment.bpmn', import.meta.url), 'utf8')
function model(body: string, target = 't') {
  return `<definitions xmlns="${BPMN}" targetNamespace="urn:demo">
 <message id="m" name="Order request"/>
 <collaboration id="c">
 <participant id="front" name="Front End" processRef="p"/>
 <participant id="back" name="Back-End" processRef="q"/>
 <messageFlow id="link" sourceRef="submit" targetRef="${target}" messageRef="m"/>
 </collaboration>
 <process id="p"><task id="submit" name="Enter order"/></process>
 <process id="q">${body}</process>
 </definitions>`
}
const first = '<serviceTask id="t" name="Validate order"/>'
const previous = '<sequenceFlow id="s" sourceRef="begin" targetRef="t"/>'
const end = '<endEvent id="end"/><sequenceFlow id="next" sourceRef="t" targetRef="end"/>'
function inspect(xml: string) {
  const nodes = read(xml).nodes()
  const byKind = (k: string) => nodes.filter((e) => kind(e) === k)
  const link = byKind('messageFlow')[0]
  const target = nodes.find((e) => id(e) === attr(link, 'targetRef'))!
  return { byKind, link, target }
}
test('only task labels change, even on replay of old non-task decisions', async () => {
  const r = await parseBpmn(demo, async () => [
    { id: 'Activity_1', name: 'Enter invoice data' },
    { id: 'F1', name: 'New label' },
    { id: 'F7', name: 'Replace existing label' },
    { id: 'E1', name: 'New end' },
  ])
  const { byKind, link } = inspect(r.xml)
  assert.ok(byKind('sequenceFlow').every((e) => !e.hasAttribute('name')))
  assert.equal(attr(link, 'name'), 'Payment request')
  assert.equal(attr(byKind('userTask')[0], 'name'), 'Enter invoice data')
  assert.equal(attr(byKind('endEvent')[0], 'name'), 'Request submitted')
  assert.ok(byKind('process').every((e) => !e.hasAttribute('name')))
  assert.doesNotMatch(r.xml, /→/)
})
test('unlabeled message to first backend task gets one message start and a local sequence', async () => {
  const r = await parseBpmn(model(first + end))
  const { byKind, link, target } = inspect(r.xml)
  assert.equal(kind(target), 'startEvent')
  assert.equal(byKind('startEvent').length, 1)
  assert.equal(byKind('serviceTask').length, 1)
  assert.equal(byKind('sequenceFlow').length, 2)
  const local = byKind('sequenceFlow').find((e) => attr(e, 'sourceRef') === id(target))!
  assert.equal(attr(local, 'targetRef'), id(byKind('serviceTask')[0]))
  assert.equal(children(byKind('serviceTask')[0])[0].textContent, id(local))
  assert.equal(attr(byKind('messageEventDefinition')[0], 'messageRef'), attr(link, 'messageRef'))
  assert.ok([target, link, local].every((e) => !e.hasAttribute('name')))
  assert.equal((await parseBpmn(r.xml)).xml, r.xml)
})
test('reuse a plain start for requests to the start, its first task or the pool', async () => {
  for (const dest of ['begin', 't', 'back']) {
    const { xml } = await parseBpmn(model('<startEvent id="begin"/>' + first + previous, dest))
    const { byKind, target } = inspect(xml)
    assert.equal(kind(target), 'startEvent')
    assert.equal(byKind('startEvent').length, 1)
    assert.equal(byKind('messageEventDefinition').length, 1)
    assert.equal(byKind('sequenceFlow').length, 1)
    assert.equal((await parseBpmn(xml)).xml, xml)
  }
})
test('entry waits become a message start instead of waiting twice', async () => {
  for (const initial of [
    '<intermediateCatchEvent id="t"><messageEventDefinition messageRef="m"/></intermediateCatchEvent>',
    '<receiveTask id="t" messageRef="m"/>',
  ]) {
    const r = await parseBpmn(model(initial + end))
    const { target, byKind } = inspect(r.xml)
    assert.equal(kind(target), 'startEvent')
    assert.equal(byKind('messageEventDefinition').length, 1)
    assert.equal(attr(byKind('sequenceFlow')[0], 'sourceRef'), id(target))
    assert.equal((await parseBpmn(r.xml)).xml, r.xml)
  }
})
test('a later message, reverse call and a timer do not become a backend start', async () => {
  const later = await parseBpmn(
    model(
      '<startEvent id="start"/><task id="begin" name="Prepare data"/><sequenceFlow id="prev" sourceRef="start" targetRef="begin"/>' +
        first +
        previous,
    ),
  )
  assert.equal(kind(inspect(later.xml).target), 'serviceTask')
  assert.equal(inspect(later.xml).byKind('messageEventDefinition').length, 0)
  const reverse = await parseBpmn(
    model(first).replace('Front End', 'Backend').replace('Back-End', 'Frontend'),
  )
  assert.equal(inspect(reverse.xml).byKind('startEvent').length, 0)
  const timer = await parseBpmn(model('<startEvent id="t"><timerEventDefinition/></startEvent>' + end))
  assert.equal(inspect(timer.xml).byKind('messageEventDefinition').length, 0)
  assert.match(timer.xml, /timerEventDefinition/)
  assert.ok(timer.warnings.length > 0)
})
test('two possible backend entries stay unchanged and generate a review warning', async () => {
  const r = await parseBpmn(model(first + '<task id="u" name="Choose order"/>', 'back'))
  assert.equal(kind(inspect(r.xml).target), 'participant')
  assert.ok(r.warnings.some((w) => w.includes('ambiguous backend start')))
})
test('the inserted event and local flow have DI and the message points to the new event', async () => {
  const input = demo
    .split('\n')
    .filter(
      (line) =>
        !['<bpmn:startEvent id="S2"', '<bpmn:sequenceFlow id="F4"', 'id="s_S2"', 'id="edge4"'].some(
          (s) => line.includes(s),
        ),
    )
    .join('\n')
    .replace('targetRef="S2"', 'targetRef="Activity_3"')
    .replace('<bpmn:incoming>F4', '<bpmn:incoming>F7')
  const r = await parseBpmn(input)
  const { byKind, target, link } = inspect(r.xml)
  assert.equal(kind(target), 'startEvent')
  assert.equal(byKind('scriptTask').length, 1)
  const shape = byKind('BPMNShape').find((e) => attr(e, 'bpmnElement') === id(target))!
  const bounds = children(shape)[0]
  assert.equal(attr(bounds, 'width'), '36')
  const local = byKind('sequenceFlow').find((e) => attr(e, 'sourceRef') === id(target))!
  assert.ok(byKind('BPMNEdge').some((e) => attr(e, 'bpmnElement') === id(local)))
  const edge = byKind('BPMNEdge').find((e) => attr(e, 'bpmnElement') === id(link))!
  const last = children(edge).at(-1)!
  assert.ok(
    Math.abs(
      Math.hypot(
        +attr(last, 'x') - (+attr(bounds, 'x') + 18),
        +attr(last, 'y') - (+attr(bounds, 'y') + 18),
      ) - 18,
    ) < 0.001,
  )
  assert.equal((await parseBpmn(r.xml)).xml, r.xml)
})
