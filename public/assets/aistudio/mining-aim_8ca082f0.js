'use strict'

/**
 * Lifeboat / Orion mining aim — auth position is eye height (not feet).
 * Sets pitch, yaw, interact_rotation, and camera_orientation on each break tick.
 */

const { rotToCameraOrientation } = require('./combat-target')

// Lifeboat PlayerAuthInput.position.y is eye height (see combat-target.js).
const AUTH_POS_IS_EYE = true
const FEET_EYE_OFFSET = 1.62

// Stand ~1 block south of ore, eye just above block top (not inside the ore).
const MINE_STAND_Y_ABOVE = 1.02
const MINE_STAND_Z_OFFSET = 1.62

function eyeFromAuth (playerPos) {
  return {
    x: playerPos.x,
    y: playerPos.y + (AUTH_POS_IS_EYE ? 0 : FEET_EYE_OFFSET),
    z: playerPos.z
  }
}

function blockCenter (block) {
  const x = typeof block.x === 'number' ? block.x : 0
  const y = typeof block.y === 'number' ? block.y : 0
  const z = typeof block.z === 'number' ? block.z : 0
  const intX = Number.isInteger(x) && x === Math.floor(x)
  const intY = Number.isInteger(y) && y === Math.floor(y)
  const intZ = Number.isInteger(z) && z === Math.floor(z)
  return {
    x: intX ? x + 0.5 : x,
    y: intY ? y + 0.5 : y,
    z: intZ ? z + 0.5 : z
  }
}

function lookAtBlock (playerPos, block) {
  const eye = eyeFromAuth(playerPos)
  const center = blockCenter(block)
  const dx = center.x - eye.x
  const dy = center.y - eye.y
  const dz = center.z - eye.z
  const horiz = Math.sqrt(dx * dx + dz * dz)
  return {
    yaw: (Math.atan2(-dx, dz) * 180) / Math.PI,
    pitch: (Math.atan2(-dy, horiz) * 180) / Math.PI
  }
}

/** Bedrock BlockFace: 0=down, 1=up, 2=north, 3=south, 4=east, 5=west */
function pickBlockFace (playerPos, block) {
  const eye = eyeFromAuth(playerPos)
  const center = blockCenter(block)
  const dx = eye.x - center.x
  const dy = eye.y - center.y
  const dz = eye.z - center.z
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  const az = Math.abs(dz)
  if (ay >= ax && ay >= az) return dy > 0 ? 1 : 0
  if (az >= ax) return dz > 0 ? 3 : 2
  return dx > 0 ? 4 : 5
}

function applyMiningLook (authParams, playerPos, block) {
  if (!authParams || !playerPos || !block) return null
  const angles = lookAtBlock(playerPos, block)
  authParams.pitch = angles.pitch
  authParams.yaw = angles.yaw
  authParams.head_yaw = angles.yaw
  authParams.interact_rotation = { x: angles.pitch, z: angles.yaw }
  authParams.camera_orientation = rotToCameraOrientation(angles.pitch, angles.yaw)
  return angles
}

/** Orion-style stand beside ore (south offset), not inside the block column. */
function mineStandPos (ore) {
  return {
    x: ore.x + 0.5,
    y: ore.y + MINE_STAND_Y_ABOVE,
    z: ore.z + MINE_STAND_Z_OFFSET
  }
}

function queuePickaxeSwing (player) {
  const rid = player?._runtimeId || player?._amRid
  if (rid == null) return
  const pkt = {
    action_id: 'swing_arm',
    runtime_entity_id: BigInt(rid),
    data: 0,
    has_swing_source: false
  }
  try { player.queue('animate', pkt) } catch (e) {}
  try { if (player.upstream) player.upstream.queue('animate', pkt) } catch (e) {}
}

module.exports = {
  AUTH_POS_IS_EYE,
  FEET_EYE_OFFSET,
  MINE_STAND_Y_ABOVE,
  MINE_STAND_Z_OFFSET,
  eyeFromAuth,
  blockCenter,
  lookAtBlock,
  pickBlockFace,
  applyMiningLook,
  mineStandPos,
  queuePickaxeSwing
}