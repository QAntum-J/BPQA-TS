import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseBpmn } from '../src/parser.ts'
import { BPMN, read, attr, kind } from '../src/xml-processing.ts'
const demo = await readFile(new URL('../examples/payment.bpmn', import.meta.url), 'utf8')
const model = (body: string) =>
  `<definitions xmlns="${BPMN}" id="d" targetNamespace="urn:demo"><process id="p" name="Payments">${body}</process></definitions>`
const task = '<task id="a" name="Enter payment details"/>'

test('demo preserves local control flow, references and DI when fixing communication', async () => {
  const r = await parseBpmn(demo)
  assert.deepEqual(r.warnings, [])
  assert.match(r.xml, /<bpmn:userTask id="Task_EnterPaymentDetails"/)
  assert.match(r.xml, /<bpmn:serviceTask id="Task_CallPaymentService"/)
  assert.match(r.xml, /<bpmn:scriptTask id="Task_RunValidationScript"/)
  assert.match(r.xml, /processRef="Process_Frontend"/)
  assert.match(r.xml, /messageRef="Message_PaymentRequest"/)
  assert.match(r.xml, /bpmnElement="MessageFlow_PaymentRequest"/)
  assert.match(r.xml, /<bpmn:incoming>Flow_EnterPaymentDetailsToCallPaymentService</)
  assert.doesNotMatch(r.xml, />(F7|MessageFlow_PaymentRequest)</)
  const msg = read(r.xml)
    .nodes()
    .find((e) => kind(e) === 'messageFlow')!
  assert.equal(msg.parentNode?.localName, 'collaboration')
  assert.equal(attr(msg, 'sourceRef'), 'Task_CallPaymentService')
  assert.equal(attr(msg, 'targetRef'), 'StartEvent_PaymentRequestReceived')
  assert.deepEqual(r.xml.match(/<di:waypoint[^>]+>/g), demo.match(/<di:waypoint[^>]+>/g))
  assert.equal((await parseBpmn(r.xml)).xml, r.xml)
})
test('canonical id survives renaming and task classification, new collisions skip reserved IDs', async () => {
  const r = await parseBpmn(
    model(
      task +
        '<task id="Task_EnterPaymentDetails" name="Enter payment details"/><task name="Enter payment details"/>',
    ),
  )
  assert.match(r.xml, /Task_EnterPaymentDetails_2"/)
  assert.match(r.xml, /Task_EnterPaymentDetails_3"/)
  assert.equal(new Set(r.elements.map((e) => e.id)).size, r.elements.length)
  const changed = await parseBpmn(r.xml, async () => [
    { id: 'Task_EnterPaymentDetails', name: 'Provide transfer details' },
  ])
  assert.match(changed.xml, /id="Task_EnterPaymentDetails" name="Provide transfer details"/)
  assert.equal((await parseBpmn(changed.xml)).xml, changed.xml)
})
test('lane, default, boundary, nested event and extensions survive', async () => {
  const r = await parseBpmn(
    model(`<laneSet id="l"><lane id="l2" name="Retail"><flowNodeRef>a</flowNodeRef></lane></laneSet>
 <task id="a" name="Enter amount" default="f"><extensionElements><x:rule xmlns:x="urn:custom" ref="a">keep</x:rule></extensionElements></task>
 <boundaryEvent id="b" attachedToRef="a" name="Time expired"><timerEventDefinition/></boundaryEvent>
 <endEvent id="e"/><sequenceFlow id="f" sourceRef="a" targetRef="e"/>`),
  )
  assert.match(r.xml, /<flowNodeRef>Task_EnterAmount<\/flowNodeRef>/)
  assert.match(r.xml, /default="Flow_EnterAmountToPaymentsEnded"/)
  assert.match(r.xml, /attachedToRef="Task_EnterAmount"/)
  assert.match(r.xml, /ref="a">keep/)
  assert.ok(r.warnings.some((w) => w.includes('extension')))
})
test('local callActivity reference to process and data references', async () => {
  const r = await parseBpmn(
    model(
      '<dataObject id="o" name="Payment"/><dataObjectReference id="r" dataObjectRef="o"/><callActivity id="c" name="Check funds" calledElement="p2"/>',
    ).replace('</definitions>', '<process id="p2" name="Check funds"/></definitions>'),
  )
  assert.match(r.xml, /calledElement="Process_CheckFunds"/)
  assert.match(r.xml, /dataObjectRef="DataObject_Payment"/)
})
test('does not silently turn a conditional sequence into a message', async () => {
  const r = await parseBpmn(
    demo.replace(
      'targetRef="S2"/>',
      'targetRef="S2"><bpmn:conditionExpression>true</bpmn:conditionExpression></bpmn:sequenceFlow>',
    ),
  )
  assert.ok(r.warnings.some((w) => w.includes('Cross-process')))
  assert.match(r.xml, /<bpmn:conditionExpression>true</)
  assert.doesNotMatch(r.xml, /<bpmn:messageFlow /)
})
test('same-pool message and missing communication flagged', async () => {
  const r = await parseBpmn(
    demo
      .replace(
        '</bpmn:collaboration>',
        '<bpmn:messageFlow id="mf" sourceRef="Activity_1" targetRef="Activity_2"/></bpmn:collaboration>',
      )
      .replace('targetRef="S2"', 'targetRef="E1"'),
  )
  assert.ok(r.warnings.some((w) => w.includes('distinct pools')))
  assert.ok(r.warnings.some((w) => w.includes('missing in')))
})
test('task types, fallback and non-ASCII input', async () => {
  const r = await parseBpmn(
    model(
      '<task name="Send confirmation message"/><task name="Wait for payment response"/><task name="Manually check form"/><task name="Evaluate DMN"/><task id="xx" name="Wyślij przelew"/><task id="t"/><manualTask name="Enter amount"/>',
    ),
  )
  for (const tag of ['sendTask', 'receiveTask', 'manualTask', 'businessRuleTask'])
    assert.match(r.xml, new RegExp('<' + tag + ' '))
  assert.match(r.xml, /Task_WyslijPrzelew/)
  assert.match(r.xml, /<manualTask name="Enter amount"/)
  assert.ok(r.warnings.some((w) => w.includes('fallback name')))
  assert.equal((await parseBpmn(r.xml)).xml, r.xml)
})
test('duplicate IDs, unresolved endpoints, DTD and invalid decisions fail', async () => {
  for (const xml of [
    model(task + task),
    model('<sequenceFlow id="f" sourceRef="a" targetRef="b"/>'),
    '<!DOCTYPE a>' + model(task),
    model('<task id="a"><incoming>missing</incoming></task>'),
  ])
    await assert.rejects(parseBpmn(xml))
  for (const d of [
    [{ id: 'a', taskType: 'delete' }],
    [{ id: 'other', name: 'Name' }],
    [{ id: 'a', name: 'a', xml: 'bad' }],
    [
      { id: 'a', name: 'x' },
      { id: 'a', name: 'y' },
    ],
  ])
    await assert.rejects(parseBpmn(model(task), async () => d))
})
test('unnamed task recovers meaningful legacy ID and reuses the same ID across models', async () => {
  const a = await parseBpmn(model('<task id="Activity_EnterPaymentDetails"/>'))
  const b = await parseBpmn(model(task).replace('Payments', 'Onboarding'))
  assert.match(a.xml, /<userTask id="Task_EnterPaymentDetails" name="Enter Payment Details"/)
  assert.equal(
    a.elements.find((e) => e.type === 'userTask')!.id,
    b.elements.find((e) => e.type === 'userTask')!.id,
  )
})
test('converts an unambiguous flow to a black-box participant', async () => {
  const xml = `<definitions xmlns="${BPMN}" targetNamespace="urn:demo"><collaboration id="c">
 <participant id="front" name="Frontend" processRef="p"/><participant id="back" name="Backend"/></collaboration>
 <process id="p"><task id="a" name="Call payment service"/><sequenceFlow id="f" sourceRef="a" targetRef="back"/></process></definitions>`
  const r = await parseBpmn(xml)
  assert.match(r.xml, /<messageFlow [^>]+targetRef="Pool_Backend"/)
  assert.ok(r.warnings.some((w) => w.includes('local outgoing')))
})
test('executable process receives a review warning after specialization', async () => {
  const r = await parseBpmn(model(task).replace('<process ', '<process isExecutable="true" '))
  assert.match(r.xml, /<userTask id="Task_EnterPaymentDetails"/)
  assert.ok(r.warnings.some((w) => w.includes('deployment')))
})
