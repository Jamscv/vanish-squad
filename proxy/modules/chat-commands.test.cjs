'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')

delete process.env.VANISH_PROXY_COMMAND_INJECTION
const chatCommands = require('./chat-commands')

test('keeps the server available_commands packet untouched by default', () => {
  class Player extends EventEmitter {
    constructor () { super(); this.queued = [] }
    queue (name, params) { this.queued.push({ name, params }) }
  }

  const player = new Player()
  const params = {
    values_len: 0,
    enum_values: [],
    chained_subcommand_values: [],
    suffixes: [],
    enums: [],
    chained_subcommands: [],
    command_data: [],
    dynamic_enums: [],
    enum_constraints: []
  }
  const original = structuredClone(params)
  const des = { canceled: false }

  chatCommands.onPlayer(player, null, { get: () => false }, { warn: () => {}, error: () => {} })
  player.emit('clientbound', { name: 'available_commands', params }, des)

  assert.equal(des.canceled, false)
  assert.deepEqual(params, original)
  assert.deepEqual(player.queued, [])
})
