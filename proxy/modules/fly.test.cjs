'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { motionStep } = require('./fly')

test('Fly Motion applies independent horizontal, ascent, and descent speeds', () => {
  const start = { x: 1, y: 64, z: 2 }
  const common = { position: start, yaw: 0, moveVector: { x: 0, z: 1 }, hSpeed: 4 }
  const up = motionStep({ ...common, ascend: true, descend: false, ascendSpeed: 2, descendSpeed: 7 })
  const down = motionStep({ ...common, ascend: false, descend: true, ascendSpeed: 2, descendSpeed: 6 })
  assert.equal(up.z, 2.2)
  assert.equal(up.y, 64.1)
  assert.equal(down.z, 2.2)
  assert.equal(down.y, 63.7)
})

test('Fly Motion cancels opposite vertical inputs', () => {
  const next = motionStep({
    position: { x: 0, y: 64, z: 0 }, yaw: 0, moveVector: { x: 0, z: 0 },
    ascend: true, descend: true, hSpeed: 2, ascendSpeed: 10, descendSpeed: 10
  })
  assert.equal(next.y, 64)
})
