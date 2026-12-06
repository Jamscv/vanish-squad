'use strict'

const { normalizeVarint64 } = require('./protocol/varint64')
const { ensureAuthEncodeShape } = require('./protocol/player-auth-input')

const EYE_HEIGHT = 1.62

function rotToCameraOrientation (pitch, yaw) {
  const p = (Number(pitch) || 0) * Math.PI / 180
  const y = (Number(yaw) || 0) * Math.PI / 180
  const cosP = Math.cos(p)
  return {
    x: -Math.sin(y) * cosP,
    y: -Math.sin(p),
    z: Math.cos(y) * cosP
  }
}

function calcLookAt (eyePos, targetCenter) {
  const dx = targetCenter.x - eyePos.x
  const dy = targetCenter.y - eyePos.y
  const dz = targetCenter.z - eyePos.z
  const horiz = Math.hypot(dx, dz)
  const yaw = horiz > 0.01 ? Math.atan2(-dx, dz) * 180 / Math.PI : 0
  const pitch = Math.atan2(-dy, Math.max(0.01, horiz)) * 180 / Math.PI
  return { yaw, pitch }
}

function normalizeItemName (item) {
  if (!item) return ''
  return String(item.name || item.network_id || '').toLowerCase().replace(/^minecraft:/, '')
}

function bindAuthPipeline (player) {
  if (!player || player._authPipelineBound) return
  player._authPipelineBound = true
  if (typeof player.setMaxListeners === 'function') player.setMaxListeners(40)

  player._proxyTick = 0n
  player._proxyTickDelta = 0n
  player._proxyClientLastTick = 0n
  player._proxyServerPos = null // feet pos { x, y, z }
  player._proxyClientPos = null // last raw client feet pos
  player._proxyRot = { pitch: 0, yaw: 0, head_yaw: 0 }
  player._proxyLastAuth = null
  player._proxyOnGround = true
  player._proxyHealth = 20
  player._proxyHunger = 20
  player._proxyInventory = new Map()
  player._proxySelectedSlot = 0
  player._proxyServerAuthBreaking = true
  player._proxyServerAuthInventory = false
  player._proxyItemNames = new Map()
  player._proxyExcluded = new Set()
  player._proxyPlayers = new Map() // ridStr -> name
  player._proxyEntities = new Map() // ridStr -> { x, y, z, tipo, name, isNpc, updatedAt }
  player._proxyHijack = null // { owner, feetPos, rot, delta, blockActions, until }
  player._proxyAuthSuppressionUntil = 0
  player._proxyCorrectionCount = 0
  player._proxyLastCorrectionAt = 0

  player.on('clientbound', (data, des) => {
    if (!data?.name || !data.params) return
    const p = data.params

    if (data.name === 'start_game') {
      player._runtimeId = p.runtime_entity_id
      player._kaRid = p.runtime_entity_id
      player._kaRuntimeId = p.runtime_entity_id
      player._tpRid = p.runtime_entity_id
      player._proxyTick = p.current_tick != null ? BigInt(p.current_tick) : 0n
      player._proxyTickDelta = 0n
      player._proxyServerAuthBreaking = p.server_authoritative_block_breaking != null ? !!p.server_authoritative_block_breaking : true
      player._proxyServerAuthInventory = !!p.server_authoritative_inventory
      if (Array.isArray(p.itemstates)) {
        for (const st of p.itemstates) {
          if (st && st.runtime_id != null && st.name) {
            player._proxyItemNames.set(Number(st.runtime_id), String(st.name).replace(/^minecraft:/, ''))
          }
        }
      }
      if (p.player_position && (p.player_position.x !== 0 || p.player_position.y !== 0 || p.player_position.z !== 0)) {
        const feet = { x: p.player_position.x, y: p.player_position.y - EYE_HEIGHT, z: p.player_position.z }
        player._proxyServerPos = { ...feet }
        player._proxyClientPos = { ...feet }
        player._kaPos = { x: p.player_position.x, y: p.player_position.y, z: p.player_position.z }
        player._lastRealPos = { ...player._kaPos }
      }
      return
    }

    if (data.name === 'item_registry' && Array.isArray(p.itemstates)) {
      for (const st of p.itemstates) {
        if (st && st.runtime_id != null && st.name) {
          player._proxyItemNames.set(Number(st.runtime_id), String(st.name).replace(/^minecraft:/, ''))
        }
      }
      return
    }

    if (data.name === 'container_set_content' && (p.window_id === 'inventory' || p.window_id === 0)) {
      player._proxyInventory.clear()
      if (Array.isArray(p.input)) {
        p.input.forEach((it, idx) => {
          if (it && it.network_id) player._proxyInventory.set(idx, it)
        })
      }
      return
    }

    if (data.name === 'inventory_slot' && (p.window_id === 'inventory' || p.window_id === 0)) {
      if (p.item && p.item.network_id) player._proxyInventory.set(p.slot, p.item)
      else player._proxyInventory.delete(p.slot)
      return
    }

    if (data.name === 'update_attributes' && String(p.runtime_entity_id) === String(player._runtimeId)) {
      if (Array.isArray(p.attributes)) {
        for (const attr of p.attributes) {
          if (attr.name === 'minecraft:health') player._proxyHealth = Number(attr.current ?? 20)
          if (attr.name === 'minecraft:player.hunger') player._proxyHunger = Number(attr.current ?? 20)
        }
      }
      return
    }

    if (data.name === 'add_player') {
      const rid = String(p.runtime_id)
      const name = String(p.username || p.name || '')
      player._proxyPlayers.set(rid, name)
      player._proxyEntities.set(rid, {
        rid,
        x: p.position?.x || 0,
        y: p.position?.y || 0,
        z: p.position?.z || 0,
        tipo: 'player',
        name,
        isNpc: false,
        updatedAt: Date.now()
      })
      return
    }

    if (data.name === 'add_entity') {
      const rid = String(p.runtime_id)
      const tipo = String(p.entity_type || '').replace(/^minecraft:/, '')
      player._proxyEntities.set(rid, {
        rid,
        x: p.position?.x || 0,
        y: p.position?.y || 0,
        z: p.position?.z || 0,
        tipo,
        name: tipo === 'player' ? '' : tipo,
        isNpc: false,
        updatedAt: Date.now()
      })
      return
    }

    if (data.name === 'move_entity' && p.position) {
      const ent = player._proxyEntities.get(String(p.runtime_entity_id))
      if (ent) {
        ent.x = p.position.x
        ent.y = p.position.y
        ent.z = p.position.z
        ent.updatedAt = Date.now()
      }
      return
    }

    if (data.name === 'move_entity_delta') {
      const ent = player._proxyEntities.get(String(p.runtime_entity_id))
      if (ent) {
        if (p.x !== undefined) ent.x = p.x
        if (p.y !== undefined) ent.y = p.y
        if (p.z !== undefined) ent.z = p.z
        ent.updatedAt = Date.now()
      }
      return
    }

    if (data.name === 'remove_entity') {
      const rid = String(p.entity_id_self)
      player._proxyEntities.delete(rid)
      player._proxyPlayers.delete(rid)
      return
    }

    if (data.name === 'correct_player_move_prediction' && p.position) {
      const srvFeet = { x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z }
      const cur = player._proxyServerPos
      const dist = cur ? Math.hypot(srvFeet.x - cur.x, srvFeet.y - cur.y, srvFeet.z - cur.z) : 999
      player._proxyCorrectionCount += 1
      player._proxyLastCorrectionAt = Date.now()

      const flyOrMineOrBeast = !!(player._flyFlying || player._tpmineEnabled || player._kaBeastMode)
      if ((player._disablerEnabled || flyOrMineOrBeast) && dist < 1.35) {
        des.canceled = true
        return
      }
      player._proxyServerPos = { ...srvFeet }
      player._proxyOnGround = p.on_ground != null ? !!p.on_ground : true
      player._kaPos = { x: p.position.x, y: p.position.y, z: p.position.z }
      player._lastRealPos = { ...player._kaPos }
      if (player._flyFlying && player._proxyFlyPos) {
        player._proxyFlyPos = { ...srvFeet }
      }
      return
    }

    if (data.name === 'move_player' && p.position && String(p.runtime_id) === String(player._runtimeId)) {
      const srvFeet = { x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z }
      player._proxyServerPos = { ...srvFeet }
      player._kaPos = { x: p.position.x, y: p.position.y, z: p.position.z }
      player._lastRealPos = { ...player._kaPos }
      if (player._proxyFlyPos) player._proxyFlyPos = { ...srvFeet }
    }
  })

  // Record base client auth early; modules run after or before, and finalizeAuthTick runs cleanly
  player.on('serverbound', (data) => {
    if (data.name === 'mob_equipment' && data.params) {
      player._proxySelectedSlot = data.params.selected_slot ?? data.params.slot ?? player._proxySelectedSlot
      return
    }
    if (data.name !== 'player_auth_input' || !data.params) return
    const p = data.params
    const rawTick = BigInt(normalizeVarint64(p.tick || 0))
    player._proxyClientLastTick = rawTick

    if (p.position) {
      const eye = { x: p.position.x, y: p.position.y, z: p.position.z }
      player._proxyClientPos = { x: eye.x, y: eye.y - EYE_HEIGHT, z: eye.z }
      if (!player._proxyServerPos) player._proxyServerPos = { ...player._proxyClientPos }
      player._kaPos = eye
      player._lastRealPos = eye
    }
    player._proxyRot = {
      pitch: Number(p.pitch) || 0,
      yaw: Number(p.yaw) || 0,
      head_yaw: Number(p.head_yaw ?? p.yaw) || 0
    }
    if (!player._proxyLastAuth) {
      player._proxyLastAuth = { ...p }
    } else {
      player._proxyLastAuth = { ...player._proxyLastAuth, ...p }
    }

    // Apply monotonic tick delta unless SM disabler zeroes tick
    if (player._disablerEnabled && player._disablerMode === 'sm') {
      p.tick = 0n
      player._proxyTick = 0n
    } else {
      const shifted = rawTick + BigInt(player._proxyTickDelta || 0n)
      if (shifted <= player._proxyTick && player._proxyTick > 0n) {
        const nextTick = player._proxyTick + 1n
        player._proxyTickDelta = nextTick - rawTick
        p.tick = nextTick
        player._proxyTick = nextTick
      } else {
        p.tick = shifted
        player._proxyTick = shifted
      }
    }
  })
}

function resolveProxyItemName (player, item) {
  if (!item || !item.network_id) return ''
  if (item.name) return normalizeItemName(item)
  return player._proxyItemNames?.get(Number(item.network_id)) || ''
}

function sendClientMovePlayer (player, feetPos, rot, mode = 'teleport', onGround = true) {
  const rid = player?._runtimeId
  if (rid == null || !feetPos) return false
  try {
    player.queue('move_player', {
      runtime_id: Number(rid),
      position: { x: feetPos.x, y: feetPos.y + EYE_HEIGHT, z: feetPos.z },
      pitch: rot?.pitch ?? player._proxyRot?.pitch ?? 0,
      yaw: rot?.yaw ?? player._proxyRot?.yaw ?? 0,
      head_yaw: rot?.head_yaw ?? rot?.yaw ?? player._proxyRot?.yaw ?? 0,
      mode,
      on_ground: !!onGround,
      ridden_runtime_id: 0,
      teleport: mode === 'teleport' ? { cause: 'unknown', source_entity_type: 0 } : undefined,
      tick: player._proxyTick || 0n
    })
    return true
  } catch (_) {
    return false
  }
}

function emitUpstreamAuthStep (player, opts = {}) {
  if (!player?.upstream) return false
  const base = player._proxyLastAuth || {}
  const prevFeet = player._proxyServerPos || player._proxyClientPos || { x: 0, y: 64, z: 0 }
  const nextFeet = opts.feetPos || prevFeet
  const rot = opts.rot || player._proxyRot || { pitch: 0, yaw: 0, head_yaw: 0 }
  const delta = opts.delta || {
    x: nextFeet.x - prevFeet.x,
    y: nextFeet.y - prevFeet.y,
    z: nextFeet.z - prevFeet.z
  }

  const smZero = !!(player._disablerEnabled && player._disablerMode === 'sm')
  let nextTick = 0n
  if (!smZero) {
    player._proxyTick = (player._proxyTick || 0n) + 1n
    player._proxyTickDelta = (player._proxyTickDelta || 0n) + 1n
    nextTick = player._proxyTick
  }

  const inputData = { ...(opts.inputData || {}) }
  if (Array.isArray(opts.blockActions) && opts.blockActions.length) {
    inputData.block_action = true
  } else {
    delete inputData.block_action
  }

  const pkt = {
    pitch: rot.pitch ?? 0,
    yaw: rot.yaw ?? 0,
    head_yaw: rot.head_yaw ?? rot.yaw ?? 0,
    position: { x: nextFeet.x, y: nextFeet.y + EYE_HEIGHT, z: nextFeet.z },
    move_vector: opts.moveVector || { x: 0, z: 0 },
    raw_move_vector: opts.moveVector || { x: 0, z: 0 },
    analogue_move_vector: opts.moveVector || { x: 0, z: 0 },
    input_data: inputData,
    input_mode: base.input_mode ?? 'mouse',
    play_mode: base.play_mode ?? 'normal',
    interaction_model: base.interaction_model ?? 'touch',
    interact_rotation: { x: rot.pitch ?? 0, z: rot.yaw ?? 0 },
    camera_orientation: rotToCameraOrientation(rot.pitch ?? 0, rot.yaw ?? 0),
    tick: nextTick,
    delta,
    block_action: Array.isArray(opts.blockActions) && opts.blockActions.length ? opts.blockActions : undefined
  }

  ensureAuthEncodeShape(pkt)
  try {
    player.upstream.queue('player_auth_input', pkt)
    player._proxyServerPos = { ...nextFeet }
    player._kaPos = { ...pkt.position }
    player._lastRealPos = { ...pkt.position }
    if (opts.syncClient) {
      sendClientMovePlayer(player, nextFeet, rot, opts.moveMode || 'teleport', opts.onGround !== false)
    }
    return true
  } catch (_) {
    return false
  }
}

module.exports = {
  EYE_HEIGHT,
  rotToCameraOrientation,
  calcLookAt,
  resolveProxyItemName,
  bindAuthPipeline,
  sendClientMovePlayer,
  emitUpstreamAuthStep
}
