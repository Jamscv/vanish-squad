'use strict'

const { emptyItemNew, normalizeItemNew, sanitizePacketParams } = require('./packet-compat')
const { triggerModuleTpPulse } = require('../mod-status')

const STILL_TICKS_MAX = 200

function kaKey (rid) {
  if (rid == null) return null
  return String(rid)
}

function kaEq (a, b) {
  return a != null && b != null && String(a) === String(b)
}

function trackPlayer (player, rid, pos, name) {
  const key = kaKey(rid)
  if (!key) return
  const prev = player._kaEntities.get(key)
  player._kaEntities.set(key, {
    x: pos?.x ?? prev?.x ?? 0,
    y: pos?.y ?? prev?.y ?? 0,
    z: pos?.z ?? prev?.z ?? 0,
    type: 'player',
    name: (name || prev?.name || '').toLowerCase(),
    isNpc: prev?.isNpc || false,
    stillTicks: 0
  })
}

function bindKaEntityTracking (player) {
  if (player._kaTrackBound) return
  player._kaTrackBound = true
  if (!player._kaEntities) player._kaEntities = new Map()

  const onClientbound = (data) => {
    if (!data?.name || !data.params) return
    const p = data.params

    if (data.name === 'start_game') {
      player._kaEntities.clear()
      const rid = p.runtime_entity_id
      player._kaRid = rid
      player._kaRuntimeId = rid
      player._meteorauraRid = rid
      if (!player._runtimeId) player._runtimeId = rid
      return
    }

    if (data.name === 'add_player') {
      trackPlayer(player, p.runtime_id, p.position, p.username || p.name)
    }

    if (data.name === 'add_entity' && p.entity_type === 'minecraft:player') {
      trackPlayer(player, p.runtime_id, p.position, null)
    }

    if (data.name === 'set_entity_data') {
      const ent = player._kaEntities.get(kaKey(p.runtime_entity_id))
      if (ent && ent.type === 'player' && p.metadata) {
        for (const m of p.metadata) {
          if (m && m.key === 'scale' && m.value !== 1) ent.isNpc = true
          if (m && m.key === 'nametag' && typeof m.value === 'string' && m.value && !ent.name) {
            ent.name = m.value.replace(/§./g, '').toLowerCase()
          }
        }
      }
    }

    if (data.name === 'move_entity') {
      const ent = player._kaEntities.get(kaKey(p.runtime_entity_id))
      if (ent && p.position) {
        ent.x = p.position.x
        ent.y = p.position.y
        ent.z = p.position.z
        ent.stillTicks = 0
      }
    }

    if (data.name === 'move_entity_delta') {
      const ent = player._kaEntities.get(kaKey(p.runtime_entity_id))
      if (ent) {
        if (p.x !== undefined) ent.x = p.x
        if (p.y !== undefined) ent.y = p.y
        if (p.z !== undefined) ent.z = p.z
        ent.stillTicks = 0
      }
    }

    if (data.name === 'remove_entity') {
      player._kaEntities.delete(kaKey(p.entity_id_self))
    }
  }

  player.on('clientbound', onClientbound)

  player.on('serverbound', (data) => {
    if (data.name === 'mob_equipment' && data.params) {
      player._kaHeldItem = data.params.item
      return
    }
    if (data.name !== 'player_auth_input' || !data.params) return
    player._kaLastAuth = { ...data.params }
    if (data.params.position) {
      player._kaPos = data.params.position
      player._kaRot = { pitch: data.params.pitch || 0, yaw: data.params.yaw || 0 }
      player._meteorauraPos = data.params.position
      player._meteorauraRot = { pitch: data.params.pitch || 0, yaw: data.params.yaw || 0 }
    }
    for (const ent of player._kaEntities.values()) {
      if (ent.type === 'player') ent.stillTicks++
    }
  })

  player.on('clientbound', (data) => {
    if (data.name !== 'mob_equipment' || !data.params) return
    const myRid = player._kaRid || player._kaRuntimeId
    if (myRid != null && kaEq(data.params.runtime_entity_id, myRid)) {
      player._kaHeldItem = data.params.item
    }
  })
}

function isValidTarget (player, rid, ent, myRid, maxRange) {
  if (kaEq(rid, myRid)) return false
  if (!ent || ent.type !== 'player') return false
  if (ent.isNpc) return false
  if (player._friends && ent.name && player._friends.has(ent.name)) return false
  if (ent.stillTicks > STILL_TICKS_MAX) return false
  if (!player._kaPos) return false
  const dx = ent.x - player._kaPos.x
  const dy = ent.y - player._kaPos.y
  const dz = ent.z - player._kaPos.z
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
  if (dist >= maxRange) return false
  return { dist, rid: kaKey(rid) }
}

function buildBurstAuth (player, pos) {
  const rot = player._kaRot || { pitch: 0, yaw: 0 }
  const last = player._kaLastAuth
  if (last) {
    return {
      ...last,
      pitch: rot.pitch,
      yaw: rot.yaw,
      head_yaw: rot.yaw,
      position: { x: pos.x, y: pos.y, z: pos.z },
      move_vector: { x: 0, z: 0 },
      raw_move_vector: { x: 0, z: 0 },
      analogue_move_vector: { x: 0, z: 0 },
      tick: 0n,
      delta: { x: 0, y: 0, z: 0 }
    }
  }
  return {
    pitch: rot.pitch,
    yaw: rot.yaw,
    head_yaw: rot.yaw,
    position: { x: pos.x, y: pos.y, z: pos.z },
    move_vector: { x: 0, z: 0 },
    input_data: {},
    input_mode: 'mouse',
    play_mode: 'normal',
    interaction_model: 'touch',
    interact_rotation: { x: 0, z: 0 },
    tick: 0n,
    delta: { x: 0, y: 0, z: 0 },
    analogue_move_vector: { x: 0, z: 0 },
    camera_orientation: { x: 0, y: 0, z: 1 },
    raw_move_vector: { x: 0, z: 0 }
  }
}

function sendAuraBurstPos (player, pos) {
  const myRid = player._kaRid || player._kaRuntimeId
  if (!player.upstream || myRid == null || !pos) return false

  const yLift = { x: pos.x, y: pos.y + 0.1, z: pos.z }
  try {
    player.upstream.queue('move_player', {
      runtime_id: Number(myRid),
      position: yLift,
      pitch: player._kaRot.pitch,
      yaw: player._kaRot.yaw,
      head_yaw: player._kaRot.yaw,
      mode: 'teleport',
      on_ground: true,
      ridden_runtime_id: 0,
      teleport: { cause: 'unknown', source_entity_type: 0 },
      tick: 0n
    })
  } catch (e) {}

  const authBase = buildBurstAuth(player, pos)
  try { player.upstream.queue('player_auth_input', authBase) } catch (e) {}
  try { player.upstream.queue('player_auth_input', { ...authBase, position: yLift }) } catch (e) {}
  return true
}

function queueEntityAttack (player, targetRid, playerPos, clickPos) {
  if (!player.upstream || targetRid == null) return false
  const held = player._kaHeldItem ? normalizeItemNew(player._kaHeldItem) : emptyItemNew()
  const click = clickPos || playerPos || { x: 0, y: 0, z: 0 }
  
  const ent = player._kaEntities ? player._kaEntities.get(kaKey(targetRid)) : null
  const targetName = ent ? ent.name : 'Unknown'

  let distStr = '0.0m'
  if (ent && playerPos) {
    const dx = ent.x - playerPos.x
    const dy = ent.y - playerPos.y
    const dz = ent.z - playerPos.z
    distStr = Math.sqrt(dx * dx + dy * dy + dz * dz).toFixed(1) + 'm'
  }

  try {
    player.upstream.queue('inventory_transaction', sanitizePacketParams({
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: BigInt(targetRid),
          action_type: 'attack',
          hotbar_slot: 0,
          held_item: held,
          player_pos: playerPos,
          click_pos: { x: click.x, y: click.y, z: click.z }
        }
      }
    }))
    
    player.queue('animate', {
      action_id: 1,
      runtime_entity_id: BigInt(player._itemUserRid || player._lbreachRid || 1),
      rowing_time: 0
    })

    triggerModuleTpPulse(player, 'Attack', `${targetName} @ ${distStr}`)

    if (player.onKaAttack) player.onKaAttack({ targetRid, name: targetName })
    return true
  } catch (e) {
    return false
  }
}

module.exports = {
  STILL_TICKS_MAX,
  kaKey,
  kaEq,
  bindKaEntityTracking,
  isValidTarget,
  buildBurstAuth,
  sendAuraBurstPos,
  queueEntityAttack
}