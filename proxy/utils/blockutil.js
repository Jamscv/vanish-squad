'use strict'

const { lookAtBlock, pickBlockFace, applyMiningLook } = require('../core/mining-aim')

const ACTION_MAP = {
  start_break: 1,
  stop_break: 2,
  crack_break: 5
}

function breakBlock(player, authParams, target, face = 1, state, breakDuration = 1200) {
  if (!player || !authParams || !target || !state) return false

  const now = Date.now()
  const pos = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) }
  let currentActions = []

  if (!state.startedAt) {
    state.startedAt = now
    state.stoppedSent = false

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
    currentActions = [
      { action: 'crack_break', position: pos, face }
    ]
  }

  if (authParams.position) {
    applyMiningLook(authParams, authParams.position, pos)
  }

  if (authParams.input_data && typeof authParams.input_data === 'object') {
    authParams.input_data.block_action = true
    authParams.input_data.block_breaking_delay_enabled = true
  }

  const existingActions = Array.isArray(authParams.block_action) ? authParams.block_action : []
  authParams.block_action = [...existingActions, ...currentActions]

  for (const act of currentActions) {
    sendPlayerAction(player, act.action, act.position, act.face)
  }

  return state.stoppedSent
}

function sendPlayerAction(player, actionName, position, face = 1) {
  const actionId = ACTION_MAP[actionName]
  if (actionId === undefined) return
  try {
    player.upstream.queue('player_action', {
      runtime_entity_id: BigInt(player._runtimeId || 1),
      action: actionId,
      position,
      result_position: { x: 0, y: 0, z: 0 },
      face
    })
  } catch (e) {}
}

module.exports = { breakBlock, lookAtBlock, pickBlockFace, applyMiningLook }
