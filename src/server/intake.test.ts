import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assess } from './intake.ts'
import { prioritize, slaFor, assign } from './queue.ts'

test('assess: missing fields -> need_more (does not create)', () => {
  const r = assess({ category: 'printer' })
  assert.equal(r.status, 'need_more')
})

test('assess: empty/whitespace field does not count as filled', () => {
  const r = assess({ category: 'printer', description: '   ', affectedScope: 'me' })
  assert.equal(r.status, 'need_more')
})

test('assess: all fields present -> ready', () => {
  const r = assess({ category: 'printer', description: 'not working', affectedScope: 'me' })
  assert.equal(r.status, 'ready')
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
