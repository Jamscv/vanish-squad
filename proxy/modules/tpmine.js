'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { bindWorldBridge, requestProxySubchunks } = require('../world-bridge.cjs')
const {
  EYE_HEIGHT,
  calcLookAt,
  resolveProxyItemName,
  bindAuthPipeline,
  emitUpstreamAuthStep,
  sendClientMovePlayer
} = require('../core/auth-pipeline.cjs')

const HARD_OR_PROTECTED = new Set([
  'bedrock', 'barrier', 'command_block', 'chain_command_block', 'repeating_command_block',
  'end_portal_frame', 'end_portal', 'portal', 'obsidian', 'crying_obsidian', 'reinforcing_table',
  'reinforced_deepslate', 'chest', 'trapped_chest', 'ender_chest', 'shulker_box'
])

const ORE_TYPE_OPTIONS = [
  { id: 'all', label: 'Todos los minerales' },
  { id: 'diamond', label: 'Diamante' },
  { id: 'ancient_debris', label: 'Escombros ancestrales' },
  { id: 'emerald', label: 'Esmeralda' },
  { id: 'iron', label: 'Hierro' },
  { id: 'gold', label: 'Oro' },
  { id: 'coal', label: 'Carbón' },
  { id: 'lapis', label: 'Lapislázuli' },
  { id: 'redstone', label: 'Redstone' },
  { id: 'copper', label: 'Cobre' },
  { id: 'quartz', label: 'Cuarzo' }
]

const PICKAXE_SCORES = {
  netherite_pickaxe: 120,
  diamond_pickaxe: 100,
  iron_pickaxe: 80,
  stone_pickaxe: 60,
  golden_pickaxe: 50,
  wooden_pickaxe: 35
}

function isBreakableBlock (info) {
  if (!info || !info.solid) return false
  const n = String(info.name || '').toLowerCase().replace(/^minecraft:/, '')
  if (!n || HARD_OR_PROTECTED.has(n)) return false
  if (n.includes('lava') || n.includes('water') || n.includes('fire')) return false
  return true
}

function computeBreakDurationMs (player, info) {
  const n = String(info?.name || '').toLowerCase()
  const slot = player._proxySelectedSlot ?? 0
  const item = player._proxyInventory?.get(slot)
  const itemName = resolveProxyItemName(player, item)
  let toolMult = 1.0
  if (itemName.includes('netherite_pickaxe')) toolMult = 0.25
  else if (itemName.includes('diamond_pickaxe')) toolMult = 0.30
  else if (itemName.includes('iron_pickaxe')) toolMult = 0.42
  else if (itemName.includes('stone_pickaxe')) toolMult = 0.58
  else if (itemName.includes('golden_pickaxe')) toolMult = 0.28

  let base = 850
  if (n.includes('deepslate')) base = 1550
  else if (n.includes('ancient_debris')) base = 2200
  else if (n.includes('diamond') || n.includes('emerald') || n.includes('gold') || n.includes('iron')) base = 1050
  else if (n.includes('dirt') || n.includes('sand') || n.includes('gravel') || n.includes('netherrack')) base = 420
  return Math.max(240, Math.min(3500, Math.round(base * toolMult)))
}

function autoSelectBestPickaxe (player) {
  if (!player?.upstream || player._runtimeId == null || !player._proxyInventory) return
  let bestSlot = null
  let bestScore = 0
  let bestItem = null
  for (const [slot, item] of player._proxyInventory) {
    if (slot > 8 || !item || !item.network_id) continue
    const name = resolveProxyItemName(player, item)
    const sc = PICKAXE_SCORES[name] || (name.includes('pickaxe') ? 45 : 0)
    if (sc > bestScore) {
      bestScore = sc
      bestSlot = slot
      bestItem = item
    }
  }
  if (bestSlot != null && bestSlot !== player._proxySelectedSlot) {
    player._proxySelectedSlot = bestSlot
    try {
      player.upstream.queue('mob_equipment', {
        runtime_entity_id: BigInt(player._runtimeId),
        item: bestItem,
        slot: bestSlot,
        selected_slot: bestSlot,
        window_id: 'inventory'
      })
      player.queue('mob_equipment', {
        runtime_entity_id: BigInt(player._runtimeId),
        item: bestItem,
        slot: bestSlot,
        selected_slot: bestSlot,
        window_id: 'inventory'
      })
    } catch (_) {}
  }
}

function pickFaceToward (eyePos, bx, by, bz) {
  const dx = (bx + 0.5) - eyePos.x
  const dy = (by + 0.5) - eyePos.y
  const dz = (bz + 0.5) - eyePos.z
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz)
  if (ay >= ax && ay >= az) return dy > 0 ? 0 : 1
  if (ax >= az) return dx > 0 ? 4 : 5
  return dz > 0 ? 2 : 3
}

function findSuffocatingBlock (world, pos, skipKeys) {
  if (!world?.isReady || !pos) return null
  const offsets = [[0, 0], [-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]]
  const yLevels = [pos.y + 1.62, pos.y + 1.74, pos.y + 1.25, pos.y + 0.85, pos.y + 0.25]
  for (const py of yLevels) {
    for (const [ox, oz] of offsets) {
      const b = world.getBlockInfo(pos.x + ox, py, pos.z + oz)
      if (!b || !b.solid) continue
      const k = `${b.x},${b.y},${b.z}`
      if (skipKeys && skipKeys.has(k)) continue
      if (isBreakableBlock(b)) return b
    }
  }
  return null
}

function findDirectObstruction (world, eyePos, targetCenter, ignoreBlock, skipKeys) {
  if (!world?.isReady) return null
  const dx = targetCenter.x - eyePos.x
  const dy = targetCenter.y - eyePos.y
  const dz = targetCenter.z - eyePos.z
  const dist = Math.hypot(dx, dy, dz)
  if (dist <= 0.4) return null
  const ux = dx / dist, uy = dy / dist, uz = dz / dist
  for (let d = 0.28; d <= dist - 0.25; d += 0.28) {
    const b = world.getBlockInfo(eyePos.x + ux * d, eyePos.y + uy * d, eyePos.z + uz * d)
    if (!b || !b.solid) continue
    if (ignoreBlock && b.x === ignoreBlock.x && b.y === ignoreBlock.y && b.z === ignoreBlock.z) continue
    const k = `${b.x},${b.y},${b.z}`
    if (skipKeys && skipKeys.has(k)) continue
    if (isBreakableBlock(b) && !world.isHazardAround(b.x, b.y, b.z)) return b
  }
  return null
}

function findNextVeinOre (world, origin, patterns, skipKeys) {
  if (!world || !origin) return null
  let best = null
  let bestDist = Infinity
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue
        const x = origin.x + dx
        const y = origin.y + dy
        const z = origin.z + dz
        const key = `${x},${y},${z}`
        if (skipKeys && skipKeys.has(key)) continue
        const info = world.getBlockInfo(x, y, z)
        if (!info || !info.solid || !patterns.has(info.name)) continue
        if (world.isHazardAround(x, y, z)) continue
        const d = Math.hypot(dx, dy, dz)
        if (d < bestDist) {
          bestDist = d
          best = { key, x, y, z, name: info.name }
        }
      }
    }
  }
  return best
}

function sendBreakPackets (player, actionName, coords, face, feetPos, rot) {
  const myRid = player._runtimeId
  if (!player?.upstream || myRid == null) return
  try {
    player.upstream.queue('player_action', {
      runtime_entity_id: BigInt(myRid),
      action: actionName,
      position: coords,
      result_position: coords,
      face
    })
  } catch (_) {}

  const authAction = actionName === 'crack_break'
    ? (player._proxyServerAuthBreaking ? 'continue_break' : 'crack_break')
    : actionName

  emitUpstreamAuthStep(player, {
    feetPos,
    rot,
    delta: { x: 0, y: 0, z: 0 },
    inputData: {},
    blockActions: [{ action: authAction, position: coords, face }],
    syncClient: false
  })
}

function tickProxyBlockBreak (player, blockInfo) {
  const world = player._proxyWorld
  const pos = player._proxyServerPos || player._proxyClientPos
  if (!world || !pos || !blockInfo) return 'abort'

  autoSelectBestPickaxe(player)
  const now = Date.now()
  const key = `${blockInfo.x},${blockInfo.y},${blockInfo.z}`
  const live = world.getBlockInfo(blockInfo.x, blockInfo.y, blockInfo.z)
  if (!live || !live.solid) {
    player._tpmineBreakJob = null
    return 'done'
  }

  const eyePos = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }
  const rot = calcLookAt(eyePos, { x: blockInfo.x + 0.5, y: blockInfo.y + 0.5, z: blockInfo.z + 0.5 })
  const face = pickFaceToward(eyePos, blockInfo.x, blockInfo.y, blockInfo.z)
  const coords = { x: blockInfo.x, y: blockInfo.y, z: blockInfo.z }

  let job = player._tpmineBreakJob
  if (!job || job.key !== key) {
    const durationMs = computeBreakDurationMs(player, live)
    job = {
      key,
      coords,
      face,
      name: live.name,
      startedAt: now,
      lastCrackAt: now,
      durationMs,
      sentBreak: false,
      verifyUntil: 0
    }
    player._tpmineBreakJob = job
    sendBreakPackets(player, 'start_break', coords, face, pos, { ...rot, head_yaw: rot.yaw })
    try {
      const sw = { action_id: 'swing_arm', runtime_entity_id: BigInt(player._runtimeId), data: 0, has_swing_source: false, hand: 0 }
      player.upstream.queue('animate', sw)
      player.queue('animate', sw)
    } catch (_) {}
    return 'breaking'
  }

  if (job.sentBreak) {
    if (now >= job.verifyUntil) {
      // Optimistically clear local cache & skip for 20s if server rejected or broke silently
      player._tpmineSkipUntil.set(key, now + 18000)
      player._tpmineBreakJob = null
      return 'done'
    }
    return 'breaking'
  }

  if (now - job.lastCrackAt >= 90) {
    job.lastCrackAt = now
    sendBreakPackets(player, 'crack_break', coords, face, pos, { ...rot, head_yaw: rot.yaw })
    try {
      const sw = { action_id: 'swing_arm', runtime_entity_id: BigInt(player._runtimeId), data: 0, has_swing_source: false, hand: 0 }
      player.upstream.queue('animate', sw)
      player.queue('animate', sw)
    } catch (_) {}
  }

  if (now >= job.startedAt + job.durationMs) {
    sendBreakPackets(player, 'stop_break', coords, face, pos, { ...rot, head_yaw: rot.yaw })
    if (player._proxyServerAuthBreaking) {
      emitUpstreamAuthStep(player, {
        feetPos: pos,
        rot: { ...rot, head_yaw: rot.yaw },
        delta: { x: 0, y: 0, z: 0 },
        blockActions: [{ action: 'predict_destroy_block', position: coords, face }],
        syncClient: false
      })
    } else {
      try {
        const slot = player._proxySelectedSlot ?? 0
        player.upstream.queue('inventory_transaction', {
          transaction: {
            legacy: { legacy_request_id: 0 },
            transaction_type: 'item_use',
            actions: [],
            transaction_data: {
              action_type: 'break_block',
              block_position: coords,
              face,
              hotbar_slot: slot,
              held_item: player._proxyInventory?.get(slot) || { network_id: 0 },
              player_pos: eyePos,
              click_pos: { x: 0.5, y: 0.5, z: 0.5 },
              block_runtime_id: live.stateId || 0
            }
          }
        })
      } catch (_) {}
    }
    job.sentBreak = true
    job.verifyUntil = now + 900
  }

  return 'breaking'
}

function stepMoveToward (player, targetFeet, maxStep) {
  const cur = player._proxyServerPos || player._proxyClientPos
  if (!cur || !targetFeet) return false
  const dx = targetFeet.x - cur.x
  const dy = targetFeet.y - cur.y
  const dz = targetFeet.z - cur.z
  const dist = Math.hypot(dx, dy, dz)
  if (dist < 0.05) return true

  const step = Math.min(maxStep, dist)
  const ratio = step / dist
  const next = {
    x: cur.x + dx * ratio,
    y: cur.y + dy * ratio,
    z: cur.z + dz * ratio
  }
  const rot = calcLookAt({ x: next.x, y: next.y + EYE_HEIGHT, z: next.z }, { x: targetFeet.x, y: targetFeet.y + 0.5, z: targetFeet.z })
  emitUpstreamAuthStep(player, {
    feetPos: next,
    rot: { ...rot, head_yaw: rot.yaw },
    delta: { x: next.x - cur.x, y: next.y - cur.y, z: next.z - cur.z },
    inputData: { sprinting: true },
    syncClient: true,
    moveMode: dist > 1.5 ? 'teleport' : 'normal',
    onGround: true
  })
  player._proxyClientPos = { ...next }
  return step >= dist - 0.05
}

function tpMineTick (player) {
  if (!player?.upstream || player._runtimeId == null) return
  const world = player._proxyWorld
  const pos = player._proxyServerPos || player._proxyClientPos
  if (!player._tpmineEnabled) {
    player._tpmineActiveHijack = false
    if (player._tpmineState !== 'idle') {
      player._tpmineState = 'idle'
      player._tpmineTarget = null
      player._tpmineBreakJob = null
      player._tpmineLastAction = 'Inactivo'
    }
    return
  }
  if (!world || !pos) return

  const now = Date.now()
  if (now - (player._tpmineLastSubchunkAt || 0) > 1600) {
    player._tpmineLastSubchunkAt = now
    requestProxySubchunks(player, true)
  }
  if (!world.isReady) world.verifyAt(pos)

  for (const [k, exp] of player._tpmineSkipUntil) {
    if (now >= exp) player._tpmineSkipUntil.delete(k)
  }

  player._tpmineActiveHijack = true
  const hopLimit = Math.max(2.0, Math.min(6.0, Number(player._tpmineTpHop) || (player._disablerEnabled ? 5.0 : 3.8)))

  // 0. Anti-Asfixia incondicional
  const sufBlock = findSuffocatingBlock(world, pos, player._tpmineSkipUntil)
  if (sufBlock) {
    player._tpmineState = 'suffocating'
    player._tpmineLastAction = `Anti-Asfixia: ${sufBlock.name}`
    const pocket = world.findNearestOpenPocket(pos, 3)
    if (pocket && pocket.dist <= hopLimit && player._tpmineTpEnabled !== false) {
      stepMoveToward(player, pocket, hopLimit)
      return
    }
    const res = tickProxyBlockBreak(player, sufBlock)
    if (res === 'done') player._tpmineSkipUntil.set(`${sufBlock.x},${sufBlock.y},${sufBlock.z}`, now + 5000)
    return
  }

  // 1. Pickup spot sync after breaking an ore
  if (player._tpminePickupSpot) {
    if (now > (player._tpminePickupUntil || 0)) {
      player._tpminePickupSpot = null
    } else {
      player._tpmineState = 'pickup'
      player._tpmineLastAction = 'Recogiendo mineral...'
      const arrived = stepMoveToward(player, player._tpminePickupSpot, hopLimit)
      if (arrived) {
        if (!player._tpminePickupArrivedAt) player._tpminePickupArrivedAt = now
        if (now - player._tpminePickupArrivedAt >= 320) {
          player._tpminePickupSpot = null
          player._tpminePickupArrivedAt = 0
        }
      }
      return
    }
  }

  // 2. Ore pattern resolution & target selection
  const oresList = Array.isArray(player._tpmineOres) && player._tpmineOres.length ? player._tpmineOres : ['all']
  const patterns = world.expandOrePatterns(oresList)
  const radius = Math.max(16, Math.min(96, Number(player._tpmineRadius) || 48))

  if (player._tpmineTarget) {
    const t = player._tpmineTarget
    const live = world.getBlockInfo(t.x, t.y, t.z)
    if (!live || !live.solid || !patterns.has(live.name)) {
      const veinNext = findNextVeinOre(world, t, patterns, player._tpmineSkipUntil)
      player._tpmineTarget = veinNext
      player._tpmineBreakJob = null
    }
  }

  if (!player._tpmineTarget) {
    const ores = world.findNearestOres(pos, oresList, radius, player._tpmineSkipUntil, 1)
    const found = Array.isArray(ores) && ores.length ? ores[0] : null
    if (!found) {
      player._tpmineState = 'scanning'
      player._tpmineLastAction = `Escaneando menas (${world.chunkCount || 0} chunks)...`
      player._tpmineActiveHijack = false
      return
    }
    player._tpmineTarget = found
  }

  const target = player._tpmineTarget
  const standPos = world.findSafeStandPosNearBlock(target.x, target.y, target.z, pos) || {
    x: target.x + 0.5,
    y: target.y,
    z: target.z + 0.5
  }

  const eyePos = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }
  const oreCenter = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 }
  const distToOre = Math.hypot(oreCenter.x - eyePos.x, oreCenter.y - eyePos.y, oreCenter.z - eyePos.z)

  if (distToOre > 4.2) {
    player._tpmineState = 'moving'
    player._tpmineLastAction = `TP-Hop → ${target.name} (${distToOre.toFixed(1)}b)`
    if (player._tpmineTpEnabled !== false) {
      stepMoveToward(player, standPos, hopLimit)
    } else {
      stepMoveToward(player, standPos, 0.38)
    }
    return
  }

  // Within mining reach — check direct obstruction
  const blocker = findDirectObstruction(world, eyePos, oreCenter, target, player._tpmineSkipUntil)
  if (blocker) {
    player._tpmineState = 'mining'
    player._tpmineLastAction = `Abriendo paso (${blocker.name})`
    tickProxyBlockBreak(player, blocker)
    return
  }

  player._tpmineState = 'mining'
  player._tpmineLastAction = `Picando ${target.name} (${target.x}, ${target.y}, ${target.z})`
  const targetInfo = world.getBlockInfo(target.x, target.y, target.z) || { ...target, solid: true }
  const res = tickProxyBlockBreak(player, targetInfo)
  if (res === 'done') {
    player._tpmineMinedCount = (player._tpmineMinedCount || 0) + 1
    player._tpmineSkipUntil.set(target.key, now + 8000)
    if (player._oreTracker?.map) player._oreTracker.map.delete(target.key)
    player._tpminePickupSpot = standPos
    player._tpminePickupUntil = now + 1100
    player._tpminePickupArrivedAt = 0

    const nextVein = findNextVeinOre(world, target, patterns, player._tpmineSkipUntil)
    player._tpmineTarget = nextVein
  }
}

module.exports = {
  name: 'TPMine',
  description: 'Autonomous TP-Mine with chunk ore scanner, anti-suffocation, vein chaining & pickup sync.',
  category: 'World',
  typeOptions: ORE_TYPE_OPTIONS,
  onPlayer (player, relay, config) {
    bindAuthPipeline(player)
    bindWorldBridge(player, config?.get?.('proxy.version'))
    if (player._tpmineBound) return
    player._tpmineBound = true

    if (player._tpmineEnabled === undefined) player._tpmineEnabled = false
    if (player._tpmineTpEnabled === undefined) player._tpmineTpEnabled = true
    if (player._tpmineTpHop === undefined) player._tpmineTpHop = 4.0
    if (player._tpmineRadius === undefined) player._tpmineRadius = 48
    if (!Array.isArray(player._tpmineOres)) player._tpmineOres = ['all']
    player._tpmineState = 'idle'
    player._tpmineMinedCount = player._tpmineMinedCount || 0
    player._tpmineTarget = null
    player._tpmineBreakJob = null
    player._tpmineSkipUntil = new Map()
    player._tpmineLastAction = 'Inactivo'
    player._tpmineActiveHijack = false

    // Prevent stale client position from fighting proxy TP-Mine hops
    player.on('serverbound', (data, des) => {
      if (data.name !== 'player_auth_input' || !data.params) return
      if (!player._tpmineEnabled || !player._tpmineActiveHijack) return
      if (player._proxyServerPos) {
        data.params.position = {
          x: player._proxyServerPos.x,
          y: player._proxyServerPos.y + EYE_HEIGHT,
          z: player._proxyServerPos.z
        }
        data.params.delta = { x: 0, y: 0, z: 0 }
      }
      // Also prevent client position cache from overwriting proxy position
      player._proxyClientPos = player._proxyServerPos ? { ...player._proxyServerPos } : player._proxyClientPos
      if (des) des._tpminePinned = true
    })

    const mineTimer = setInterval(() => tpMineTick(player), 50)
    player.once('close', () => clearInterval(mineTimer))
  },
  onEnable () {
    const handleCmd = (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      const val = args[1]
      if (cmd === 'on' || cmd === 'off') {
        player._tpmineEnabled = cmd === 'on'
        player._amEnabled = player._tpmineEnabled
        return sendMessage(player, theme.toggle('TP-Mine', player._tpmineEnabled))
      }
      if (cmd === 'tp') {
        player._tpmineTpEnabled = val ? (val === 'on' || val === 'true') : !player._tpmineTpEnabled
        return sendMessage(player, theme.line('TP-Mine', `TP Hop: ${player._tpmineTpEnabled ? 'ON' : 'OFF'}`))
      }
      if (cmd === 'radius') {
        player._tpmineRadius = Math.max(16, Math.min(96, parseInt(val, 10) || 48))
        return sendMessage(player, theme.line('TP-Mine', `Radius §f${player._tpmineRadius}b`))
      }
      if (cmd === 'hop') {
        player._tpmineTpHop = Math.max(2, Math.min(6, parseFloat(val) || 4.0))
        return sendMessage(player, theme.line('TP-Mine', `Hop §f${player._tpmineTpHop}b`))
      }
      if (cmd === 'ores' && val) {
        player._tpmineOres = String(val).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
        player._tpmineTarget = null
        return sendMessage(player, theme.line('TP-Mine', `Ores: §f${player._tpmineOres.join(', ')}`))
      }
      player._tpmineEnabled = !player._tpmineEnabled
      player._amEnabled = player._tpmineEnabled
      sendMessage(player, theme.toggle('TP-Mine', player._tpmineEnabled))
    }
    registerCommand('tpmine', 'Toggle or configure autonomous TP-Mine', handleCmd, {
      action: { type: 'enum', enumName: 'TPMineAction', values: ['on', 'off', 'tp', 'radius', 'hop', 'ores'], optional: true },
      value: { type: 'string', optional: true }
    })
  }
}
