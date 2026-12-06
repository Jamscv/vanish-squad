'use strict'


const path = require('path')
const fs = require('fs')
const nbt = require('prismarine-nbt')
const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageAllBlocks } = require('../core/command-enums')
const { syncPlayerRids } = require('../core/player-rid')
const { ensureTracker, registerOreConsumer } = require('./ore-tracker')
const { instantFlight } = require('../core/instant-tp')
const { prepareInstantTp, scheduleReleaseInstantTp } = require('../core/tp-prep')
const { applyMiningLook, pickBlockFace, queuePickaxeSwing, mineStandPos } = require('../core/mining-aim')

let RUNTIME_ID_TO_NAME = null
try {
  RUNTIME_ID_TO_NAME = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'block-palette.json'), 'utf8'))
  if (!Array.isArray(RUNTIME_ID_TO_NAME)) RUNTIME_ID_TO_NAME = null
} catch (e) {}

const ORE_NAMES = new Set([
  'minecraft:coal_ore', 'minecraft:iron_ore', 'minecraft:gold_ore', 'minecraft:diamond_ore',
  'minecraft:emerald_ore', 'minecraft:lapis_ore', 'minecraft:redstone_ore', 'minecraft:lit_redstone_ore',
  'minecraft:copper_ore', 'minecraft:deepslate_coal_ore', 'minecraft:deepslate_iron_ore',
  'minecraft:deepslate_gold_ore', 'minecraft:deepslate_diamond_ore', 'minecraft:deepslate_emerald_ore',
  'minecraft:deepslate_lapis_ore', 'minecraft:deepslate_redstone_ore', 'minecraft:lit_deepslate_redstone_ore',
  'minecraft:deepslate_copper_ore', 'minecraft:nether_gold_ore', 'minecraft:quartz_ore', 'minecraft:ancient_debris'
])

const LAVA_NAMES = new Set(['minecraft:lava', 'minecraft:flowing_lava', 'minecraft:bedrock', 'minecraft:gravel'])
const AIR_RUNTIME_ID = 13080

const RECENT_VISIT_WINDOW_MS = 1500
const MIN_TP_DISTANCE = 1.5
const MAX_PACKET_STEP = 3.0
const ARRIVE_DISTANCE = 0.1
const BREAK_DURATION_MS = 700
const HEAD_BREAK_MS = 500
const MINE_COOLDOWN_MS = 120
const HEAD_GIVEUP_MS = 2500
const TP_COOLDOWN_MS = 400

const ACTION_MAP = {
  start_break: 1,
  stop_break: 2,
  crack_break: 5
}

function syncAmFlags (player) {
  const ph = player._amPhase
  player._amTpBusy = ph === 'flying' || ph === 'pickup'
}

function ingestOresIntoMap (player, ores) {
  if (!player._amOreMap || !ores?.length) return
  for (const ore of ores) {
    const key = `${ore.x},${ore.y},${ore.z}`
    if (!player._amOreMap.has(key)) {
      player._amOreMap.set(key, ore)
      if (player._amOreMap.size > 5000) player._amOreMap.delete(player._amOreMap.keys().next().value)
    }
  }
}

function ingestLavaIntoMap (player, lavaKeys) {
  if (!player._amLavaMap || !lavaKeys?.length) return
  for (const lk of lavaKeys) {
    player._amLavaMap.set(lk, true)
    if (player._amLavaMap.size > 10000) player._amLavaMap.delete(player._amLavaMap.keys().next().value)
  }
}

/** Pull ores already scanned by OreTracker so .automine on can TP immediately. */
function seedFromOreTracker (player) {
  const tr = ensureTracker(player)
  if (!player._amOreMap) player._amOreMap = new Map()
  if (!player._amLavaMap) player._amLavaMap = new Map()
  for (const [k, ore] of tr.map) player._amOreMap.set(k, ore)
  for (const [k] of tr.lava) player._amLavaMap.set(k, true)
  return player._amOreMap.size
}

function blockIdAt (x, y, z, player) {
  const k = `${x},${y},${z}`
  if (player._amOreMap.has(k)) return 1
  if (player._amLavaMap.has(k)) return 2
  return null
}

/** Head clear at TP stand column: feet+2 then feet+1 (blocks above landing spot). */
function buildHeadClearQueue (ore, knownAir) {
  if (!ore) return []
  const stand = mineStandPos(ore)
  const bx = Math.floor(stand.x)
  const bz = Math.floor(stand.z)
  const baseY = Math.floor(stand.y - 1.62)
  const slots = [
    { x: bx, y: baseY + 2, z: bz },
    { x: bx, y: baseY + 1, z: bz }
  ]
  if (!knownAir?.size) return slots
  return slots.filter(s => !knownAir.has(`${s.x},${s.y},${s.z}`))
}

function stripHeadSlotsFromVein (player) {
  const ore = player._amLandOre
  if (!ore || !player._automineVein?.length) return
  const skip = new Set(
    buildHeadClearQueue(ore).map(b => `${b.x},${b.y},${b.z}`)
  )
  player._automineVein = player._automineVein.filter(b => !skip.has(`${b.x},${b.y},${b.z}`))
}

function beginHeadClear (player) {
  if (!player._amLandOre) return
  player._amHeadClearQueue = buildHeadClearQueue(player._amLandOre, player._amKnownAir)
  stripHeadSlotsFromVein(player)
  player._amBodyClear = player._amHeadClearQueue.length > 0
  player._amBodyMiningState = {}
}

function tryClearHeadBlocks (player, authParams, des) {
  if (!player._amBodyClear || !player._amHeadClearQueue?.length) {
    if (player._amBodyClear) {
      player._amBodyClear = false
      player._amHeadClearQueue = []
      player._amBodyMiningState = {}
    }
    return false
  }

  while (player._amHeadClearQueue.length) {
    const slot = player._amHeadClearQueue[0]
    const k = `${slot.x},${slot.y},${slot.z}`
    if (player._amKnownAir.has(k)) {
      player._amHeadClearQueue.shift()
      continue
    }

    const face = pickBlockFace(miningLookPos(player, authParams), slot)
    const done = breakBlock(player, authParams, slot, face, player._amBodyMiningState, HEAD_BREAK_MS, des)
    if (done) {
      player._amKnownAir.add(k)
      player._amOreMap.delete(k)
      player._amBodyMiningState = {}
      player._amHeadClearQueue.shift()
      player._amNextAt = 0
    } else if (player._amBodyMiningState.startedAt &&
        Date.now() - player._amBodyMiningState.startedAt > HEAD_GIVEUP_MS) {
      player._amKnownAir.add(k)
      player._amBodyMiningState = {}
      player._amHeadClearQueue.shift()
    }
    return true
  }

  player._amBodyClear = false
  player._amHeadClearQueue = []
  player._amBodyMiningState = {}
  return false
}

function miningLookPos (player, authParams) {
  return player._amMineAnchor || authParams.position
}

/** Keep auth look on the current break target during post-break cooldown only (no move_player snap). */
function holdMiningLook (player, authParams, des) {
  const target = player._amHeadClearQueue?.[0] || player._automineVein?.[0]
  if (!target) return
  applyMiningLook(authParams, miningLookPos(player, authParams), target)
  if (des) des._meteorReserialize = true
}

function sqDist (a, b) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  const dz = a.z - b.z
  return dx * dx + dy * dy + dz * dz
}

function orderRoute (points, from) {
  const remaining = points.slice()
  const route = []
  let cur = from
  while (remaining.length) {
    let bi = 0
    let bd = Infinity
    for (let i = 0; i < remaining.length; i++) {
      const d = sqDist(remaining[i], cur)
      if (d < bd) { bd = d; bi = i }
    }
    cur = remaining.splice(bi, 1)[0]
    route.push(cur)
  }
  return route
}

function cancelMine (player) {
  player._amPhase = 'idle'
  player._amTarget = null
  player._automineVein = []
  player._miningState = {}
  player._pickupQueue = []
  player._pickupTarget = null
  player._amBrokenSpots = []
  player._flyArrive = 'mining'
  player._amBodyClear = false
  player._amBodyMiningState = {}
  player._amLandOre = null
  player._amHeadClearQueue = []
  player._amMineAnchor = null
  player._amAtVein = false
  player._amNeedTp = false
  syncAmFlags(player)
}

function pauseAutomine (player) {
  if (!player._automineEnabled) return
  player._amPhase = 'idle'
  player._amTarget = null
  player._automineVein = []
  player._miningState = {}
  player._pickupQueue = []
  player._pickupTarget = null
  player._amBrokenSpots = []
  player._amBodyClear = false
  player._amBodyMiningState = {}
  player._amLandOre = null
  player._amHeadClearQueue = []
  player._amAtVein = false
  player._amNeedTp = false
  player._amNextAt = Date.now() + 2500
  syncAmFlags(player)
}

function resumeAutomineAfterRespawn (player) {
  if (!player._automineEnabled) return
  player._amPhase = 'idle'
  player._amNextAt = Date.now() + 2000
  syncAmFlags(player)
}

module.exports = {
  name: 'AutoMine',
  description: 'Automatically TP to and mine veins of filtered ores',
  pauseAutomine,
  resumeAutomineAfterRespawn,

  onPlayer (player) {
    if (player._automineEnabled === undefined) player._automineEnabled = false
    player._amOreMap = player._amOreMap || new Map()
    player._amLavaMap = player._amLavaMap || new Map()
    player._amFilter = player._amFilter || null
    player._amRid = null
    player._amPos = null
    player._amLastVisited = null
    player._amPhase = 'idle'
    player._amTarget = null
    player._automineVein = []
    player._miningState = {}
    player._waitStart = 0
    player._amKnownAir = player._amKnownAir || new Set()
    player._amPendingBreaks = player._amPendingBreaks || new Map()
    player._amBrokenSpots = []
    player._pickupQueue = []
    player._pickupTarget = null
    player._amPickupEnabled = player._amPickupEnabled !== false
    player._flyArrive = 'mining'
    player._amBodyClear = false
    player._amBodyMiningState = {}
    player._amLandOre = null
    player._amHeadClearQueue = []
    player._amAtVein = false
    player._amNeedTp = false
    if (player._amMinVein === undefined) player._amMinVein = 1
    syncAmFlags(player)

    if (!player._amOreConsumer) {
      player._amOreConsumer = {
        onOres: (ores) => {
          if (!player._automineEnabled) return
          ingestOresIntoMap(player, ores)
        },
        onLava: (lavaKeys) => {
          if (!player._automineEnabled) return
          ingestLavaIntoMap(player, lavaKeys)
        }
      }
      registerOreConsumer(player, player._amOreConsumer)
    }

    player.on('clientbound', (data, des) => {
      if (data.name === 'start_game' && data.params) {
        player._amRid = data.params.runtime_entity_id
        syncPlayerRids(player, data.params.runtime_entity_id)
        player._amOreMap.clear()
        player._amLavaMap.clear()
        player._amKnownAir.clear()
        player._amPendingBreaks.clear()
        player._amPhase = 'idle'
        player._amTarget = null
        syncAmFlags(player)
        return
      }
      if (data.name === 'change_dimension' || data.name === 'transfer') {
        player._amOreMap.clear()
        player._amLavaMap.clear()
        player._amKnownAir.clear()
        player._amPendingBreaks.clear()
        cancelMine(player)
        return
      }

      if (player._automineEnabled && player._amPhase === 'flying') {
        if (data.name === 'move_player' || data.name === 'correct_player_movement') {
          if (data.name === 'move_player' && data.params?.position && player._amPos) {
            const p = data.params.position
            if (Math.abs(p.x - player._amPos.x) > 200 ||
                Math.abs(p.y - player._amPos.y) > 200 ||
                Math.abs(p.z - player._amPos.z) > 200) {
              cancelMine(player)
              sendMessage(player, theme.toggle('AutoMine', false))
              return
            }
          }
          des.canceled = true
        }
      }

      if (data.name === 'update_block' && data.params) {
        const pos = data.params.position
        if (!pos) return
        const key = `${pos.x},${pos.y},${pos.z}`
        if (data.params.block_runtime_id === AIR_RUNTIME_ID) {
          player._amOreMap.delete(key)
          player._amLavaMap.delete(key)
          player._amKnownAir.add(key)
        } else if (RUNTIME_ID_TO_NAME && RUNTIME_ID_TO_NAME[data.params.block_runtime_id]) {
          const entry = RUNTIME_ID_TO_NAME[data.params.block_runtime_id]
          const blockName = typeof entry === 'string' ? entry : entry.name
          if (blockName) {
            if (LAVA_NAMES.has(blockName)) {
              player._amLavaMap.set(key, true)
              player._amOreMap.delete(key)
            } else {
              player._amLavaMap.delete(key)
            }
          }
        }
      }

      if (data.name === 'entity_event' && data.params && player._amRid && player._automineEnabled) {
        if (data.params.event_id === 'death_smoke_cloud' &&
            String(data.params.runtime_entity_id) === String(player._amRid)) {
          pauseAutomine(player)
          sendMessage(player, theme.line('AutoMine', '§7paused (death)'))
        }
      }
      if (data.name === 'set_health' && data.params?.health <= 0 && player._automineEnabled) {
        pauseAutomine(player)
      }
      if (data.name === 'respawn' && player._automineEnabled) {
        pauseAutomine(player)
      }

      if (player._automineEnabled && data.name === 'level_chunk' && data.params) {
        try {
          const params = data.params
          if (params.payload && params.sub_chunk_count > 0) {
            const found = scanChunkForBlocks(params, player._amFilter)
            for (const ore of found.ores) {
              const key = `${ore.x},${ore.y},${ore.z}`
              if (!player._amOreMap.has(key)) {
                player._amOreMap.set(key, ore)
                if (player._amOreMap.size > 5000) player._amOreMap.delete(player._amOreMap.keys().next().value)
              }
            }
            for (const lavaKey of found.lava) {
              player._amLavaMap.set(lavaKey, true)
              if (player._amLavaMap.size > 10000) player._amLavaMap.delete(player._amLavaMap.keys().next().value)
            }
          }
        } catch (e) {}
      }
    })

    player.on('serverbound', (data, des) => {
      if (data.name !== 'player_auth_input' || !data.params?.position) return
      player._amPos = data.params.position

      if (!player._automineEnabled || !player._amRid) return

      const now = Date.now()
      if (!player._amBodyClear && player._amNextAt && now < player._amNextAt) {
        holdMiningLook(player, data.params, des)
        return
      }

      for (const [k, ts] of player._amPendingBreaks) {
        if (now - ts > 1000) {
          player._amKnownAir.add(k)
          player._amPendingBreaks.delete(k)
        }
      }

      if (player._amPhase === 'flying' && player._amTarget) {
        stepFlight(player, data.params)
        player._amPos = data.params.position
        if (tryClearHeadBlocks(player, data.params, des)) return
        if (player._amPhase === 'flying') return
      }

      if (tryClearHeadBlocks(player, data.params, des)) return

      if (player._amPhase === 'waiting') {
        if (Date.now() - player._waitStart > 3000) {
          player._amPhase = 'idle'
          player._amNeedTp = true
          syncAmFlags(player)
        }
        return
      }

      if (player._amPhase === 'pickup') {
        if (!player._pickupTarget) {
          if (!player._pickupQueue.length) {
            player._amAtVein = false
            player._amPhase = 'idle'
            player._amNeedTp = true
            syncAmFlags(player)
            return
          }
          player._pickupTarget = player._pickupQueue.shift()
        }
        player._amTarget = { ...player._pickupTarget }
        player._flyArrive = 'pickup'
        player._amPhase = 'flying'
        syncAmFlags(player)
        stepFlight(player, data.params)
        player._amPos = data.params.position
        if (tryClearHeadBlocks(player, data.params, des)) return
        if (player._amPhase === 'flying') return
      }

      if (player._amPhase === 'mining') {
        if (player._amBodyClear) return

        const block = player._automineVein[0]
        if (!block) {
          finishVein(player, data.params)
          return
        }

        const face = pickBlockFace(miningLookPos(player, data.params), block)
        const done = breakBlock(player, data.params, block, face, player._miningState, BREAK_DURATION_MS, des)
        if (done) {
          const key = `${block.x},${block.y},${block.z}`
          player._amOreMap.delete(key)
          player._amKnownAir.add(key)
          player._amBrokenSpots.push({ x: block.x + 0.5, y: block.y + 0.5, z: block.z + 0.5 })
          player._automineVein.shift()
          player._miningState = {}
          player._amNextAt = Date.now() + MINE_COOLDOWN_MS
        }
        return
      }

      if (player._amPhase === 'idle' && player._amNeedTp) {
        startTpToNearestOre(player, data.params)
        if (player._amPhase !== 'idle') player._amNeedTp = false
      }
    })
  },

  onEnable () {
    registerCommand('automine', 'Auto TP and mine ores (.automine on/off/block/minvein/pickup/list/status/clear)', (player, args) => {
      const cmd = (args[0] || '').toLowerCase()

      if (cmd === 'on') {
        if (!player._disablerEnabled) {
          sendMessage(player, theme.error('enable §f.disabler on §7first'))
          return
        }
        if (!player._amOreMap) player._amOreMap = new Map()
        if (!player._amLavaMap) player._amLavaMap = new Map()
        if (!player._amFilter) player._amFilter = 'iron'
        const seeded = seedFromOreTracker(player)
        player._automineEnabled = true
        player._amPhase = 'idle'
        player._amNextAt = 0
        player._amNeedTp = true
        syncAmFlags(player)
        sendMessage(player, theme.toggle('AutoMine', true))
        return
      }

      if (cmd === 'off') {
        player._automineEnabled = false
        cancelMine(player)
        sendMessage(player, theme.toggle('AutoMine', false))
        return
      }

      if (cmd === 'stop') {
        cancelMine(player)
        sendMessage(player, theme.line('AutoMine', '§7stopped'))
        return
      }

      if (cmd === 'block' || cmd === 'filter') {
        const f = (args[1] || '').toLowerCase().replace(/^minecraft:/, '')
        if (!f || f === 'clear' || f === 'none') {
          player._amFilter = null
          sendMessage(player, theme.line('AutoMine', '§7block filter cleared'))
        } else {
          player._amFilter = f
          sendMessage(player, theme.line('AutoMine', `§7block -> §f${f}`))
        }
        return
      }

      if (cmd === 'pickup') {
        const sub = (args[1] || '').toLowerCase()
        player._amPickupEnabled = sub === 'on' ? true : sub === 'off' ? false : !player._amPickupEnabled
        sendMessage(player, theme.line('AutoMine', `§7pickup ${player._amPickupEnabled ? '§aON' : '§cOFF'}`))
        return
      }

      if (cmd === 'minvein') {
        const v = parseInt(args[1])
        if (!isNaN(v) && v > 0) {
          player._amMinVein = v
          sendMessage(player, theme.line('AutoMine', `§7min vein size: §f${v}`))
        } else {
          sendMessage(player, theme.error('invalid number'))
        }
        return
      }

      if (cmd === 'list') {
        showNearest(player, (args[1] || '').toLowerCase())
        return
      }

      if (cmd === 'status') {
        const counts = {}
        for (const ore of player._amOreMap.values()) counts[ore.name] = (counts[ore.name] || 0) + 1
        const lines = [
          theme.line('AutoMine', player._automineEnabled ? '§aON' : '§cOFF'),
          `§7Phase: §f${player._amPhase}`,
          `§7Filter: §f${player._amFilter || '(iron default)'}`,
          `§7Pickup: §f${player._amPickupEnabled !== false ? 'ON' : 'OFF'}`,
          `§7Min Vein: §f${player._amMinVein || 1}`,
          `§7Tracked: §f${player._amOreMap.size}`
        ]
        for (const [n, c] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
          lines.push(`  §d${n.replace('minecraft:', '')}: §f${c}`)
        }
        sendMessage(player, lines.join('\n'))
        return
      }

      if (cmd === 'clear') {
        player._amOreMap.clear()
        player._amLavaMap.clear()
        player._amKnownAir.clear()
        player._amPendingBreaks.clear()
        sendMessage(player, theme.line('AutoMine', '§7ore map cleared'))
        return
      }

      sendMessage(player, theme.line('AutoMine',
        '.automine on/off/stop/block/minvein/pickup/list/status/clear'))
    }, {
      action: {
        type: 'enum',
        enumName: 'AutoMineAction',
        values: ['on', 'off', 'stop', 'block', 'filter', 'pickup', 'minvein', 'list', 'status', 'clear'],
        optional: true
      },
      ...usageAllBlocks('block')
    })
  }
}

function finishVein (player, authParams) {
  const spots = player._amBrokenSpots || []
  if (player._amPickupEnabled !== false && spots.length > 0) {
    player._pickupQueue = orderRoute(spots, authParams.position)
    player._pickupTarget = null
    player._amBrokenSpots = []
    player._amPhase = 'pickup'
    syncAmFlags(player)
    return
  }
  player._amBrokenSpots = []
  player._amAtVein = false
  player._amLandOre = null
  player._amPhase = 'idle'
  player._amNeedTp = true
  syncAmFlags(player)
}

function startTpToNearestOre (player, authParams) {
  const now = Date.now()
  if (player._amAtVein || player._amBodyClear) return
  if (player._amPhase === 'flying' && player._amTarget) return
  if (player._amPhase === 'mining' || player._amPhase === 'pickup') return
  if (player._amTpCooldownUntil && now < player._amTpCooldownUntil) return

  if (player._amOreMap.size === 0) {
    player._amPhase = 'waiting'
    player._waitStart = Date.now()
    syncAmFlags(player)
    return
  }

  const pos = authParams.position
  const filter = player._amFilter
  const recent = player._amLastVisited
  const minVeinSize = player._amMinVein || 1

  const candidateOres = []
  for (const ore of player._amOreMap.values()) {
      if (ore.y <= 5) continue // bedrock
    
    if (filter && !ore.name.includes(filter)) continue
    const dx = ore.x - pos.x
    const dy = ore.y - pos.y
    const dz = ore.z - pos.z
    const d = dx * dx + dy * dy + dz * dz
    if (d < MIN_TP_DISTANCE * MIN_TP_DISTANCE) continue
    candidateOres.push({ ore, d })
  }
  candidateOres.sort((a, b) => a.d - b.d)

  const visitedBlocks = new Set()
  const veins = []
  let scannedVeins = 0
  const MAX_VEIN_SCANS = 100

  for (const { ore } of candidateOres) {
    if (scannedVeins >= MAX_VEIN_SCANS) break
    const blockKey = `${ore.x},${ore.y},${ore.z}`
    if (visitedBlocks.has(blockKey)) continue

    const currentVein = []
    const queue = [ore]
    visitedBlocks.add(blockKey)

    while (queue.length) {
      const current = queue.shift()
      currentVein.push(current)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            if (dx === 0 && dy === 0 && dz === 0) continue
            const nx = current.x + dx
            const ny = current.y + dy
            const nz = current.z + dz
            const nKey = `${nx},${ny},${nz}`
            if (visitedBlocks.has(nKey)) continue
            const neighbor = player._amOreMap.get(nKey)
            if (neighbor) {
              if (filter && !neighbor.name.includes(filter)) continue
              visitedBlocks.add(nKey)
              queue.push(neighbor)
            }
          }
        }
      }
    }
    veins.push(currentVein)
    scannedVeins++
  }

  let bestVein = null
  let bestOreInVein = null
  let bestVeinSize = -1
  let bestDist = Infinity

  for (const vein of veins) {
    if (vein.length < minVeinSize) continue

    let closestSafeOreInVein = null
    let closestPlayerDist = Infinity
    let closestVeinDist = Infinity

    for (const ore of vein) {
      const key = `${ore.x},${ore.y},${ore.z}`
      if (recent && recent.key === key && now - recent.t < RECENT_VISIT_WINDOW_MS) continue

      const stand = mineStandPos(ore)
      const targetX = stand.x
      const targetY = stand.y
      const targetZ = stand.z
      const txFloor = Math.floor(targetX)
      const tyFloor = Math.floor(targetY)
      const tzFloor = Math.floor(targetZ)

      if (player._amLavaMap.has(`${txFloor},${tyFloor},${tzFloor}`) ||
          player._amLavaMap.has(`${txFloor},${tyFloor + 1},${tzFloor}`) ||
          player._amLavaMap.has(`${txFloor},${tyFloor - 1},${tzFloor}`)) continue
      if (isLavaInPath(pos, { x: targetX, y: targetY, z: targetZ }, player._amLavaMap)) continue

      const dx = ore.x - pos.x
      const dy = ore.y - pos.y
      const dz = ore.z - pos.z
      const d = dx * dx + dy * dy + dz * dz
      if (d < closestVeinDist) closestVeinDist = d

      if (d < closestPlayerDist) {
        closestPlayerDist = d
        closestSafeOreInVein = ore
      }
    }

    if (!closestSafeOreInVein) continue

    if (vein.length > bestVeinSize) {
      bestVeinSize = vein.length
      bestDist = closestVeinDist
      bestOreInVein = closestSafeOreInVein
      bestVein = vein
    } else if (vein.length === bestVeinSize && closestVeinDist < bestDist) {
      bestDist = closestVeinDist
      bestOreInVein = closestSafeOreInVein
      bestVein = vein
    }
  }

  if (!bestOreInVein || !bestVein) {
    player._amPhase = 'waiting'
    player._waitStart = Date.now()
    syncAmFlags(player)
    return
  }

  bestVein = bestVein.filter(b =>
    b.x !== bestOreInVein.x || b.y !== bestOreInVein.y || b.z !== bestOreInVein.z)
  bestVein.unshift(bestOreInVein)
  player._automineVein = bestVein
  player._amLandOre = { x: bestOreInVein.x, y: bestOreInVein.y, z: bestOreInVein.z }
  player._amTarget = mineStandPos(bestOreInVein)
  prepareInstantTp(player, 'automine')
  player._flyArrive = 'mining'
  player._amPhase = 'flying'
  player._amLastVisited = { key: `${bestOreInVein.x},${bestOreInVein.y},${bestOreInVein.z}`, t: now }
  player._amTpCooldownUntil = now + TP_COOLDOWN_MS
  player._amAtVein = false
  player._amNeedTp = false
  syncAmFlags(player)

  const tpKey = `${bestOreInVein.x},${bestOreInVein.y},${bestOreInVein.z}`
  if (player._amLastTpMsg !== tpKey) {
    player._amLastTpMsg = tpKey
    sendMessage(player, theme.line('AutoMine',
      `§7→ §d${bestOreInVein.name.replace('minecraft:', '')} §7(Vein: ${bestVeinSize}) @ §f${bestOreInVein.x}, ${bestOreInVein.y}, ${bestOreInVein.z}`))
  }
}

function stepFlight (player, authParams) {
  const dest = player._amTarget
  if (!dest) return

  const arriveAs = player._flyArrive || 'mining'
  const reached = instantFlight(player, authParams, dest, player._amRid, {
    arriveDistance: ARRIVE_DISTANCE,
    tickZero: true,
    onGround: arriveAs === 'mining'
  })

  if (!reached) {
    syncAmFlags(player)
    return
  }

  player._amTarget = null
  player._amPos = { ...authParams.position }
  player._amMineAnchor = { ...authParams.position }
  scheduleReleaseInstantTp(player)

  if (arriveAs === 'pickup') {
    player._pickupTarget = null
    player._amBodyClear = false
    player._amHeadClearQueue = []
    if (player._pickupQueue.length) {
      player._amPhase = 'pickup'
    } else {
      player._amAtVein = false
      player._amPhase = 'idle'
      player._amNeedTp = true
    }
  } else {
    player._amPhase = 'mining'
    player._amAtVein = true
    player._miningState = {}
    beginHeadClear(player)
  }

  syncAmFlags(player)
}

function snapMinePosition (player, authParams, block) {
  const rid = player._runtimeId || player._amRid
  if (!rid || !authParams?.position) return
  if (block) applyMiningLook(authParams, miningLookPos(player, authParams), block)
  try {
    player.queue('move_player', {
      runtime_id: Number(rid),
      position: {
        x: authParams.position.x,
        y: authParams.position.y,
        z: authParams.position.z
      },
      pitch: authParams.pitch || 0,
      yaw: authParams.yaw || 0,
      head_yaw: authParams.head_yaw || authParams.yaw || 0,
      mode: 'teleport',
      on_ground: true,
      ridden_runtime_id: 0,
      teleport: { cause: 'unknown', source_entity_type: 0 },
      tick: 0n
    })
  } catch (e) {}
}

function ensureMiningHeld (player, authParams, des) {
  try {
    const { findPickaxeHotbarSlot, ensureAuthMiningHeld } = require('../core/gear-util')
    const slot = findPickaxeHotbarSlot(player)
    if (slot < 0) return
    if (ensureAuthMiningHeld(player, authParams, slot) && des) {
      des._meteorReserialize = true
    }
  } catch (e) {}
}

function breakBlock (player, authParams, target, face, state, breakDuration, des) {
  if (!player || !authParams || !target || !state) return false

  const now = Date.now()
  const pos = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) }
  let currentActions = []

  applyMiningLook(authParams, miningLookPos(player, authParams), target)

  if (!state.startedAt) {
    state.startedAt = now
    state.stoppedSent = false
    snapMinePosition(player, authParams, target)
    queuePickaxeSwing(player)
    currentActions = [
      { action: 'start_break', position: pos, face },
      { action: 'crack_break', position: pos, face }
    ]
  } else if (!state.stoppedSent && (now - state.startedAt) >= breakDuration) {
    state.stoppedSent = true
    currentActions = [
      { action: 'stop_break', position: pos, face },
      { action: 'crack_break', position: pos, face }
    ]
  } else {
    currentActions = [{ action: 'crack_break', position: pos, face }]
  }

  if (authParams.input_data && typeof authParams.input_data === 'object') {
    authParams.input_data.block_action = true
    authParams.input_data.block_breaking_delay_enabled = true
  }

  authParams.block_action = currentActions
  ensureMiningHeld(player, authParams, des)
  if (des) des._meteorReserialize = true

  for (const act of currentActions) {
    sendPlayerAction(player, act.action, act.position, act.face)
  }

  return state.stoppedSent
}

function sendPlayerAction (player, actionName, position, face = 1) {
  const actionId = ACTION_MAP[actionName]
  const rid = player._runtimeId || player._amRid
  if (actionId === undefined || rid == null || !player.upstream) return
  const pkt = {
    runtime_entity_id: BigInt(rid),
    action: actionId,
    position,
    result_position: { x: position.x, y: position.y, z: position.z },
    face
  }
  setImmediate(() => {
    try { player.upstream.queue('player_action', pkt) } catch (e) {}
  })
}

function scanChunkForBlocks (params, filter) {
  const chunkX = params.x
  const chunkZ = params.z
  const subChunkCount = params.sub_chunk_count
  const payload = params.payload
  if (!payload || subChunkCount <= 0) return { ores: [], lava: [] }
  const ores = []
  const lava = []
  let off = 0
  for (let sci = 0; sci < subChunkCount; sci++) {
    if (off >= payload.length) break
    const sub = parseSubChunk(payload, off)
    if (!sub) break
    off = sub.end
    const subY = sub.subY !== undefined ? sub.subY : (sci - 4)
    extractBlocksFromSub(sub, chunkX, chunkZ, subY, ores, lava, filter)
  }
  return { ores, lava }
}

function isLavaInPath (start, end, lavaMap) {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const dz = end.z - start.z
  const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))) * 2
  for (let i = 0; i <= steps; i++) {
    const r = steps === 0 ? 0 : i / steps
    const px = Math.floor(start.x + dx * r)
    const py = Math.floor(start.y + dy * r)
    const pz = Math.floor(start.z + dz * r)
    for (let xOff = -1; xOff <= 1; xOff++) {
      for (let yOff = -1; yOff <= 1; yOff++) {
        for (let zOff = -1; zOff <= 1; zOff++) {
          if (lavaMap.has(`${px + xOff},${py + yOff},${pz + zOff}`)) return true
        }
      }
    }
  }
  return false
}

function extractBlocksFromSub (sub, chunkX, chunkZ, subY, oresOut, lavaOut, filter) {
  const baseY = subY * 16
  for (let layerIdx = 0; layerIdx < sub.layers.length; layerIdx++) {
    const layer = sub.layers[layerIdx]
    if (!layer || layer.indices.length !== 4096 || layer.palette.length === 0) continue

    for (let i = 0; i < 4096; i++) {
      const block = layer.palette[layer.indices[i]]
      if (!block || !block.name) continue

      const lx = (i >> 8) & 0xF
      const lz = (i >> 4) & 0xF
      const ly = i & 0xF
      const worldX = chunkX * 16 + lx
      const worldY = baseY + ly
      const worldZ = chunkZ * 16 + lz

      let bName = block.name
      if (bName.startsWith('minecraft:')) bName = bName.split(':')[1]

      if (layerIdx === 0) {
        let isTarget = false
        if (filter) {
          if (bName === filter || block.name === filter || bName.includes(filter)) {
            isTarget = true
          }
        } else if (ORE_NAMES.has(block.name)) {
          isTarget = true
        }

        if (isTarget) {
          oresOut.push({ x: worldX, y: worldY, z: worldZ, name: block.name })
        }
      }

      if (LAVA_NAMES.has(block.name)) {
        lavaOut.push(`${worldX},${worldY},${worldZ}`)
      }
    }
  }
}

function parseSubChunk (buf, off) {
  if (off >= buf.length) return null
  const version = buf.readUInt8(off++)
  let layerCount
  let subY
  if (version === 1) layerCount = 1
  else if (version === 8) {
    if (off >= buf.length) return null
    layerCount = buf.readUInt8(off++)
  } else if (version === 9) {
    if (off + 1 >= buf.length) return null
    layerCount = buf.readUInt8(off++)
    subY = buf.readInt8(off++)
  } else return null
  const layers = []
  for (let i = 0; i < layerCount; i++) {
    const layer = parseStorageLayer(buf, off)
    if (!layer) return null
    off = layer.end
    layers.push(layer)
  }
  return { version, subY, layers, end: off }
}

function parseStorageLayer (buf, off) {
  if (off >= buf.length) return null
  const flags = buf.readUInt8(off++)
  const bpb = flags >> 1
  const isRuntime = (flags & 1) === 1
  let indices
  if (bpb === 0) {
    indices = new Array(4096).fill(0)
  } else {
    const blocksPerWord = Math.floor(32 / bpb)
    const wordCount = Math.ceil(4096 / blocksPerWord)
    if (off + wordCount * 4 > buf.length) return null
    indices = new Array(4096)
    const mask = (1 << bpb) - 1
    let bi = 0
    for (let w = 0; w < wordCount; w++) {
      const word = buf.readUInt32LE(off)
      off += 4
      for (let b = 0; b < blocksPerWord && bi < 4096; b++) {
        indices[bi++] = (word >> (bpb * b)) & mask
      }
    }
  }
  let palSize
  if (isRuntime) {
    const v = readVarInt(buf, off)
    if (!v) return null
    palSize = v.value
    off = v.end
  } else {
    if (off + 4 > buf.length) return null
    palSize = buf.readInt32LE(off)
    off += 4
  }
  if (palSize < 0 || palSize > 4096) return null
  const palette = []
  for (let i = 0; i < palSize; i++) {
    if (isRuntime) {
      const v = readZigzagVarintChunk(buf, off)
      if (!v) return null
      const entry = (RUNTIME_ID_TO_NAME && v.value >= 0 && v.value < RUNTIME_ID_TO_NAME.length)
        ? RUNTIME_ID_TO_NAME[v.value] : null
      const name = entry ? (typeof entry === 'string' ? entry : entry.name) : null
      palette.push({ name: name || ('runtime:' + v.value) })
      off = v.end
    } else {
      const entry = readNbtCompound(buf, off)
      if (!entry) return null
      palette.push(entry.block)
      off = entry.end
    }
  }
  return { bpb, isRuntime, indices, palette, end: off }
}

function readVarInt (buf, off) {
  let value = 0
  let shift = 0
  let n = 0
  while (true) {
    if (off + n >= buf.length || n > 5) return null
    const byte = buf.readUInt8(off + n)
    n++
    value |= (byte & 0x7F) << shift
    shift += 7
    if ((byte & 0x80) === 0) break
  }
  return { value, end: off + n }
}

function readZigzagVarintChunk (buf, off) {
  const v = readVarInt(buf, off)
  if (!v) return null
  return { value: (v.value >>> 1) ^ -(v.value & 1), end: v.end }
}

function readNbtCompound (buf, off) {
  try {
    const proto = nbt.protos && nbt.protos.little
    if (!proto) return null
    const slice = buf.slice(off)
    const result = proto.parsePacketBuffer('nbt', slice)
    const consumed = result && result.metadata && result.metadata.size
    if (!consumed || consumed > slice.length) return null
    let blockName = 'unknown'
    try {
      const s = nbt.simplify(result.data)
      if (s && typeof s.name === 'string') blockName = s.name
    } catch (e) {
      const root = result.data && result.data.value
      if (root && root.name && typeof root.name.value === 'string') blockName = root.name.value
    }
    return { block: { name: blockName }, end: off + consumed }
  } catch (e) { return null }
}

function showNearest (player, filter) {
  if (!player._amOreMap || player._amOreMap.size === 0) {
    sendMessage(player, theme.error('No tracked blocks yet.'))
    return
  }
  const pos = player._amPos || { x: 0, y: 0, z: 0 }
  let entries = [...player._amOreMap.values()]
  if (filter && filter !== 'all') entries = entries.filter(o => o.name.includes(filter))
  if (entries.length === 0) {
    sendMessage(player, theme.error(`No blocks matching "${filter}".`))
    return
  }
  entries = entries
    .map(o => ({ ...o, dist: Math.hypot(o.x - pos.x, o.y - pos.y, o.z - pos.z) }))
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 15)
  const lines = [theme.heading(`Ores${filter ? ` (${filter})` : ''}`)]
  for (const o of entries) {
    lines.push(`  §d${o.name.replace('minecraft:', '')} §7@ §f${o.x}, ${o.y}, ${o.z} §8(${Math.floor(o.dist)}m)`)
  }
  sendMessage(player, lines.join('\n'))
}