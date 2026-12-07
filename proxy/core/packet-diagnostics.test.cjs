'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { instrumentRelayPlayer, instrumentUpstreamQueue } = require('./packet-diagnostics')

class FakeRelayPlayer extends EventEmitter {
  constructor (deserializer) {
    super()
    this.server = { deserializer }
    this.startRelaying = true
    this.status = 3
    this.sentRaw = []
    this.queued = []
  }

  readUpstream (packet) {
    const decoded = this.server.deserializer.parsePacketBuffer(packet)
    this.emit('clientbound', decoded.data, decoded)
    if (!decoded.canceled) this.queue(decoded.data.name, decoded.data.params)
  }

  readPacket (packet) {
    try {
      return this.server.deserializer.parsePacketBuffer(packet)
    } catch (error) {
      this.server.deserializer.dumpFailedBuffer(packet, 'test')
      throw error
    }
  }

  queue (name, params) { this.queued.push({ name, params }) }
  sendBuffer (packet) { this.sentRaw.push(packet) }
}

test('forwards crafting_data with the original frame and leaves other packets encoded normally', () => {
  const serializer = createSerializer('1.26.60')
  const deserializer = createDeserializer('1.26.60')
  const craftingParams = {
    shaped_recipes: [], shapeless_recipes: [],
    multi_recipes: [{ uuid: '00000000-0000-0000-0000-000000000001', network_id: 1 }],
    shulker_box_recipes: [], shapeless_chemistry_recipes: [], shaped_chemistry_recipes: [],
    smithing_transform_recipes: [], smithing_trim_recipes: [],
    potion_type_recipes: [{ input_item_id: 1, input_item_meta: 0, ingredient_id: 2, ingredient_meta: 0, output_item_id: 3, output_item_meta: 0 }],
    potion_container_recipes: [], material_reducers: [], clear_recipes: false
  }
  const packet = serializer.createPacketBuffer({ name: 'crafting_data', params: craftingParams })
  const other = serializer.createPacketBuffer({ name: 'play_status', params: { status: 'login_success' } })
  const logs = []
  const Player = instrumentRelayPlayer(FakeRelayPlayer, { tracePackets: true, log: (...line) => logs.push(line) })
  const player = new Player(deserializer)
  player.on('clientbound', data => {
    if (data.name === 'crafting_data') data.params.multi_recipes = []
  })

  player.readUpstream(packet)
  player.readUpstream(other)

  assert.equal(player.sentRaw.length, 1)
  assert.equal(player.sentRaw[0], packet)
  assert.deepEqual(player.queued.map(entry => entry.name), ['play_status'])
  assert.equal(deserializer.parsePacketBuffer(player.sentRaw[0]).data.params.multi_recipes.length, 1)
  assert.ok(logs.some(([, line]) => line.includes(`server->relay name=crafting_data bytes=${packet.length} stage=relay/initializing`)))
  assert.ok(logs.some(([, line]) => line.includes('forwarding=original-frame')))
  assert.ok(logs.every(([, line]) => !line.includes('test-only')))
})

test('logs deserialization metadata without dumping bytes and rethrows parser errors', () => {
  const raw = Buffer.from('SECRET-PACKET-BYTES')
  const logs = []
  const deserializer = {
    parsePacketBuffer () { throw new Error('invalid recipe length') },
    dumpFailedBuffer () { throw new Error('raw dump must be suppressed') }
  }
  const Player = instrumentRelayPlayer(FakeRelayPlayer, { tracePackets: true, log: (...line) => logs.push(line) })
  const player = new Player(deserializer)

  assert.throws(() => player.readPacket(raw), /invalid recipe length/)
  assert.ok(logs.some(([, line]) => line.includes('client->relay name=unparsed') && line.includes('bytes=19') && line.includes('parse=invalid recipe length')))
  assert.ok(logs.every(([, line]) => !line.includes('SECRET-PACKET-BYTES')))
})

test('upstream serialization failures are logged and remain visible to callers', () => {
  const upstream = { queue () { throw new Error('encode failed') } }
  const logs = []
  instrumentUpstreamQueue(upstream, { tracePackets: true, log: (...line) => logs.push(line) })

  assert.throws(() => upstream.queue('crafting_data', {}), /encode failed/)
  assert.ok(logs.some(([, line]) => line.includes('relay->server name=crafting_data') && line.includes('serialize=encode failed')))
})
