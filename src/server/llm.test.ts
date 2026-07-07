import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StubLLM, isGrounded, type ChatMessage } from './llm.ts'

test('StubLLM: empty message -> need_more', async () => {
  const r = await StubLLM.extract([{ role: 'user', text: '' }])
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
