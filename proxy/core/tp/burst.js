'use strict'

const { BURST_STEP, BURST_MAX_STEPS, ARRIVE_EPS } = require('./config')
const { vec3, burstTick } = require('./utils')
const { buildAuthFromPlayer, queueUpstreamAuth } = require('./packets')
const { setPhase, PHASE } = require('./state')

/**
 * Server-side path: stepped PlayerAuthInput from origin → destination.
 * Reason: Bedrock server validates movement incrementally; one giant jump is rejected.
 */
function runBurst (player, origin, destination, authBase, maxStep = BURST_STEP) {
  if (!player.upstream) return { ok: false, steps: 0 }

  const from = vec3(origin)
  const to = vec3(destination)
  const stepLimit = Number.isFinite(Number(maxStep)) ? Math.max(0.25, Number(maxStep)) : BURST_STEP
  const base = authBase || {}
  const baseTick = base.tick ?? 0
  let cur = { ...from }
  let steps = 0

  setPhase(player, PHASE.BURSTING)

  while (
    steps < BURST_MAX_STEPS &&
    (Math.abs(cur.x - to.x) > ARRIVE_EPS ||
     Math.abs(cur.y - to.y) > ARRIVE_EPS ||
     Math.abs(cur.z - to.z) > ARRIVE_EPS)
  ) {
    steps++
    const dx = to.x - cur.x
    const dy = to.y - cur.y
    const dz = to.z - cur.z
    const dist = Math.hypot(dx, dy, dz)
    const step = Math.min(stepLimit, dist)
    const r = step / dist
    cur = { x: cur.x + dx * r, y: cur.y + dy * r, z: cur.z + dz * r }

    const pkt = buildAuthFromPlayer(
      player,
      base,
      cur,
      burstTick(player, baseTick, steps),
      true
    )
    if (!queueUpstreamAuth(player, pkt)) return { ok: false, steps }
  }

  const remaining = Math.hypot(to.x - cur.x, to.y - cur.y, to.z - cur.z)
  if (steps === 0 || remaining > ARRIVE_EPS) {
    const queued = queueUpstreamAuth(player, buildAuthFromPlayer(
      player,
      base,
      to,
      burstTick(player, baseTick, steps + 1),
      true
    ))
    if (!queued) return { ok: false, steps }
  }

  return { ok: true, steps: steps + 1 }
}

module.exports = { runBurst }
