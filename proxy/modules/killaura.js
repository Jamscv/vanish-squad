'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { emptyItemNew, normalizeItemNew } = require('../core/infreach/packet-compat')
const {
  EYE_HEIGHT,
  calcLookAt,
  bindAuthPipeline,
  emitUpstreamAuthStep,
  sendClientMovePlayer
} = require('../core/auth-pipeline.cjs')

const NON_LIVING = ['item', 'xp_orb', 'arrow', 'snowball', 'egg', 'ender_pearl', 'falling_block', 'tnt', 'area_effect_cloud', 'fireworks_rocket', 'lightning_bolt', 'armor_stand', 'boat', 'minecart']
const PASSIVE_MOBS = ['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'horse', 'donkey', 'mule', 'llama', 'villager', 'iron_golem', 'cat', 'wolf', 'fox', 'bee', 'squid', 'glow_squid', 'bat', 'fish', 'cod', 'salmon', 'pufferfish', 'tropical_fish', 'turtle', 'dolphin', 'panda', 'polar_bear', 'parrot', 'axolotl', 'goat', 'frog', 'allay', 'sniffer', 'camel', 'armadillo']

function isExcludedTarget (player, name, rid) {
  if (!name) return false
  const clean = String(name).replace(/§./g, '').trim().toLowerCase()
  if (!clean || /^go to\b|\[npc\]/i.test(clean)) return true
  if (player._friends && player._friends.has(clean)) return true
  if (player._proxyExcluded && (player._proxyExcluded.has(clean) || player._proxyExcluded.has(String(rid)))) return true
  return false
}

function getHeldItemWire (player) {
  const slot = player._proxySelectedSlot ?? 0
  const item = player._proxyInventory?.get(slot)
  if (item && item.network_id) {
    try { return normalizeItemNew(item) } catch (_) {}
  }
  if (player._kaHeldItem && player._kaHeldItem.network_id) {
    try { return normalizeItemNew(player._kaHeldItem) } catch (_) {}
  }
  return emptyItemNew()
}

function sendRawAttack (player, rid, clickPos) {
  const myRid = player._runtimeId ?? player._kaRid
  if (!player?.upstream || myRid == null) return false
  const slot = player._proxySelectedSlot ?? 0
  try {
    const swingPkt = {
      action_id: 'swing_arm',
      runtime_entity_id: BigInt(myRid),
      data: 0,
      has_swing_source: false,
      hand: 0
    }
    player.upstream.queue('animate', swingPkt)
    player.queue('animate', swingPkt)
    player.upstream.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: BigInt(rid),
          action_type: 'attack',
          hotbar_slot: slot,
          held_item: getHeldItemWire(player),
          player_pos: {
            x: (player._proxyServerPos || player._proxyClientPos || { x: 0 }).x,
            y: ((player._proxyServerPos || player._proxyClientPos || { y: 64 }).y) + EYE_HEIGHT,
            z: (player._proxyServerPos || player._proxyClientPos || { z: 0 }).z
          },
          click_pos: clickPos || { x: 0, y: 0, z: 0 }
        }
      }
    })
    return true
  } catch (_) {
    try {
      player.upstream.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use_on_entity',
          actions: [],
          transaction_data: {
            entity_runtime_id: BigInt(rid),
            action_type: 1,
            hotbar_slot: slot,
            held_item: getHeldItemWire(player),
            player_pos: {
              x: (player._proxyServerPos || player._proxyClientPos || { x: 0 }).x,
              y: ((player._proxyServerPos || player._proxyClientPos || { y: 64 }).y) + EYE_HEIGHT,
              z: (player._proxyServerPos || player._proxyClientPos || { z: 0 }).z
            },
            click_pos: clickPos || { x: 0, y: 0, z: 0 }
          }
        }
      })
      return true
    } catch (__) {
      return false
    }
  }
}

function pickBeastOrbitSpot (player, targetPos) {
  const prevAngle = player._kaBeastOrbitAngle || 0
  const stepAngle = Math.PI * 0.42 // ~75 deg orbit step
  const angle = (prevAngle + stepAngle) % (Math.PI * 2)
  player._kaBeastOrbitAngle = angle

  const sawSign = player._kaBeastSawSign === -1 ? 1 : -1
  player._kaBeastSawSign = sawSign
  const radius = Math.max(1.8, Math.min(3.4, Number(player._kaBeastOrbitRadius) || 2.35))
  const sawY = sawSign > 0 ? 0.36 : 0.08

  return {
    x: targetPos.x + Math.cos(angle) * radius,
    y: targetPos.y + sawY,
    z: targetPos.z + Math.sin(angle) * radius
  }
}

function selectTarget (player, maxRange) {
  const myRid = String(player._runtimeId ?? player._kaRid ?? '')
  const pos = player._proxyServerPos || player._proxyClientPos
  if (!pos || !player._proxyEntities) return null

  const now = Date.now()
  let best = null
  let bestScore = Infinity

  for (const [rid, ent] of player._proxyEntities) {
    if (!ent || String(rid) === myRid) continue
    if (ent.isNpc) continue
    if (now - (ent.updatedAt || 0) > 12000) continue
    const tipo = String(ent.tipo || 'player').toLowerCase()
    const isPlayer = tipo === 'player'
    if (!isPlayer) {
      if (!player._kaTargetMobs) continue
      if (NON_LIVING.some(x => tipo.includes(x))) continue
      if (PASSIVE_MOBS.some(x => tipo.includes(x))) continue
    } else if (isExcludedTarget(player, ent.name, rid)) {
      continue
    }

    const dx = ent.x - pos.x
    const dy = ent.y - pos.y
    const dz = ent.z - pos.z
    const dist = Math.hypot(dx, dy, dz)
    if (dist > maxRange) continue

    const score = dist + (isPlayer ? 0 : 25)
    if (score < bestScore) {
      bestScore = score
      best = { rid, ent, dist, isPlayer }
    }
  }
  return best
}

function runCombatTick (player) {
  if (!player?.upstream || player._runtimeId == null) return
  if (!player._kaEnabled && !player._kaBeastMode) {
    player._kaActiveTarget = null
    return
  }
  // Pause combat if TP-Mine is mid-anti-suffocation
  if (player._tpmineEnabled && player._tpmineState === 'suffocating') return

  const now = Date.now()
  const beast = !!player._kaBeastMode
  const cps = beast ? Math.max(12, Math.min(20, Number(player._kaCps) || 16)) : Math.max(1, Math.min(20, Number(player._kaCps) || 10))
  const minInterval = 1000 / cps
  if (now - (player._kaLastAttack || 0) < minInterval) return

  const effRange = beast
    ? Math.max(Number(player._kaRange) || 6.0, Number(player._kaBeastRange) || 12.0)
    : Math.max(3.0, Math.min(24.0, Number(player._kaRange) || 5.5))

  const target = selectTarget(player, effRange)
  if (!target) {
    player._kaActiveTarget = null
    return
  }

  player._kaLastAttack = now
  player._kaActiveTarget = {
    rid: target.rid,
    name: target.ent.name || target.ent.tipo || 'entity',
    dist: Number(target.dist.toFixed(2))
  }

  const origin = player._proxyServerPos || player._proxyClientPos
  if (!origin) return
  const targetPos = { x: target.ent.x, y: target.ent.y, z: target.ent.z }
  const targetEyeCenter = { x: targetPos.x, y: targetPos.y + 1.15, z: targetPos.z }

  let strikePos = { ...origin }
  let didBlink = false
  const forceCrit = !!(beast || player._kaAutoCrit)

  // Beast Mode / Extended Reach Blink Burst
  if (target.dist > 3.2 && (beast || player._tpauraEnabled)) {
    const dest = (beast && player._kaBeastOrbit !== false)
      ? pickBeastOrbitSpot(player, targetPos)
      : (() => {
          const standOff = beast ? 2.3 : 2.5
          const ux = (origin.x - targetPos.x) / target.dist
          const uz = (origin.z - targetPos.z) / target.dist
          return {
            x: targetPos.x + ux * standOff,
            y: targetPos.y + (forceCrit ? 0.25 : 0),
            z: targetPos.z + uz * standOff
          }
        })()

    const hopDist = Math.hypot(dest.x - origin.x, dest.y - origin.y, dest.z - origin.z)
    const stepCap = beast ? Math.max(1.5, Number(player._kaBeastSafeHorizCap) || 3.2) : 2.2
    const steps = Math.max(2, Math.min(5, Math.ceil(hopDist / stepCap)))
    let prevStep = origin
    for (let s = 1; s <= steps; s++) {
      const t = s / steps
      const isFinal = s === steps
      const nextStep = {
        x: origin.x + (dest.x - origin.x) * t,
        y: origin.y + (dest.y - origin.y) * t + (forceCrit && !isFinal ? 0.14 * t : 0),
        z: origin.z + (dest.z - origin.z) * t
      }
      const rot = calcLookAt({ x: nextStep.x, y: nextStep.y + EYE_HEIGHT, z: nextStep.z }, targetEyeCenter)
      emitUpstreamAuthStep(player, {
        feetPos: nextStep,
        rot: { ...rot, head_yaw: rot.yaw },
        delta: isFinal && forceCrit
          ? { x: 0, y: -0.0784, z: 0 }
          : { x: nextStep.x - prevStep.x, y: nextStep.y - prevStep.y, z: nextStep.z - prevStep.z },
        inputData: isFinal && forceCrit ? { start_falling: true, sprinting: true } : { sprinting: true },
        syncClient: false
      })
      prevStep = nextStep
      if (isFinal) strikePos = nextStep
    }
    didBlink = true
  } else if (forceCrit) {
    const rot = calcLookAt({ x: strikePos.x, y: strikePos.y + EYE_HEIGHT, z: strikePos.z }, targetEyeCenter)
    emitUpstreamAuthStep(player, {
      feetPos: strikePos,
      rot: { ...rot, head_yaw: rot.yaw },
      delta: { x: 0, y: -0.0784, z: 0 },
      inputData: { start_falling: true, sprinting: true },
      syncClient: false
    })
  }

  const clickPos = {
    x: targetPos.x - strikePos.x,
    y: (targetPos.y + 1.15) - (strikePos.y + EYE_HEIGHT),
    z: targetPos.z - strikePos.z
  }

  const hits = beast ? 2 : 1
  for (let i = 0; i < hits; i++) {
    sendRawAttack(player, target.rid, clickPos)
  }

  // Orbit sync vs silent blink return
  if (didBlink) {
    if (beast && player._kaBeastOrbit !== false) {
      const rot = calcLookAt({ x: strikePos.x, y: strikePos.y + EYE_HEIGHT, z: strikePos.z }, targetEyeCenter)
      sendClientMovePlayer(player, strikePos, { ...rot, head_yaw: rot.yaw }, 'normal', false)
      player._proxyClientPos = { ...strikePos }
    } else {
      // Return server position cleanly back to client anchor on silent blink
      const rot = player._proxyRot || { pitch: 0, yaw: 0, head_yaw: 0 }
      emitUpstreamAuthStep(player, {
        feetPos: origin,
        rot,
        delta: { x: origin.x - strikePos.x, y: origin.y - strikePos.y, z: origin.z - strikePos.z },
        inputData: {},
        syncClient: false
      })
    }
  }
}

module.exports = {
  name: 'KillAura',
  description: 'Combat aura with Modo Bestia (forced crits, blink reach, adaptive orbit).',
  category: 'Combat',
  onPlayer (player) {
    bindAuthPipeline(player)
    if (player._kaBound) return
    player._kaBound = true

    if (player._kaEnabled === undefined) player._kaEnabled = false
    if (player._kaBeastMode === undefined) player._kaBeastMode = false
    if (player._kaBeastOrbit === undefined) player._kaBeastOrbit = true
    if (player._kaAutoCrit === undefined) player._kaAutoCrit = true
    if (player._kaAutoRotate === undefined) player._kaAutoRotate = true
    if (player._kaTargetMobs === undefined) player._kaTargetMobs = false
    if (player._kaRange === undefined) player._kaRange = 6.0
    if (player._kaBeastRange === undefined) player._kaBeastRange = 12.0
    if (player._kaBeastOrbitRadius === undefined) player._kaBeastOrbitRadius = 2.35
    if (player._kaCps === undefined) player._kaCps = 12
    player._kaBeastSafeHorizCap = 3.2
    player._kaLastAttack = 0

    // Server-side aim lock on live client auth packets while target is active
    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params) return
      if (!player._kaEnabled && !player._kaBeastMode) return
      if (!player._kaAutoRotate || !player._kaActiveTarget) return
      const ent = player._proxyEntities?.get(String(player._kaActiveTarget.rid))
      const pos = player._proxyServerPos || player._proxyClientPos
      if (!ent || !pos) return
      const rot = calcLookAt({ x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z }, { x: ent.x, y: ent.y + 1.15, z: ent.z })
      data.params.yaw = rot.yaw
      data.params.head_yaw = rot.yaw
      data.params.pitch = rot.pitch
      if (data.params.interact_rotation) {
        data.params.interact_rotation = { x: rot.pitch, z: rot.yaw }
      }
    })

    // Adaptive AC speed cap for Modo Bestia
    player.on('clientbound', (data) => {
      if (data.name !== 'correct_player_move_prediction' || !data.params?.position) return
      if (!player._kaBeastMode) return
      const cur = player._proxyServerPos
      if (!cur) return
      const srv = data.params.position
      const dist = Math.hypot(srv.x - cur.x, (srv.y - EYE_HEIGHT) - cur.y, srv.z - cur.z)
      if (dist >= 1.25) {
        player._kaBeastSafeHorizCap = Math.max(1.55, Number(((player._kaBeastSafeHorizCap || 3.2) * 0.92).toFixed(2)))
      }
    })

    let combatTimer = null
    let closed = false
    const scheduleCombatTick = () => {
      if (closed) return
      const active = !!(player._kaEnabled || player._kaBeastMode)
      const cps = player._kaBeastMode
        ? Math.max(12, Math.min(20, Number(player._kaCps) || 16))
        : Math.max(1, Math.min(20, Number(player._kaCps) || 10))
      const delay = active ? Math.max(50, 1000 / cps) : 100
      combatTimer = setTimeout(() => {
        runCombatTick(player)
        scheduleCombatTick()
      }, delay)
    }
    scheduleCombatTick()
    player.once('close', () => {
      closed = true
      clearTimeout(combatTimer)
    })
  },
  onEnable () {
    registerCommand('killaura', 'Toggle or configure KillAura (.killaura on/off/range/cps/mobs/crit/beast)', (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      const val = args[1]
      if (cmd === 'on' || cmd === 'off') {
        player._kaEnabled = cmd === 'on'
        return sendMessage(player, theme.toggle('KillAura', player._kaEnabled))
      }
      if (cmd === 'range') {
        player._kaRange = Math.max(3, Math.min(24, parseFloat(val) || 6.0))
        return sendMessage(player, theme.line('KillAura', `Range §f${player._kaRange}`))
      }
      if (cmd === 'cps') {
        player._kaCps = Math.max(1, Math.min(20, parseInt(val, 10) || 12))
        return sendMessage(player, theme.line('KillAura', `CPS §f${player._kaCps}`))
      }
      if (cmd === 'mobs') {
        player._kaTargetMobs = val ? (val === 'on' || val === 'true') : !player._kaTargetMobs
        return sendMessage(player, theme.line('KillAura', `Target mobs: ${player._kaTargetMobs ? 'ON' : 'OFF'}`))
      }
      if (cmd === 'crit') {
        player._kaAutoCrit = val ? (val === 'on' || val === 'true') : !player._kaAutoCrit
        return sendMessage(player, theme.line('KillAura', `AutoCrit: ${player._kaAutoCrit ? 'ON' : 'OFF'}`))
      }
      if (cmd === 'beast' || cmd === 'bestia') {
        player._kaBeastMode = val ? (val === 'on' || val === 'true') : !player._kaBeastMode
        if (player._kaBeastMode) player._kaEnabled = true
        return sendMessage(player, theme.toggle('Modo Bestia', player._kaBeastMode))
      }
      player._kaEnabled = !player._kaEnabled
      sendMessage(player, theme.toggle('KillAura', player._kaEnabled))
    }, {
      action: { type: 'enum', enumName: 'KillAuraAction', values: ['on', 'off', 'range', 'cps', 'mobs', 'crit', 'beast'], optional: true },
      value: { type: 'string', optional: true }
    })

    const toggleBeast = (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      const val = args[1]
      if (cmd === 'on' || cmd === 'off') {
        player._kaBeastMode = cmd === 'on'
        if (player._kaBeastMode) player._kaEnabled = true
        return sendMessage(player, theme.toggle('Modo Bestia', player._kaBeastMode))
      }
      if (cmd === 'orbit') {
        player._kaBeastOrbit = val ? (val === 'on' || val === 'true') : !player._kaBeastOrbit
        return sendMessage(player, theme.line('Modo Bestia', `Orbit: ${player._kaBeastOrbit ? 'ON' : 'OFF'}`))
      }
      if (cmd === 'range') {
        player._kaBeastRange = Math.max(4, Math.min(28, parseFloat(val) || 12))
        return sendMessage(player, theme.line('Modo Bestia', `Range §f${player._kaBeastRange}`))
      }
      player._kaBeastMode = !player._kaBeastMode
      if (player._kaBeastMode) player._kaEnabled = true
      sendMessage(player, theme.toggle('Modo Bestia', player._kaBeastMode))
    }
    registerCommand('bestia', 'Toggle Modo Bestia combat aura', toggleBeast)
    registerCommand('beast', 'Alias for .bestia', toggleBeast)
  }
}
