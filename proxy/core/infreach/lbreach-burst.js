'use strict'

/**
 * LbreachOLD burst path (TRV / DroopyClient LbReach.cpp).
 * 3-block steps out → attack at target → steps back → snap to live auth pos.
 */

const { kaKey, sendAuraBurstPos, queueEntityAttack } = require('./ka-entities')

const STEP_DIST = 3.0
const MELEE_RANGE = 4.5

function lerp (start, end, t) {
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
    z: start.z + (end.z - start.z) * t
  }
}

function queueSwing (player, myRid) {
  if (myRid == null) return
  const pkt = {
    action_id: 'swing_arm',
    runtime_entity_id: BigInt(myRid),
    data: 0,
    has_swing_source: true,
    swing_source: 'interact'
  }
  try { player.upstream.queue('animate', pkt) } catch (e) {}
  try { player.queue('animate', pkt) } catch (e) {}
}

function snapLivePos (player, myRid, start) {
  const live = player._kaPos || player._meteorauraPos
  if (!live) return
  if (start && live.x === start.x && live.y === start.y && live.z === start.z) return
  sendAuraBurstPos(player, live)
  const rot = player._meteorauraRot || player._kaRot || { pitch: 0, yaw: 0 }
  try {
    player.queue('move_player', {
      runtime_id: Number(myRid),
      position: { x: live.x, y: live.y, z: live.z },
      pitch: rot.pitch,
      yaw: rot.yaw,
      head_yaw: rot.yaw,
      mode: 'teleport',
      on_ground: true,
      ridden_runtime_id: 0,
      teleport: { cause: 'unknown', source_entity_type: 0 },
      tick: 0n
    })
  } catch (e) {}
}

function runLbreachBurst (player, targetRid, targetPos, options = {}) {
  if (!player?.upstream || targetRid == null || !targetPos) return false

  const myRid = options.myRid != null ? options.myRid : (player._meteorauraRid || player._kaRid || player._kaRuntimeId)
  const startPos = options.startPos || player._kaPos || player._meteorauraPos
  if (!startPos || myRid == null) return false

  const start = { x: startPos.x, y: startPos.y, z: startPos.z }
  const key = kaKey(targetRid) || String(targetRid)
  const freshMap = options.entityMap
  const freshEnt = freshMap?.get?.(key)
  const end = freshEnt
    ? { x: freshEnt.x, y: freshEnt.y, z: freshEnt.z }
    : { x: targetPos.x, y: targetPos.y, z: targetPos.z }

  const dist = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)
  const useBurst = options.forceBurst || dist > MELEE_RANGE

  if (!useBurst) {
    const attacked = queueEntityAttack(player, key, start)
    if (attacked) queueSwing(player, myRid)
    return attacked
  }

  const packets = Math.max(1, Math.floor(dist / STEP_DIST))

  for (let i = 1; i <= packets; i++) {
    sendAuraBurstPos(player, lerp(start, end, i / packets))
  }
  sendAuraBurstPos(player, end)

  const attacked = queueEntityAttack(player, key, end)
  if (attacked) queueSwing(player, myRid)

  for (let i = packets; i >= 0; i--) {
    sendAuraBurstPos(player, lerp(start, end, i / packets))
  }

  snapLivePos(player, myRid, start)
  return attacked
}

module.exports = {
  STEP_DIST,
  MELEE_RANGE,
  runLbreachBurst,
  queueSwing,
  snapLivePos
}