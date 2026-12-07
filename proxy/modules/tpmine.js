'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { emptyItemNew, normalizeItemNew } = require('../core/infreach/packet-compat')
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
const FOOD_SCORES = new Map([
  ['golden_apple', 120], ['appleenchanted', 200], ['cooked_beef', 70], ['cooked_porkchop', 68],
  ['cooked_mutton', 62], ['cooked_salmon', 58], ['cooked_chicken', 54], ['cooked_cod', 52],
  ['bread', 48], ['baked_potato', 45], ['golden_carrot', 85], ['carrot', 30], ['apple', 28],
  ['potato', 22], ['dried_kelp', 15]
])
const VEIN_DIRECTIONS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

function connectedVeinSize (world, start, patterns, stopAt = 1) {
  if (!world?.isReady || !start || !(patterns instanceof Set)) return 0
  const first = world.getBlockInfo(start.x, start.y, start.z)
  if (!first?.solid || !patterns.has(String(first.name).replace(/^minecraft:/, ''))) return 0
  const queue = [{ x: start.x, y: start.y, z: start.z }]
  const visited = new Set([`${start.x},${start.y},${start.z}`])
  for (let i = 0; i < queue.length; i++) {
    if (queue.length >= stopAt) return queue.length
    const block = queue[i]
    for (const [dx, dy, dz] of VEIN_DIRECTIONS) {
      const x = block.x + dx, y = block.y + dy, z = block.z + dz
      const key = `${x},${y},${z}`
      if (visited.has(key)) continue
      visited.add(key)
      const neighbor = world.getBlockInfo(x, y, z)
      if (neighbor?.solid && patterns.has(String(neighbor.name).replace(/^minecraft:/, ''))) queue.push({ x, y, z })
    }
  }
  return queue.length
}

function autoEatTick (player, now = Date.now()) {
  if (!player._amAutoEat || !player.upstream || player._runtimeId == null || !player._proxyInventory) return false
  if (player._tpmineEatingUntil > now) {
    if (now >= player._tpmineEatingStartedAt + 1900) {
    try {
        const pos = player._proxyServerPos || player._proxyClientPos || { x: 0, y: 64, z: 0 }
        player.upstream.queue('inventory_transaction', { transaction: {
          legacy: { legacy_request_id: 0 }, transaction_type: 'item_release', actions: [],
          transaction_data: { action_type: 'consume', hotbar_slot: player._tpmineEatingSlot,
            held_item: player._tpmineEatingItem, head_pos: { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }, hand: 'main_hand' }
        } })
      } catch (_) {}
      player._tpmineEatingUntil = 0
      player._tpmineEatCooldown = now + 1200
    }
    return true
  }
  if (now < (player._tpmineEatCooldown || 0)) return false
  const hunger = Number(player._proxyHunger ?? 20)
  const health = Number(player._proxyHealth ?? 20)
  const needHeal = health > 0 && health <= Number(player._tpmineMinHealth || 8) + 2
  if (!needHeal && hunger > Number(player._amEatAtHunger || 16)) return false
  if (hunger >= 20 && !needHeal) return false
  let best = null
  for (const [slot, item] of player._proxyInventory) {
    if (slot > 8 || !item?.network_id) continue
    const name = resolveProxyItemName(player, item).replace(/^minecraft:/, '')
    const golden = name.includes('golden_apple') || name === 'appleenchanted'
    if (!needHeal && golden) continue
    const score = FOOD_SCORES.get(name) || (name.includes('cooked_') ? 50 : 0)
    if (!score || (needHeal && !name.includes('golden_apple') && name !== 'appleenchanted')) continue
    if (!best || score > best.score) best = { slot, item, score }
  }
  if (!best) return false
  const pos = player._proxyServerPos || player._proxyClientPos || { x: 0, y: 64, z: 0 }
  const eye = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }
  const wire = best.item
  try {
    player.upstream.queue('mob_equipment', { runtime_entity_id: BigInt(player._runtimeId), item: wire, slot: best.slot, selected_slot: best.slot, window_id: 'inventory' })
    player._proxySelectedSlot = best.slot
    player._tpmineEatingSlot = best.slot
    player._tpmineEatingItem = wire
    player._tpmineEatingStartedAt = now
    player._tpmineEatingUntil = now + 2200
    clearTimeout(player._tpmineEatStartTimer)
    player._tpmineEatStartTimer = setTimeout(() => {
      if (!player.upstream || player._tpmineEatingSlot !== best.slot) return
      try {
        emitUpstreamAuthStep(player, { feetPos: player._proxyServerPos || pos, rot: player._proxyRot, inputData: { start_using_item: true }, syncClient: false })
        player.upstream.queue('inventory_transaction', { transaction: {
          legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [],
          transaction_data: { action_type: 'click_air', trigger_type: 'player_input', block_position: { x: 0, y: 0, z: 0 }, face: 255,
            hotbar_slot: best.slot, hand: 'main_hand', held_item: wire, player_pos: { x: eye.x, y: eye.y, z: eye.z },
            click_pos: { x: 0, y: 0, z: 0 }, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' }
        } })
      } catch (_) { player._tpmineEatingUntil = 0 }
    }, 60)
    return true
  } catch (_) {
    player._tpmineEatingUntil = 0
    return false
  }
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
  const haste = Math.max(0, Math.min(2, Number(player._proxyHasteAmplifier) + 1))
  if (haste) toolMult *= Math.max(0.45, 1 - (0.16 * haste))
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
  const yLevels = [pos.y + 1.62, pos.y + 1.74, pos.y + 1.25, pos.y + 0.85]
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

function reportBreakPacketError (player, packetName, error) {
  const message = error instanceof Error ? error.message : String(error)
  player?._tpmineLogger?.warn?.(`[TP-Mine] ${packetName} encode/send failed: ${message}`)
  if (player) player._tpmineLastAction = `Error enviando ${packetName}`
}

function sendBreakPackets (player, actionName, coords, face, feetPos, rot, extraAuthActions = null) {
  const myRid = player._runtimeId
  if (!player?.upstream || myRid == null) return false
  let playerActionSent = false
  try {
    player.upstream.queue('player_action', {
      runtime_entity_id: BigInt(myRid),
      action: actionName,
      position: coords,
      result_position: coords,
      face
    })
    playerActionSent = true
  } catch (error) {
    reportBreakPacketError(player, `player_action/${actionName}`, error)
  }

  const authAction = actionName === 'crack_break'
    ? (player._proxyServerAuthBreaking ? 'continue_break' : 'crack_break')
    : actionName
  const blockActions = [{ action: authAction, position: coords, face }]
  if (Array.isArray(extraAuthActions)) blockActions.push(...extraAuthActions)

  const authSent = emitUpstreamAuthStep(player, {
    feetPos,
    rot,
    delta: { x: 0, y: 0, z: 0 },
    inputData: {},
    blockActions,
    syncClient: false
  })
  if (!authSent) reportBreakPacketError(player, 'player_auth_input/block_action', 'no se pudo encolar el estado autenticado')
  return playerActionSent || authSent
}

function getHeldBreakItemWire (player) {
  const slot = player._proxySelectedSlot ?? 0
  const item = player._proxyInventory?.get(slot)
  if (item && item.network_id) {
    try { return normalizeItemNew(item) } catch (error) { reportBreakPacketError(player, 'held_item', error) }
  }
  return emptyItemNew()
}

function sendFallbackBreakTx (player, coords, face, eyePos, stateId) {
  if (!player?.upstream) return false
  const slot = player._proxySelectedSlot ?? 0
  try {
    player.upstream.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: 'break_block',
          trigger_type: 'player_input',
          block_position: coords,
          face,
          hotbar_slot: slot,
          hand: 'main_hand',
          held_item: getHeldBreakItemWire(player),
          player_pos: eyePos,
          click_pos: { x: 0.5, y: 0.5, z: 0.5 },
          block_runtime_id: stateId ?? 0,
          client_prediction: 'success',
          client_cooldown_state: 'off'
        }
      }
    })
    return true
  } catch (error) {
    reportBreakPacketError(player, 'inventory_transaction/break_block', error)
    return false
  }
}

function emitStopAndPredictBreak (player, coords, face, pos, rot, eyePos, stateId, forceFallback = false) {
  const fullRot = { ...rot, head_yaw: rot.yaw }
  const extra = player._proxyServerAuthBreaking
    ? [{ action: 'predict_break', position: coords, face }]
    : null
  const packetSent = sendBreakPackets(player, 'stop_break', coords, face, pos, fullRot, extra)
  const fallbackSent = (!player._proxyServerAuthBreaking || forceFallback)
    ? sendFallbackBreakTx(player, coords, face, eyePos, stateId)
    : false
  return packetSent || fallbackSent
}

function tickProxyBlockBreak (player, blockInfo, { jobField = '_tpmineBreakJob', skipField = '_tpmineSkipUntil' } = {}) {
  const world = player._proxyWorld
  const pos = player._proxyServerPos || player._proxyClientPos
  if (!world || !pos || !blockInfo) return 'abort'

  autoSelectBestPickaxe(player)
  const now = Date.now()
  const key = `${blockInfo.x},${blockInfo.y},${blockInfo.z}`
  const live = world.getBlockInfo(blockInfo.x, blockInfo.y, blockInfo.z)
  if (!live || !live.solid) {
    player[jobField] = null
    return 'done'
  }

  const eyePos = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }
  const rot = calcLookAt(eyePos, { x: blockInfo.x + 0.5, y: blockInfo.y + 0.5, z: blockInfo.z + 0.5 })
  const face = pickFaceToward(eyePos, blockInfo.x, blockInfo.y, blockInfo.z)
  const coords = { x: blockInfo.x, y: blockInfo.y, z: blockInfo.z }

  let job = player[jobField]
  if (!job || job.key !== key) {
    const durationMs = computeBreakDurationMs(player, live)
    job = {
      key,
      coords,
      face,
      stateId: live.stateId ?? 0,
      name: live.name,
      startedAt: now,
      lastCrackAt: now,
      durationMs,
      sentBreak: false,
      sentBreakAt: 0,
      sentRetry: false,
      sentSecondRetry: false,
      verifyUntil: 0
    }
    player[jobField] = job
    sendBreakPackets(player, 'start_break', coords, face, pos, { ...rot, head_yaw: rot.yaw })
    try {
      const sw = { action_id: 'swing_arm', runtime_entity_id: BigInt(player._runtimeId), data: 0, has_swing_source: false, hand: 0 }
      player.upstream.queue('animate', sw)
      player.queue('animate', sw)
    } catch (_) {}
    return 'breaking'
  }

  if (job.sentBreak) {
    if (!job.sentRetry && now - job.sentBreakAt >= 300) {
      job.sentRetry = true
      emitStopAndPredictBreak(player, coords, face, pos, rot, eyePos, job.stateId ?? live.stateId ?? 0, true)
    } else if (!job.sentSecondRetry && now - job.sentBreakAt >= 700) {
      job.sentSecondRetry = true
      emitStopAndPredictBreak(player, coords, face, pos, rot, eyePos, job.stateId ?? live.stateId ?? 0, true)
    }
    if (now >= job.verifyUntil) {
      // A break is successful only after the authoritative world update marks the block as air.
      player[skipField]?.set(key, now + 2500)
      player[jobField] = null
      player._tpmineLastAction = `El servidor no confirmó la rotura de ${job.name || 'bloque'}`
      return 'failed'
    }
    return 'breaking'
  }

  if (now - job.lastCrackAt >= 48) {
    job.lastCrackAt = now
    sendBreakPackets(player, 'crack_break', coords, face, pos, { ...rot, head_yaw: rot.yaw })
    try {
      const sw = { action_id: 'swing_arm', runtime_entity_id: BigInt(player._runtimeId), data: 0, has_swing_source: false, hand: 0 }
      player.upstream.queue('animate', sw)
      player.queue('animate', sw)
    } catch (_) {}
  }

  if (now >= job.startedAt + job.durationMs) {
    emitStopAndPredictBreak(player, coords, face, pos, rot, eyePos, job.stateId ?? live.stateId ?? 0)
    job.sentBreak = true
    job.sentBreakAt = now
    job.verifyUntil = now + 1500
  }

  return 'breaking'
}

function cancelProxyBlockBreak (player, jobField = '_tpmineBreakJob') {
  const job = player?.[jobField]
  if (!job || !player?.upstream || player._runtimeId == null) {
    if (player) player[jobField] = null
    return false
  }
  const pos = player._proxyServerPos || player._proxyClientPos
  if (pos) sendBreakPackets(player, 'abort_break', job.coords, job.face, pos, player._proxyRot || {})
  player[jobField] = null
  return true
}

function stopAutoMineOnHealthLoss (player) {
  const health = Number(player?._proxyHealth)
  if (!Number.isFinite(health)) return false
  const previous = Number(player._amObservedHealth)
  player._amObservedHealth = health
  if ((!player._amEnabled && !player._tpmineEnabled) || !Number.isFinite(previous) || health >= previous - 0.01) return false

  // A single health point must not permanently switch mining off. Abort the
  // current break and briefly pause movement; the configured minimum-health
  // check below remains responsible for keeping the player safe.
  player._tpmineDamagePauseUntil = Date.now() + 750
  player._tpmineActiveHijack = false
  player._amState = 'damage-pause'
  player._amLastAction = `Pausa breve tras recibir daño (${health.toFixed(1)}/20)`
  player._tpmineState = 'damage-pause'
  player._tpmineLastAction = player._amLastAction
  if (player._tpmineBreakJob) cancelProxyBlockBreak(player)
  return true
}

function setTPMineEnabled (player, enabled) {
  if (enabled) {
    cancelProxyBlockBreak(player)
    player._amEnabled = false
    player._tpmineEnabled = true
    player._tpmineTpEnabled = true
    player._tpmineTarget = null
    player._tpminePickupSpot = null
    player._tpmineState = 'scanning'
    player._tpmineLastAction = 'TP-Mine: buscando vetas con teletransporte autorizado'
    return
  }
  player._tpmineEnabled = false
  player._amEnabled = false
  player._tpmineActiveHijack = false
  player._tpmineTarget = null
  player._tpminePickupSpot = null
  player._tpmineState = 'idle'
  player._tpmineLastAction = 'Inactivo'
  clearTimeout(player._tpmineEatStartTimer)
  player._tpmineEatStartTimer = null
  player._tpmineEatingUntil = 0
  cancelProxyBlockBreak(player)
}

function stepMoveToward (player, targetFeet, maxStep) {
  const cur = player._proxyServerPos || player._proxyClientPos
  if (!cur || !targetFeet) return false
  const dx = targetFeet.x - cur.x
  const dy = targetFeet.y - cur.y
  const dz = targetFeet.z - cur.z
  const dist = Math.hypot(dx, dy, dz)
  if (dist < 0.05) return true

  // Reuse the proxy's packet-burst teleport implementation. It emits stepped
  // PlayerAuthInput packets upstream, capped at 3 blocks for each 50 ms tick.
  if (player._tpmineTpEnabled !== false) {
    const tp = require('../core/tp')
    const hop = Math.min(3, Math.max(1, Number(maxStep) || 3), dist)
    const ratio = hop / dist
    const next = {
      x: cur.x + dx * ratio,
      y: cur.y + dy * ratio,
      z: cur.z + dz * ratio
    }
    const queued = tp.teleportStepNow(player, next, { module: 'tpmine', burst: true, burstStep: 3 })
    if (!queued) {
      player._tpmineLastAction = 'TP-Hop: no se pudieron encolar los paquetes de movimiento'
      return false
    }
    player._proxyServerPos = { ...next }
    player._proxyClientPos = { ...next }
    player._tpmineLastMoveAt = Date.now()
    return hop >= dist - 0.05
  }

  const step = Math.min(maxStep, dist)
  const ratio = step / dist
  const next = {
    x: cur.x + dx * ratio,
    y: cur.y + dy * ratio,
    z: cur.z + dz * ratio
  }
  const world = player._proxyWorld
  if (world?.isReady) {
    const bodySamples = [0.2, 0.9, 1.65]
    for (const h of bodySamples) {
      const block = world.getBlockInfo(next.x, next.y + h, next.z)
      if (block?.solid) return false
    }
    const floor = world.getBlockInfo(next.x, next.y - 0.08, next.z)
    if (!floor?.solid || world.isHazardAround(next.x, next.y - 0.08, next.z)) return false
  }
  const rot = calcLookAt({ x: next.x, y: next.y + EYE_HEIGHT, z: next.z }, { x: targetFeet.x, y: targetFeet.y + 0.5, z: targetFeet.z })
  emitUpstreamAuthStep(player, {
    feetPos: next,
    rot: { ...rot, head_yaw: rot.yaw },
    delta: { x: next.x - cur.x, y: next.y - cur.y, z: next.z - cur.z },
    inputData: { sprinting: true },
    syncClient: true,
    moveMode: 'normal',
    onGround: true
  })
  player._proxyClientPos = { ...next }
  return step >= dist - 0.05
}

function tpMineTick (player) {
  if (!player) return
  if (stopAutoMineOnHealthLoss(player)) return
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
  if (!player.upstream || player._runtimeId == null) {
    player._tpmineActiveHijack = false
    player._tpmineState = 'waiting-player'
    player._tpmineLastAction = 'Esperando la conexión autenticada del jugador'
    return
  }
  const world = player._proxyWorld
  const pos = player._proxyServerPos || player._proxyClientPos
  if (!world) {
    player._tpmineActiveHijack = false
    player._tpmineState = 'waiting-world'
    player._tpmineLastAction = 'Esperando el puente de chunks del mundo'
    return
  }
  if (!pos) {
    player._tpmineActiveHijack = false
    player._tpmineState = 'waiting-position'
    player._tpmineLastAction = 'Esperando la posición del servidor'
    return
  }

  const immediateSuffocation = findSuffocatingBlock(world, pos, player._tpmineSkipUntil)
  if (!immediateSuffocation && autoEatTick(player)) {
    player._tpmineState = 'eating'
    player._tpmineLastAction = `Comiendo · salud ${Math.round(player._proxyHealth ?? 20)}/20 · hambre ${Math.round(player._proxyHunger ?? 20)}/20`
    return
  }
  const minHealth = Math.max(1, Math.min(20, Number(player._tpmineMinHealth) || 8))
  if (Number(player._proxyHealth ?? 20) > 0 && Number(player._proxyHealth ?? 20) < minHealth) {
    player._tpmineState = 'low-health'
    player._tpmineLastAction = `En pausa por salud baja (${Math.round(player._proxyHealth)}/${minHealth})`
    cancelProxyBlockBreak(player)
    return
  }
  if (Number(player._proxyHunger ?? 20) <= 6) {
    player._tpmineState = 'low-hunger'
    player._tpmineLastAction = 'En pausa por hambre crítica'
    cancelProxyBlockBreak(player)
    return
  }

  const now = Date.now()
  if (now < (player._tpmineDamagePauseUntil || 0)) {
    player._tpmineState = 'damage-pause'
    player._tpmineActiveHijack = false
    return
  }
  if (now - (player._tpmineLastSubchunkAt || 0) > 1600) {
    player._tpmineLastSubchunkAt = now
    requestProxySubchunks(player, true)
  }
  if (!world.isReady) {
    world.verifyAt(pos)
    player._tpmineState = 'loading-world'
    player._tpmineLastAction = `Cargando chunks del mundo (${world.chunkCount || 0})...`
    player._tpmineActiveHijack = false
    return
  }

  const baseCx = Math.floor(pos.x / 16)
  const baseCy = Math.floor(pos.y / 16)
  const baseCz = Math.floor(pos.z / 16)
  if (!world.hasSectionAt?.(baseCx, baseCy, baseCz)) {
    player._tpmineState = 'loading-world'
    player._tpmineLastAction = `Esperando bloques del servidor (${world.subchunkCount || 0} subchunks; ${player._proxyRequestedSubchunks?.size || 0} solicitudes pendientes)`
    player._tpmineActiveHijack = false
    return
  }

  for (const [k, exp] of player._tpmineSkipUntil) {
    if (now >= exp) player._tpmineSkipUntil.delete(k)
  }

  player._tpmineActiveHijack = true
  const hopLimit = Math.max(1, Math.min(3, Number(player._tpmineTpHop) || 3))

  // 0. Anti-Asfixia incondicional
  const sufBlock = immediateSuffocation || findSuffocatingBlock(world, pos, player._tpmineSkipUntil)
  if (sufBlock) {
    player._tpmineState = 'suffocating'
    player._tpmineLastAction = `Anti-Asfixia: ${sufBlock.name}`
    const pocket = world.findNearestOpenPocket(pos, 3)
    if (pocket && pocket.dist <= hopLimit && player._tpmineTpEnabled !== false) {
      stepMoveToward(player, pocket, hopLimit)
      return
    }
    const res = tickProxyBlockBreak(player, sufBlock)
    if (res === 'failed') {
      player._tpmineLastAction = 'No se pudo despejar el bloque; buscando otra posición'
      player._tpmineBreakJob = null
    }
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
  const oresList = Array.isArray(player._tpmineOres) ? player._tpmineOres : ['all']
  if (!oresList.length) {
    player._tpmineState = 'waiting-filter'
    player._tpmineLastAction = 'Selecciona al menos un mineral en ClickGUI'
    player._tpmineTarget = null
    player._tpmineActiveHijack = false
    return
  }
  const patterns = world.expandOrePatterns(oresList)
  const radius = Math.max(8, Math.min(128, Number(player._tpmineRadius) || 48))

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
    if (now < (player._tpmineNextScanAt || 0)) {
      player._tpmineState = 'scanning'
      return
    }
    player._tpmineNextScanAt = now + 400
    const ores = world.findNearestOres(pos, oresList, radius, player._tpmineSkipUntil, 32)
    const minVein = Math.max(1, Math.min(64, Number(player._tpmineMinVein) || 1))
    const stats = world.lastScanStats || {}
    player._tpmineScanStats = {
      radius,
      columns: Number(stats.columns) || 0,
      sections: Number(stats.sections) || 0,
      matches: Number(stats.matches) || 0,
      candidates: Array.isArray(ores) ? ores.length : 0,
      minVein
    }
    const found = Array.isArray(ores) ? ores.find(ore => connectedVeinSize(world, ore, patterns, minVein) >= minVein) : null
    if (!found) {
      player._tpmineState = 'scanning'
      player._tpmineLastAction = `Escaneando radio ${radius}b (${player._tpmineScanStats.columns} chunks, ${player._tpmineScanStats.sections} subchunks, ${player._tpmineScanStats.matches} menas)`
      player._tpmineActiveHijack = false
      return
    }
    player._tpmineTarget = found
  }

  const target = player._tpmineTarget
  const standPos = world.findSafeStandPosNearBlock(target.x, target.y, target.z, pos)
  if (!standPos) {
    player._tpmineState = 'no-safe-path'
    player._tpmineLastAction = 'Esperando una posición segura junto a la veta'
    return
  }

  const eyePos = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }
  const oreCenter = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 }
  const distToOre = Math.hypot(oreCenter.x - eyePos.x, oreCenter.y - eyePos.y, oreCenter.z - eyePos.z)

  const miningDistance = Math.max(2.5, Math.min(5, Number(player._tpmineMiningDistance) || 4.2))
  if (distToOre > miningDistance) {
    player._tpmineState = 'moving'
    player._tpmineLastAction = `${player._amEnabled ? 'Caminando' : player._tpmineTpEnabled !== false ? 'TP-Hop' : 'Caminando'} → ${target.name} (${distToOre.toFixed(1)}b)`
    if (player._tpmineTpEnabled !== false) {
      stepMoveToward(player, standPos, hopLimit)
    } else {
      stepMoveToward(player, standPos, Math.max(0.12, Math.min(0.6, Number(player._tpmineWalkSpeed) || 0.38)))
    }
    return
  }

  // Within mining reach — check direct obstruction
  const blocker = findDirectObstruction(world, eyePos, oreCenter, target, player._tpmineSkipUntil)
  if (blocker) {
    player._tpmineState = 'mining'
    player._tpmineLastAction = `Abriendo paso (${blocker.name})`
    const res = tickProxyBlockBreak(player, blocker)
    if (res === 'failed') {
      player._tpmineSkipUntil.set(target.key || `${target.x},${target.y},${target.z}`, now + 2500)
      player._tpmineTarget = null
      player._tpmineLastAction = `Servidor no confirmó el paso; omitiendo ${target.name}`
    }
    return
  }

  player._tpmineState = 'mining'
  player._tpmineLastAction = `Picando ${target.name} (${target.x}, ${target.y}, ${target.z})`
  const targetInfo = world.getBlockInfo(target.x, target.y, target.z) || { ...target, solid: true }
  const res = tickProxyBlockBreak(player, targetInfo)
  if (res === 'failed') {
    player._tpmineTarget = null
    player._tpmineLastAction = `Servidor no confirmó ${target.name}; buscando otra mena`
    return
  }
  if (res === 'done') {
    player._tpmineMinedCount = (player._tpmineMinedCount || 0) + 1
    player._tpmineSkipUntil.set(target.key, now + 8000)
    if (player._oreTracker?.map) player._oreTracker.map.delete(target.key)
    player._tpminePickupSpot = player._tpmineAutoCollect !== false ? standPos : null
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
  computeBreakDurationMs,
  findDirectObstruction,
  tickProxyBlockBreak,
  cancelProxyBlockBreak,
  stopAutoMineOnHealthLoss,
  setTPMineEnabled,
  tpMineTick,
  stepMoveToward,
  connectedVeinSize,
  autoEatTick,
  onPlayer (player, relay, config, logger) {
    bindAuthPipeline(player)
    bindWorldBridge(player, config?.get?.('proxy.version'), logger)
    player._tpmineLogger = logger || player._tpmineLogger
    if (player._tpmineBound) return
    player._tpmineBound = true

    if (player._tpmineEnabled === undefined) player._tpmineEnabled = false
    if (player._tpmineTpEnabled === undefined) player._tpmineTpEnabled = true
    if (player._tpmineTpHop === undefined) player._tpmineTpHop = 3.0
    if (player._tpmineRadius === undefined) player._tpmineRadius = 128
    if (!Array.isArray(player._tpmineOres)) player._tpmineOres = ['all']
    if (player._tpmineMinVein === undefined) player._tpmineMinVein = 1
    if (player._tpmineMiningDistance === undefined) player._tpmineMiningDistance = 4.2
    if (player._tpmineWalkSpeed === undefined) player._tpmineWalkSpeed = 0.38
    if (player._tpmineAutoCollect === undefined) player._tpmineAutoCollect = true
    if (player._tpmineMinHealth === undefined) player._tpmineMinHealth = 8
    if (player._amAutoEat === undefined) player._amAutoEat = true
    if (player._amEatAtHunger === undefined) player._amEatAtHunger = 16
    if (player._proxyHasteAmplifier === undefined) player._proxyHasteAmplifier = -1
    player._tpmineState = 'idle'
    player._tpmineMinedCount = player._tpmineMinedCount || 0
    player._tpmineTarget = null
    player._tpmineBreakJob = null
    player._tpmineSkipUntil = new Map()
    player._tpmineLastAction = 'Inactivo'
    player._tpmineActiveHijack = false

    player.on('clientbound', data => {
      const p = data?.params
      if (data?.name !== 'mob_effect' || String(p?.runtime_entity_id) !== String(player._runtimeId) || Number(p?.effect_id) !== 3) return
      player._proxyHasteAmplifier = p.event_id === 'remove' ? -1 : Math.max(0, Number(p.amplifier) || 0)
    })
    player._proxyHasteAmplifier = -1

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
    player.once('close', () => {
      clearInterval(mineTimer)
      clearTimeout(player._tpmineEatStartTimer)
      player._tpmineEatStartTimer = null
      player._tpmineEatingUntil = 0
      cancelProxyBlockBreak(player)
    })
  },
  onEnable () {
    const handleCmd = (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      const val = args[1]
      if (cmd === 'on' || cmd === 'off') {
        setTPMineEnabled(player, cmd === 'on')
        return sendMessage(player, theme.toggle('TP-Mine', player._tpmineEnabled))
      }
      if (cmd === 'tp') {
        player._tpmineTpEnabled = val ? (val === 'on' || val === 'true') : !player._tpmineTpEnabled
        return sendMessage(player, theme.line('TP-Mine', `TP Hop: ${player._tpmineTpEnabled ? 'ON' : 'OFF'}`))
      }
      if (cmd === 'radius') {
        player._tpmineRadius = Math.max(8, Math.min(128, parseInt(val, 10) || 128))
        return sendMessage(player, theme.line('TP-Mine', `Radius §f${player._tpmineRadius}b`))
      }
      if (cmd === 'minvein') {
        player._tpmineMinVein = Math.max(1, Math.min(64, parseInt(val, 10) || 1))
        player._tpmineTarget = null
        return sendMessage(player, theme.line('TP-Mine', `Veta mínima §f${player._tpmineMinVein}`))
      }
      if (cmd === 'hop') {
        player._tpmineTpHop = Math.max(1, Math.min(3, parseFloat(val) || 3.0))
        return sendMessage(player, theme.line('TP-Mine', `Hop §f${player._tpmineTpHop}b`))
      }
      if (cmd === 'ores' && val) {
        player._tpmineOres = String(val).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
        player._tpmineTarget = null
        return sendMessage(player, theme.line('TP-Mine', `Ores: §f${player._tpmineOres.join(', ')}`))
      }
      if (cmd === 'distance') {
        player._tpmineMiningDistance = Math.max(2.5, Math.min(5, Number(val) || 4.2))
        return sendMessage(player, theme.line('TP-Mine', `Distancia §f${player._tpmineMiningDistance}`))
      }
      if (cmd === 'minhealth') {
        player._tpmineMinHealth = Math.max(1, Math.min(20, Number(val) || 8))
        return sendMessage(player, theme.line('TP-Mine', `Salud mínima §f${player._tpmineMinHealth}`))
      }
      if (cmd === 'autocollect' || cmd === 'autoeat') {
        const next = String(val || '').toLowerCase() === 'on'
        if (cmd === 'autocollect') player._tpmineAutoCollect = next
        else player._amAutoEat = next
        return sendMessage(player, theme.line('TP-Mine', `${cmd}: ${next ? 'ON' : 'OFF'}`))
      }
      setTPMineEnabled(player, !player._tpmineEnabled)
      sendMessage(player, theme.toggle('TP-Mine', player._tpmineEnabled))
    }
    registerCommand('tpmine', 'Toggle or configure autonomous TP-Mine', handleCmd, {
      action: { type: 'enum', enumName: 'TPMineAction', values: ['on', 'off', 'tp', 'radius', 'hop', 'minvein', 'distance', 'minhealth', 'autocollect', 'autoeat', 'ores'], optional: true },
      value: { type: 'string', optional: true }
    })
  }
}
