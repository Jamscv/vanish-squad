'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { attachUpstreamDiagnostics, packetReason } = require('./upstream-diagnostics')

test('logs upstream disconnect reason once when both disconnect and kick fire', () => {
  const upstream = new EventEmitter()
  const logs = []
  attachUpstreamDiagnostics(upstream, { playerName: 'Alex', log: (...entry) => logs.push(entry) })

  upstream.emit('disconnect', { message: 'Block' })
  upstream.emit('kick', { message: 'Block' })
  upstream.emit('close')

  assert.deepEqual(logs, [['warn', 'El servidor destino desconectó a Alex: Block']])
})

test('distinguishes a transport close without a disconnect packet', () => {
  const upstream = new EventEmitter()
  const logs = []
  attachUpstreamDiagnostics(upstream, { playerName: 'Alex', log: (...entry) => logs.push(entry) })
  upstream.emit('close')

  assert.deepEqual(logs, [['warn', 'El transporte upstream de Alex se cerró sin paquete disconnect del servidor']])
})

test('bounds and formats upstream error and disconnect messages', () => {
  assert.equal(packetReason({ message: '  Block  ' }), 'Block')
  assert.equal(packetReason({ message: 'x'.repeat(400) }).length, 300)

  const upstream = new EventEmitter()
  const logs = []
  attachUpstreamDiagnostics(upstream, { playerName: 'Alex', log: (...entry) => logs.push(entry) })
  upstream.emit('error', new Error('connection reset'))
  assert.deepEqual(logs, [['error', 'Error en conexión upstream de Alex: connection reset']])
})
