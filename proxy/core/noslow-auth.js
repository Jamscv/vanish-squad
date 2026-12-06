'use strict'

const SLOW_FLAGS = [
  'start_using_item',
  'using_item',
  'eating',
  'blocking',
  'start_blocking',
  'sneak_blocking',
  'continue_using_item',
  'item_use'
]

const MOVE_BOOST = 5

function isUsingSlowItem (flags) {
  if (!flags || typeof flags !== 'object') return false
  return SLOW_FLAGS.some(f => flags[f])
}

function boostVec (v) {
  if (!v || typeof v !== 'object') return
  if (v.x) v.x *= MOVE_BOOST
  if (v.z) v.z *= MOVE_BOOST
  if (v.y) v.y *= MOVE_BOOST
}

function restoreFullMoveVectors (params) {
  const flags = params.input_data || {}
  const fwd = flags.forward ? 1 : (flags.backward ? -1 : 0)
  const strafe = flags.right ? 1 : (flags.left ? -1 : 0)

  if (fwd || strafe) {
    const mv = { x: strafe, z: fwd }
    params.move_vector = { ...mv }
    params.raw_move_vector = { ...mv }
    params.analogue_move_vector = { ...mv }
    return
  }

  boostVec(params.move_vector)
  boostVec(params.raw_move_vector)
  boostVec(params.analogue_move_vector)
}

function ensureSprint (flags) {
  if (!flags) return
  if (flags.forward || flags.left || flags.right || flags.backward) {
    flags.sprinting = true
    flags.start_sprinting = true
  }
}

function patchAuthForItemUse (player, params, opts = {}) {
  const flags = params.input_data
  if (!isUsingSlowItem(flags)) return false

  params.on_ground = false
  restoreFullMoveVectors(params)
  ensureSprint(flags)
  if (params.delta) params.delta = { x: 0, y: 0, z: 0 }
  return true
}

module.exports = {
  isUsingSlowItem,
  patchAuthForItemUse
}