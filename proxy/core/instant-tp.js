'use strict'

const { triggerModuleTpPulse } = require('./mod-status')
// anti kick. coded by dani
const MAX_PACKET_STEP   = 6.0
const LONG_DIST_STEP    = 8.0
const TICKS_PER_STEP    = 1
const ARRIVE_DISTANCE   = 0.1

function instantFlight (player, authParams, dest, rid, options = {}) {
  if (!dest) return true

  let currentX = authParams.position.x
  let currentY = authParams.position.y
  let currentZ = authParams.position.z
  let lastTickValue = typeof authParams.tick === 'bigint' ? Number(authParams.tick) : (Number(authParams.tick) || 0)
  let isFlying = true

  const arriveDist  = options.arriveDistance !== undefined ? options.arriveDistance : ARRIVE_DISTANCE
  const stepSize    = options.stepSize       !== undefined ? options.stepSize       : MAX_PACKET_STEP
  const ticksPerStep = options.ticksPerStep  !== undefined ? options.ticksPerStep   : TICKS_PER_STEP
  const keepTick    = options.keepTick === true
  const tickZero    = options.tickZero === true
  const onGround    = options.onGround === true

  while (isFlying) {
    const lastX = currentX
    const lastY = currentY
    const lastZ = currentZ

    const dx = dest.x - currentX
    const dy = dest.y - currentY
    const dz = dest.z - currentZ
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)

    if (dist < arriveDist) {
      currentX = dest.x
      currentY = dest.y
      currentZ = dest.z
      isFlying = false
    } else {
      let stepLimit = stepSize
      if (dist > 1000.0) {
        stepLimit = LONG_DIST_STEP
      }
      const step = Math.min(stepLimit, dist)
      const ratio = step / dist
      currentX += dx * ratio
      currentY += dy * ratio
      currentZ += dz * ratio
    }

    lastTickValue += ticksPerStep

    if (isFlying) {
      const subPacket = {
        ...authParams,
        position: { x: currentX, y: currentY, z: currentZ },
        tick: tickZero ? 0n : BigInt(lastTickValue),
        delta: authParams.delta ? { x: currentX - lastX, y: currentY - lastY, z: currentZ - lastZ } : undefined
      }
      player.upstream.queue('player_auth_input', subPacket)
    }
  }

  const prevX = authParams.position.x
  const prevY = authParams.position.y
  const prevZ = authParams.position.z

  authParams.position.x = currentX
  authParams.position.y = currentY
  authParams.position.z = currentZ
  
  if (tickZero) authParams.tick = 0n
  else if (!keepTick) authParams.tick = BigInt(lastTickValue)
  
  if (authParams.delta) {
    authParams.delta.x = currentX - prevX
    authParams.delta.y = currentY - prevY
    authParams.delta.z = currentZ - prevZ
  }

  player.queue('move_player', {
    runtime_id: Number(rid),
    position: { x: currentX, y: currentY, z: currentZ },
    pitch: authParams.pitch || 0,
    yaw: authParams.yaw || 0,
    head_yaw: authParams.yaw || 0,
    mode: 'teleport',
    on_ground: true,
    ridden_runtime_id: 0,
    teleport: { cause: 'unknown', source_entity_type: 0 },
    tick: tickZero ? 0n : BigInt(lastTickValue)
  })
  
  
  return true
}

module.exports = { instantFlight }