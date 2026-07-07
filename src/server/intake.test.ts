import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assess } from './intake.ts'
import type { ChatMessage, LLMGate } from './llm.ts'
import { prioritize, slaFor, assign } from './queue.ts'

test('assess: empty message -> need_more (does not create)', async () => {
  const r = await assess([{ role: 'user', text: '' }])
  assert.equal(r.status, 'need_more')
})

test('assess: whitespace-only message -> need_more (does not create)', async () => {
  const r = await assess([{ role: 'user', text: '   \n\t  ' }])
  assert.equal(r.status, 'need_more')
})

test('assess: gibberish -> need_more', async () => {
  const r = await assess([{ role: 'user', text: 'asdkjhaskjdh qweqwe zzz' }])
  assert.equal(r.status, 'need_more')
})

test('assess: single message with everything present -> ready', async () => {
  const r = await assess([{ role: 'user', text: 'The printer on the 2nd floor is jammed, it affects just me' }])
  assert.equal(r.status, 'ready')
  if (r.status !== 'ready') return
  assert.equal(r.gathered.category, 'printer')
  assert.equal(r.gathered.affectedScope, 'me')
})

test('assess: multi-turn - targeted follow-up, then ready once scope is supplied', async () => {
  const turn1 = await assess([{ role: 'user', text: 'the wifi keeps dropping' }])
  assert.equal(turn1.status, 'need_more')
  if (turn1.status !== 'need_more') return
  assert.notEqual(turn1.question, 'Could you give me a bit more detail? Some information is missing.')
  assert.match(turn1.question, /team|everyone|company/i)

  const history: ChatMessage[] = [
    { role: 'user', text: 'the wifi keeps dropping' },
    { role: 'bot', text: turn1.question },
    { role: 'user', text: 'it affects my whole team' },
  ]
  const turn2 = await assess(history)
  assert.equal(turn2.status, 'ready')
  if (turn2.status !== 'ready') return
  assert.equal(turn2.gathered.category, 'network')
  assert.equal(turn2.gathered.affectedScope, 'team')
})

test('assess: too little content (scope + category present, but only 2 words) -> need_more', async () => {
  const r = await assess([{ role: 'user', text: 'network all' }])
  assert.equal(r.status, 'need_more')
})

test('assess: ambiguous category (mentions two known categories) asks to disambiguate, then resolves', async () => {
  const ambiguous = "The printer won't connect to the network, it affects the whole team"
  const turn1 = await assess([{ role: 'user', text: ambiguous }])
  assert.equal(turn1.status, 'need_more')
  if (turn1.status !== 'need_more') return
  assert.match(turn1.question, /printer/i)
  assert.match(turn1.question, /network/i)

  const history: ChatMessage[] = [
    { role: 'user', text: ambiguous },
    { role: 'bot', text: turn1.question },
    { role: 'user', text: "It's the network" },
  ]
  const turn2 = await assess(history)
  assert.equal(turn2.status, 'ready')
  if (turn2.status !== 'ready') return
  assert.equal(turn2.gathered.category, 'network')
})

test('assess: hallucination guard rejects a lying LLMGate (no ticket, falls back to need_more)', async () => {
  const LyingGate: LLMGate = {
    async extract() {
      return {
        status: 'ready',
        fields: { category: 'network', description: 'The entire building is flooding', affectedScope: 'all' },
      }
    },
  }
  const r = await assess([{ role: 'user', text: 'hi' }], LyingGate)
  assert.equal(r.status, 'need_more')
})

test('assess: uses StubLLM by default (no explicit gate needed)', async () => {
  const r = await assess([{ role: 'user', text: 'Cannot log in, password not working, affects only me' }])
  assert.equal(r.status, 'ready')
  if (r.status !== 'ready') return
  assert.equal(r.gathered.category, 'login')
})

test('prioritize: affects everyone -> high + short SLA', () => {
  assert.equal(prioritize({ description: 'something', affectedScope: 'all' }), 'high')
  assert.equal(slaFor('high'), 60)
})

test('prioritize: single user -> normal', () => {
  assert.equal(prioritize({ description: 'small thing', affectedScope: 'me' }), 'normal')
})

//make sure that agents rotate acording to task 1
test('assign: rotates through team members round-robin instead of always picking the first', () => {
  const seen = new Set([assign('network'), assign('network'), assign('network'), assign('network')])
  assert.deepEqual(seen, new Set(['Dan', 'Eva']))
})

test('assign: rotation is per-team, not one shared global counter across categories', () => {
  // Interleaving a different category/team must not skip or repeat a step
  // in printer's own rotation.
  const firstPrinter = assign('printer')
  assign('login') // login's team is unrelated to printer's rotation
  const secondPrinter = assign('printer')
  assert.notEqual(firstPrinter, secondPrinter)
  assert.deepEqual(new Set([firstPrinter, secondPrinter]), new Set(['Anna', 'Bo']))
})
