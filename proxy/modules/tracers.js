'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageTracers } = require('../core/command-enums')
const { bindKaEntityTracking, kaEq, kaKey, isEspPlayerTarget, STILL_TICKS_MAX } = require('../core/ka-entities')
const { ESP_UPDATE_TICKS } = require('../core/perf')

const BASE_FAKE_RID = 1400000
const DEFAULT_RANGE = 80
const MAX_TARGETS = 12
const UPDATE_TICKS = ESP_UPDATE_TICKS

module.exports = {
  name: 'Tracers',
  description: 'Lead-rope tracers to enemy players',

  onPlayer (player, relay) {
    bindKaEntityTracking(player)
    if (player._tracersEnabled === undefined) player._tracersEnabled = false
    if (player._tracersRange === undefined) player._tracersRange = DEFAULT_RANGE
    player._tracersRid = null
    player._tracersAnchors = new Map()
    player._tracersNextRid = BASE_FAKE_RID
    player._tracersPos = null
    player._tracersTick = 0

    player.on('clientbound', (data) => {
      if (!data || !data.name) return

      if (data.name === 'start_game' && data.params) {
        player._tracersRid = data.params.runtime_entity_id
        clearAll(player)
        player._tracersNextRid = BASE_FAKE_RID
        return
      }

      if (data.name === 'respawn' || data.name === 'change_dimension' || data.name === 'transfer') {
        clearAll(player)
        player._tracersNextRid = BASE_FAKE_RID
        if (data.params?.runtime_entity_id) player._tracersRid = data.params.runtime_entity_id
        return
      }

      if (data.name === 'remove_entity' && data.params) {
        const rid = kaKey(data.params.entity_id_self ?? data.params.entity_id)
        if (rid && player._tracersAnchors.has(rid)) {
          despawnAnchor(player, player._tracersAnchors.get(rid))
          player._tracersAnchors.delete(rid)
        }
      }
    })

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params?.position) return
      player._tracersPos = data.params.position
      if (!player._tracersEnabled) return
      player._tracersTick++
      if (player._tracersTick % UPDATE_TICKS !== 0) return
      updateAnchors(player)
    })
  },

  onEnable () {
    registerCommand('tracers', 'Lead tracers to players (.tracers on/off/range)', (player, args) => {
      const a = (args[0] || '').toLowerCase()

      if (a === 'on') {
        player._tracersEnabled = true
        sendMessage(player, theme.toggle('Tracers', true))
      } else if (a === 'off') {
        player._tracersEnabled = false
        clearAll(player)
        sendMessage(player, theme.toggle('Tracers', false))
      } else if (a === 'range') {
        const n = parseInt(args[1])
        if (n >= 10 && n <= 200) {
          player._tracersRange = n
          sendMessage(player, theme.line('Tracers', `range ${n}m`))
        } else {
          sendMessage(player, theme.error('range 10-200'))
        }
      } else {
        sendMessage(player, theme.line('Tracers',
          `is ${theme.status(player._tracersEnabled)} · ${player._tracersRange}m · ${player._tracersAnchors.size} active`))
      }
    }, usageTracers())
  }
}

function updateAnchors (player) {
  const entities = player._kaEntities
  if (!entities || !player._tracersPos || !player._tracersRid) return

  const myRid = player._tracersRid
  const pos = player._tracersPos
  const targets = []

  for (const [rid, ent] of entities) {
    if (kaEq(rid, myRid)) continue
    if (!isEspPlayerTarget(ent, rid)) continue
    if (player._friends && player._friends.has(ent.name)) continue
    if (ent.removed || ent.stillTicks > STILL_TICKS_MAX) continue
    const dx = ent.x - pos.x
    const dy = ent.y - pos.y
    const dz = ent.z - pos.z
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (dist > player._tracersRange || dist < 1) continue
    targets.push({ rid: String(rid), ent, dist })
  }

  targets.sort((a, b) => a.dist - b.dist)
  if (targets.length > MAX_TARGETS) targets.length = MAX_TARGETS

  const activeSet = new Set(targets.map(t => t.rid))
  for (const [targetRid, fakeRid] of player._tracersAnchors) {
    if (!activeSet.has(targetRid)) {
      despawnAnchor(player, fakeRid)
      player._tracersAnchors.delete(targetRid)
    }
  }

  for (const t of targets) {
    const feetY = t.ent.y
    if (!player._tracersAnchors.has(t.rid)) {
      const fakeRid = BigInt(player._tracersNextRid++)
      spawnAnchor(player, fakeRid, t.ent.x, feetY, t.ent.z)
      player._tracersAnchors.set(t.rid, fakeRid)
    } else {
      moveAnchor(player, player._tracersAnchors.get(t.rid), t.ent.x, feetY, t.ent.z)
    }
  }
}

function spawnAnchor (player, fakeRid, x, y, z) {
  try {
    player.queue('add_entity', {
      unique_id: -fakeRid,
      runtime_id: fakeRid,
      entity_type: 'minecraft:chicken',
      position: { x, y, z },
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0, yaw: 0, head_yaw: 0, body_yaw: 0,
      attributes: [],
      metadata: [
        { key: 'flags', type: 'long', value: {
          no_ai: true,
          invisible: true,
          affected_by_gravity: false,
          has_collision: false,
          can_show_nametag: false,
          leashed: true
        }},
        { key: 'lead_holder_eid', type: 'long', value: BigInt(player._tracersRid) },
        { key: 'scale', type: 'float', value: 0.01 },
        { key: 'boundingbox_width', type: 'float', value: 0.01 },
        { key: 'boundingbox_height', type: 'float', value: 0.01 }
      ],
      properties: { ints: [], floats: [] },
      links: []
    })
  } catch (_) {}
}

function moveAnchor (player, fakeRid, x, y, z) {
  try {
    player.queue('move_entity', {
      runtime_entity_id: fakeRid,
      position: { x, y, z },
      rotation: { x: 0, y: 0, z: 0 },
      on_ground: true,
      teleport: true
    })
  } catch (_) {}
}

function despawnAnchor (player, fakeRid) {
  try { player.queue('remove_entity', { entity_id_self: -fakeRid }) } catch (_) {}
  try { player.queue('remove_entity', { entity_id_self: fakeRid }) } catch (_) {}
}

function clearAll (player) {
  for (const fakeRid of player._tracersAnchors.values()) {
    despawnAnchor(player, fakeRid)
  }
  player._tracersAnchors.clear()
}