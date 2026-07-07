import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StubLLM, isGrounded, type ChatMessage } from './llm.ts'

test('StubLLM: empty message -> need_more', async () => {
  const r = await StubLLM.extract([{ role: 'user', text: '' }])
  assert.equal(r.status, 'need_more')
})

test('StubLLM: whitespace-only message -> need_more', async () => {
  const r = await StubLLM.extract([{ role: 'user', text: '   \n\t  ' }])
  assert.equal(r.status, 'need_more')
})

test('StubLLM: gibberish -> need_more (no ticket path reachable)', async () => {
  const r = await StubLLM.extract([{ role: 'user', text: 'asdkjhaskjdh qweqwe zzz' }])
  assert.equal(r.status, 'need_more')
})

test('StubLLM: description + scope + category keyword -> ready', async () => {
  const messages: ChatMessage[] = [
    { role: 'user', text: 'The printer on the 3rd floor is jammed, it affects our whole team' },
  ]
  const r = await StubLLM.extract(messages)
  assert.equal(r.status, 'ready')
  if (r.status !== 'ready') return
  assert.equal(r.fields.category, 'printer')
  assert.equal(r.fields.affectedScope, 'team')
  assert.match(r.fields.description, /printer/)
})

test('StubLLM: description + scope but no known category -> general', async () => {
  const messages: ChatMessage[] = [{ role: 'user', text: 'My monitor is broken, it only affects me' }]
  const r = await StubLLM.extract(messages)
  assert.equal(r.status, 'ready')
  if (r.status !== 'ready') return
  assert.equal(r.fields.category, 'general')
  assert.equal(r.fields.affectedScope, 'me')
})

test('StubLLM: scope + category keyword but too few words -> need_more (minimum content)', async () => {
  const r = await StubLLM.extract([{ role: 'user', text: 'network all' }])
  assert.equal(r.status, 'need_more')
})

test('StubLLM: text matching multiple categories -> asks a disambiguation question instead of guessing', async () => {
  const messages: ChatMessage[] = [
    { role: 'user', text: "The printer won't connect to the network, it affects the whole team" },
  ]
  const r = await StubLLM.extract(messages)
  assert.equal(r.status, 'need_more')
  if (r.status !== 'need_more') return
  assert.match(r.question, /printer/i)
  assert.match(r.question, /network/i)
})

test('StubLLM: ambiguous category resolves once the latest reply narrows it down', async () => {
  const turn1 = await StubLLM.extract([
    { role: 'user', text: "The printer won't connect to the network, it affects the whole team" },
  ])
  assert.equal(turn1.status, 'need_more')

  const history: ChatMessage[] = [
    { role: 'user', text: "The printer won't connect to the network, it affects the whole team" },
    { role: 'bot', text: turn1.status === 'need_more' ? turn1.question : '' },
    { role: 'user', text: "It's the network" },
  ]
  const turn2 = await StubLLM.extract(history)
  assert.equal(turn2.status, 'ready')
  if (turn2.status !== 'ready') return
  assert.equal(turn2.fields.category, 'network')
})

test('isGrounded: rejects thin content even when fields are technically grounded', () => {
  const fields = { category: 'network' as const, description: 'network all', affectedScope: 'all' as const }
  assert.equal(isGrounded(fields, 'network all'), false)
})

test('isGrounded: self-consistent with genuine StubLLM output', async () => {
  const text = 'The printer on the 3rd floor is jammed, it affects our whole team'
  const r = await StubLLM.extract([{ role: 'user', text }])
  assert.equal(r.status, 'ready')
  if (r.status !== 'ready') return
  assert.equal(isGrounded(r.fields, text), true)
})

test('isGrounded: rejects fabricated fields not present in the raw text', () => {
  const fabricated = { category: 'network' as const, description: 'the entire data center is on fire', affectedScope: 'all' as const }
  assert.equal(isGrounded(fabricated, 'hi'), false)
})

test('isGrounded: rejects a partially-fabricated description even with valid category/scope', () => {
  const raw = 'the wifi is down and it affects the whole team'
  const fabricated = { category: 'network' as const, description: 'unrelated made up description', affectedScope: 'team' as const }
  assert.equal(isGrounded(fabricated, raw), false)
})
