'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const automine = require('./automine')
const tpmine = require('./tpmine')
const { bindWorldBridge, requestProxySubchunks } = require('../world-bridge.cjs')
const { activeModuleNames } = require('./arraylist')
const clickgui = require('./clickgui')
const { EventEmitter } = require('node:events')

function worldFrom (blocks) {
  return {
    isReady: true,
    getBlockInfo (x, y, z) { return blocks.get(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`) || null }
  }
}

test('ore filters sync into the existing TP-Mine world scanner settings', () => {
  const player = { _amTypes: { diamond: true, iron: false, quartz: true }, _amRadius: 72, _amMinVein: 3, _amWalkSpeed: 0.28 }
  automine.syncMiningSettings(player)
  assert.deepEqual(player._tpmineOres, ['diamond', 'quartz'])
  assert.equal(player._tpmineRadius, 72)
  assert.equal(player._tpmineMinVein, 3)
  assert.equal(player._tpmineWalkSpeed, 0.28)
  assert.deepEqual(automine.selectedOreTypes({ all: true }), ['all'])
})

test('AutoMine and TP-Mine select their own travel mode and never run together', () => {
  const player = { upstream: {}, _runtimeId: 7, _amTypes: { diamond: true }, _amMinVein: 2 }
  automine.setAutoMineEnabled(player, true)
  assert.equal(player._amEnabled, true)
  assert.equal(player._tpmineEnabled, true)
  assert.equal(player._tpmineTpEnabled, false)
  tpmine.setTPMineEnabled(player, true)
  assert.equal(player._amEnabled, false)
  assert.equal(player._tpmineEnabled, true)
  assert.equal(player._tpmineTpEnabled, true)
  tpmine.setTPMineEnabled(player, false)
  assert.equal(player._amEnabled, false)
  assert.equal(player._tpmineEnabled, false)
  automine.setAutoMineEnabled(player, true)
  automine.setAutoMineEnabled(player, false)
  assert.equal(player._amEnabled, false)
  assert.equal(player._tpmineEnabled, false)
})

test('Bedrock ClickGUI exposes both modes and toggles them without overlapping', () => {
  const packets = []
  const player = { upstream: {}, _runtimeId: 3, queue: (name, params) => packets.push({ name, params }) }
  clickgui.openMainMenu(player)
  const main = JSON.parse(packets.at(-1).params.data)
  assert.match(main.buttons[1].text, /AutoMine/)
  const mainForm = [...player._clickGuiForms.values()].at(-1)
  mainForm.onResponse(1)
  const worldForm = JSON.parse(packets.at(-1).params.data)
  assert.match(worldForm.title, /AutoMine y TP-Mine/)
  const worldResponse = [...player._clickGuiForms.values()].at(-1).onResponse
  const values = new Array(19).fill(false)
  values[0] = true
  worldResponse(values)
  assert.equal(player._amEnabled, true)
  assert.equal(player._tpmineEnabled, true)
  assert.equal(player._tpmineTpEnabled, false)
  values[0] = false
  values[1] = true
  worldResponse(values)
  assert.equal(player._amEnabled, false)
  assert.equal(player._tpmineEnabled, true)
  assert.equal(player._tpmineTpEnabled, true)
  values[1] = false
  worldResponse(values)
  assert.equal(player._tpmineEnabled, false)
})

test('minimum vein counts only face-connected selected live ore blocks', () => {
  const blocks = new Map([
    ['0,0,0', { x: 0, y: 0, z: 0, name: 'diamond_ore', solid: true }],
    ['1,0,0', { x: 1, y: 0, z: 0, name: 'diamond_ore', solid: true }],
    ['2,0,0', { x: 2, y: 0, z: 0, name: 'stone', solid: true }],
    ['0,0,1', { x: 0, y: 0, z: 1, name: 'iron_ore', solid: true }]
  ])
  const world = worldFrom(blocks)
  const patterns = new Set(['diamond_ore'])
  assert.equal(tpmine.connectedVeinSize(world, { x: 0, y: 0, z: 0 }, patterns, 2), 2)
  assert.equal(tpmine.connectedVeinSize(world, { x: 0, y: 0, z: 0 }, patterns, 3), 2)
  assert.equal(tpmine.connectedVeinSize(world, { x: 0, y: 0, z: 1 }, patterns, 1), 0)
})

test('Haste shortens the mining prediction without fabricating an effect', () => {
  const player = { _proxyInventory: new Map(), _proxySelectedSlot: 0, _proxyItemNames: new Map(), _proxyHasteAmplifier: -1 }
  const block = { name: 'diamond_ore' }
  const normal = tpmine.computeBreakDurationMs(player, block)
  player._proxyHasteAmplifier = 0
  const hasteI = tpmine.computeBreakDurationMs(player, block)
  player._proxyHasteAmplifier = 1
  const hasteII = tpmine.computeBreakDurationMs(player, block)
  assert.ok(hasteI < normal)
  assert.ok(hasteII < hasteI)
})

test('AutoEat equips food from the hotbar when hunger crosses its threshold', () => {
  const queued = []
  const player = {
    upstream: { queue: (...args) => queued.push(args) }, _runtimeId: 9,
    _proxyInventory: new Map([[2, { network_id: 1, name: 'bread', count: 3 }]]),
    _proxyItemNames: new Map(), _proxyServerPos: { x: 2, y: 64, z: 3 },
    _proxyHealth: 20, _proxyHunger: 10, _amAutoEat: true
  }
  assert.equal(tpmine.autoEatTick(player, 10000), true)
  assert.equal(player._tpmineEatingSlot, 2)
  assert.equal(queued[0][0], 'mob_equipment')
  clearTimeout(player._tpmineEatStartTimer)
})

test('Arraylist reports the selected mining mode once', () => {
  const auto = activeModuleNames({ _amEnabled: true, _tpmineEnabled: true })
  assert.ok(auto.includes('AutoMine'))
  assert.ok(!auto.includes('TP-Mine'))
  assert.ok(activeModuleNames({ _tpmineEnabled: true }).includes('TP-Mine'))
})

test('mining exposes why it is waiting for the world feed', () => {
  const player = {
    upstream: { queue () {} }, _runtimeId: 4, _tpmineEnabled: true,
    _proxyServerPos: { x: 0, y: 64, z: 0 }, _proxyWorld: null,
    _tpmineLastSubchunkAt: Date.now()
  }
  tpmine.tpMineTick(player)
  assert.equal(player._tpmineState, 'waiting-world')
  assert.match(player._tpmineLastAction, /puente de chunks/)

  player._proxyWorld = { isReady: false, chunkCount: 2, verifyAt () {} }
  tpmine.tpMineTick(player)
  assert.equal(player._tpmineState, 'loading-world')
  assert.match(player._tpmineLastAction, /2/)
})

test('subchunk requests use relative x/y/z offsets and send every batch', () => {
  const sent = []
  const player = {
    upstream: { queue: (name, params) => sent.push({ name, params }) },
    _proxyServerPos: { x: 40, y: 68, z: 48 },
    _proxyWorld: {
      hasColumnCoords: () => true,
      hasSectionAt: () => false
    }
  }
  requestProxySubchunks(player, true)
  assert.equal(sent.length, 10)
  assert.ok(sent.every(packet => packet.name === 'subchunk_request'))
  assert.deepEqual(sent[0].params.origin, { x: 2, y: 4, z: 3 })
  const requests = sent.flatMap(packet => packet.params.requests)
  assert.equal(requests.length, 1176)
  assert.ok(requests.every(({ x, y, z }) => Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(z)))
  assert.deepEqual(requests[0], { x: -3, y: -8, z: -3 })
  assert.ok(!Object.hasOwn(requests[0], 'dx'))
  requestProxySubchunks(player, true)
  assert.equal(sent.length, 10, 'in-flight requests are not duplicated before retry expiry')
})

test('repeated partial level_chunk packets do not requeue unreturned subchunks immediately', () => {
  const sent = []
  const player = new EventEmitter()
  player.profile = { name: 'test-player' }
  player._proxyServerPos = { x: 0, y: 64, z: 0 }
  player._tpmineEnabled = true
  player.upstream = { queue: (name, params) => sent.push({ name, params }) }
  bindWorldBridge(player, '1.26.60', { info () {}, warn () {}, error () {} })
  const packet = { name: 'level_chunk', params: { x: 0, z: 0, sub_chunk_count: -1 } }
  player.emit('clientbound', packet)
  const firstQueueCount = sent.length
  player.emit('clientbound', packet)
  assert.ok(firstQueueCount > 0)
  assert.equal(sent.length, firstQueueCount)
})

test('TP-Mine reports scan coverage using its configured 128-block radius', () => {
  let requestedRadius = 0
  const player = {
    upstream: { queue () {} },
    _runtimeId: 5,
    _tpmineEnabled: true,
    _tpmineTpEnabled: true,
    _tpmineRadius: 128,
    _tpmineOres: ['diamond'],
    _tpmineMinVein: 1,
    _tpmineSkipUntil: new Map(),
    _tpmineLastSubchunkAt: Date.now(),
    _proxyServerPos: { x: 0, y: 64, z: 0 },
    _proxyWorld: {
      isReady: true,
      chunkCount: 49,
      subchunkCount: 1176,
      lastScanStats: { columns: 49, sections: 1176, matches: 0 },
      getBlockInfo: () => null,
      hasSectionAt: () => true,
      expandOrePatterns: () => new Set(['diamond_ore']),
      findNearestOres (_pos, _ores, radius) { requestedRadius = radius; return [] },
      isHazardAround: () => false
    }
  }
  tpmine.tpMineTick(player)
  assert.equal(requestedRadius, 128)
  assert.deepEqual(player._tpmineScanStats, { radius: 128, columns: 49, sections: 1176, matches: 0, candidates: 0, minVein: 1 })
  assert.match(player._tpmineLastAction, /radio 128b.*49 chunks.*1176 subchunks.*0 menas/)
})

test('TP-Mine uses valid Bedrock 1.26 break actions and retries a complete break transaction', () => {
  let now = 1000
  const originalNow = Date.now
  Date.now = () => now
  try {
    const queued = []
    let block = { x: 1, y: 63, z: 1, name: 'diamond_ore', solid: true, stateId: 438 }
    const player = {
      upstream: { queue: (name, params) => queued.push({ name, params }) },
      queue: (name, params) => queued.push({ name, params, direction: 'client' }),
      _runtimeId: 7,
      _proxyServerAuthBreaking: true,
      _proxyServerPos: { x: 1.5, y: 63, z: 2.5 },
      _proxyInventory: new Map(),
      _proxySelectedSlot: 0,
      _proxyWorld: { getBlockInfo: () => block }
    }
    tpmine.tickProxyBlockBreak(player, block)
    now = 2200
    tpmine.tickProxyBlockBreak(player, block)
    now = 2500
    tpmine.tickProxyBlockBreak(player, block)

    const authActions = queued
      .filter(packet => packet.name === 'player_auth_input')
      .flatMap(packet => packet.params.block_action || [])
      .map(action => action.action)
    assert.ok(authActions.includes('start_break'))
    assert.ok(authActions.includes('continue_break'))
    assert.ok(authActions.includes('stop_break'))
    assert.ok(authActions.includes('predict_break'))
    assert.ok(!authActions.includes('predict_destroy_block'))

    const tx = queued.find(packet => packet.name === 'inventory_transaction')
    assert.ok(tx, 'retry sends the compatibility break transaction')
    assert.deepEqual(
      Object.fromEntries(['trigger_type', 'hand', 'client_prediction', 'client_cooldown_state'].map(key => [key, tx.params.transaction.transaction_data[key]])),
      { trigger_type: 'player_input', hand: 'main_hand', client_prediction: 'success', client_cooldown_state: 'off' }
    )

    block = null
    now = 2501
    assert.equal(tpmine.tickProxyBlockBreak(player, { x: 1, y: 63, z: 1 }), 'done')
  } finally {
    Date.now = originalNow
  }
})

test('world bridge logs received subchunk response counts without packet contents', () => {
  const player = new EventEmitter()
  player.profile = { name: 'test-player' }
  const lines = []
  bindWorldBridge(player, '1.26.60', { info: line => lines.push(line) })
  player.emit('clientbound', { name: 'subchunk', params: { entries: [{ result: 'chunk_not_found' }] } })
  assert.equal(player._proxySubchunkPacketsReceived, 1)
  assert.match(lines[0], /Subchunk response for test-player: packets=1 entries=1 decoded=0 retries=1/)
  assert.ok(!lines[0].includes('payload'))
})

test('AutoMine pauses briefly after damage without clearing its enabled state', () => {
  const player = {
    upstream: { queue () {} }, _runtimeId: 15,
    _amEnabled: true, _tpmineEnabled: true, _tpmineActiveHijack: true,
    _proxyHealth: 17.5, _amObservedHealth: 18,
    _proxyServerPos: { x: 0, y: 64, z: 0 }
  }
  assert.equal(tpmine.stopAutoMineOnHealthLoss(player), true)
  assert.equal(player._amEnabled, true)
  assert.equal(player._tpmineEnabled, true)
  assert.equal(player._tpmineActiveHijack, false)
  assert.equal(player._amState, 'damage-pause')
  assert.ok(player._tpmineDamagePauseUntil > Date.now())
  assert.match(player._amLastAction, /Pausa breve tras recibir daño/)
})

test('normal mining movement emits a bounded server movement step', () => {
  const sent = []
  const player = {
    upstream: { queue: (name, packet) => sent.push({ name, packet }) },
    _runtimeId: 11,
    _proxyServerPos: { x: 0, y: 64, z: 0 },
    _proxyWorld: { isReady: false },
    _proxyTick: 0n,
    _tpmineTpEnabled: false
  }
  assert.equal(tpmine.stepMoveToward(player, { x: 3, y: 64, z: 0 }, 0.5), false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].name, 'player_auth_input')
  assert.equal(sent[0].packet.position.x, 0.5)
  assert.equal(player._proxyServerPos.x, 0.5)
})

test('TP-Mine advances 3 blocks per tick using server and client movement packets', () => {
  const upstreamPackets = []
  const clientPackets = []
  const player = {
    upstream: { queue: (name, params) => upstreamPackets.push({ name, params }) },
    queue: (name, params) => clientPackets.push({ name, params }),
    _runtimeId: 12,
    _proxyServerPos: { x: 0, y: 64, z: 0 },
    _proxyTick: 0n,
    _proxyTickDelta: 0n,
    _proxyLastAuth: null,
    _tpmineTpEnabled: true
  }
  assert.equal(tpmine.stepMoveToward(player, { x: 8, y: 64, z: 0 }, 3), false)
  assert.equal(player._proxyServerPos.x, 3)
  assert.equal(tpmine.stepMoveToward(player, { x: 8, y: 64, z: 0 }, 3), false)
  assert.equal(player._proxyServerPos.x, 6)
  assert.equal(tpmine.stepMoveToward(player, { x: 8, y: 64, z: 0 }, 3), true)
  assert.equal(player._proxyServerPos.x, 8)
  const tp = require('../core/tp')
  assert.equal(upstreamPackets.length, 3)
  assert.ok(upstreamPackets.every(packet => packet.name === 'player_auth_input'))
  assert.deepEqual(upstreamPackets.map(packet => packet.params.position.x), [3, 6, 8])
  assert.ok(clientPackets.length === 3 && clientPackets.every(packet => packet.name === 'move_player' && packet.params.mode === 'teleport'))
  assert.ok(!upstreamPackets.some(packet => packet.name === 'command_request'))
})

test('ClickGUI can open and close repeatedly without retaining stale forms', () => {
  const requests = []
  const player = new EventEmitter()
  player.queue = (name, params) => requests.push({ name, params })
  clickgui.onPlayer(player)
  for (let i = 0; i < 8; i++) {
    clickgui.openMainMenu(player)
    const form = requests.at(-1)
    const response = { canceled: false }
    player.emit('serverbound', {
      name: 'modal_form_response',
      params: { form_id: form.params.form_id, has_response_data: false, data: '' }
    }, response)
    assert.equal(response.canceled, true)
    assert.equal(player._clickGuiForms.size, 0)
  }
  assert.equal(requests.length, 8)
})
