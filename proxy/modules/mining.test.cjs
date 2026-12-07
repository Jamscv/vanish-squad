'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const automine = require('./automine')
const tpmine = require('./tpmine')
const { activeModuleNames } = require('./arraylist')
const clickgui = require('./clickgui')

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
