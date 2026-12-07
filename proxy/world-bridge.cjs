'use strict'

const { createWorld } = require('../bot/world.cjs')
const { EYE_HEIGHT } = require('./core/auth-pipeline.cjs')

function ensureProxyWorld (player, version) {
  if (player._proxyWorld) return player._proxyWorld
  const world = createWorld(version || '1.26.30')
  player._proxyWorld = world
  player._proxyRequestedSubchunks = new Map()
  return world
}

function requestProxySubchunks (player, deep = true) {
  const upstream = player?.upstream
  const world = player?._proxyWorld
  const pos = player?._proxyServerPos || player?._proxyClientPos
  if (!upstream || !world || !pos) return
  const baseCx = Math.floor(pos.x / 16)
  const baseCz = Math.floor(pos.z / 16)
  const baseCy = Math.floor(pos.y / 16)
  const xzRange = deep ? 3 : 1
  const worldMinCy = Number.isInteger(world.minSubchunkY) ? world.minSubchunkY : -4
  const worldMaxCy = Number.isInteger(world.maxSubchunkY) ? world.maxSubchunkY : 19
  const minCy = deep ? worldMinCy : Math.max(worldMinCy, baseCy - 2)
  const maxCy = deep ? worldMaxCy : Math.min(worldMaxCy, baseCy + 2)

  if (!(player._proxyRequestedSubchunks instanceof Map)) player._proxyRequestedSubchunks = new Map()
  const now = Date.now()
  const inFlightMs = 5000
  const missing = []
  for (let dx = -xzRange; dx <= xzRange; dx++) {
    for (let dz = -xzRange; dz <= xzRange; dz++) {
      const cx = baseCx + dx
      const cz = baseCz + dz
      if (!world.hasColumnCoords(cx, cz)) continue
      for (let absCy = minCy; absCy <= maxCy; absCy++) {
        const key = `${cx},${absCy},${cz}`
        if (world.hasSectionAt?.(cx, absCy, cz)) {
          player._proxyRequestedSubchunks.delete(key)
          continue
        }
        const requestedAt = player._proxyRequestedSubchunks.get(key)
        if (requestedAt && now - requestedAt < inFlightMs) continue
        // SubChunkRequest requests are signed-byte offsets from origin, not
        // absolute chunk coordinates. Mark each entry only when its batch is
        // actually queued so large scans cannot strand unsent requests.
        missing.push({ key, packet: { x: dx, y: absCy - baseCy, z: dz } })
      }
    }
  }
  if (!missing.length) return
  let queuedCount = 0
  for (let i = 0; i < missing.length; i += 128) {
    const batch = missing.slice(i, i + 128)
    try {
      upstream.queue('subchunk_request', {
        dimension: Number.isInteger(world.dimensionId) ? world.dimensionId : 0,
        origin: { x: baseCx, y: baseCy, z: baseCz },
        requests: batch.map(item => item.packet)
      })
      for (const item of batch) player._proxyRequestedSubchunks.set(item.key, now)
      queuedCount += batch.length
      player._proxySubchunkRequestError = null
    } catch (error) {
      player._proxySubchunkRequestError = error?.message || String(error)
      if (typeof player._proxyWorldLogger?.error === 'function') {
        player._proxyWorldLogger.error(`Subchunk request failed for ${player.profile?.name || 'player'}: ${player._proxySubchunkRequestError}`)
      }
      break
    }
  }
  player._proxySubchunkRequestsQueued = (player._proxySubchunkRequestsQueued || 0) + queuedCount
  if (queuedCount && now - (player._proxySubchunkLastLoggedAt || 0) >= 4000) {
    player._proxySubchunkLastLoggedAt = now
    player._proxyWorldLogger?.info?.(
      `Subchunk requests queued for ${player.profile?.name || 'player'}: ${queuedCount} around ${baseCx},${baseCy},${baseCz} (decoded=${world.subchunkCount || 0})`
    )
  }
}

function bindWorldBridge (player, version, logger) {
  if (!player || player._proxyWorldBound) return
  player._proxyWorldBound = true
  player._proxyWorldLogger = logger || player._proxyWorldLogger
  const world = ensureProxyWorld(player, version)

  player.on('clientbound', (data) => {
    if (!data?.name || !data.params) return
    const n = data.name
    const p = data.params
    if (n === 'start_game') {
      world.onStartGame(p)
      if (player._proxyRequestedSubchunks) player._proxyRequestedSubchunks.clear()
      return
    }
    if (n === 'item_registry') {
      world.onItemRegistry(p)
      return
    }
    if (n === 'creative_content') {
      world.onCreativeContent(p)
      return
    }
    if (n === 'change_dimension') {
      world.setDimension(p.dimension ?? p.dimension_id ?? 0)
      if (player._proxyRequestedSubchunks) player._proxyRequestedSubchunks.clear()
      return
    }
    if (n === 'transfer') {
      if (player._proxyRequestedSubchunks) player._proxyRequestedSubchunks.clear()
      return
    }
    if (n === 'level_chunk') {
      const info = world.onLevelChunk(p)
      if (info && info.needsSubchunks && player._proxyRequestedSubchunks) {
        const minCy = Number.isInteger(world.minSubchunkY) ? world.minSubchunkY : -4
        const maxCy = Number.isInteger(world.maxSubchunkY) ? world.maxSubchunkY : 19
        for (let absCy = minCy; absCy <= maxCy; absCy++) {
          player._proxyRequestedSubchunks.delete(`${info.cx},${absCy},${info.cz}`)
        }
        if (player._tpmineEnabled || !world.isReady) {
          requestProxySubchunks(player, true)
        }
      }
      return
    }
    if (n === 'subchunk') {
      player._proxySubchunkPacketsReceived = (player._proxySubchunkPacketsReceived || 0) + 1
      player._proxyLastSubchunkAt = Date.now()
      const res = world.onSubChunk(p)
      if (res && Array.isArray(res.retryKeys) && player._proxyRequestedSubchunks) {
        for (const k of res.retryKeys) player._proxyRequestedSubchunks.delete(k)
      }
      const now = Date.now()
      if (now - (player._proxySubchunkResponseLastLoggedAt || 0) >= 4000) {
        player._proxySubchunkResponseLastLoggedAt = now
        const entries = Array.isArray(p.entries) ? p.entries.length : 0
        const retries = Array.isArray(res?.retryKeys) ? res.retryKeys.length : 0
        const decode = world.lastDecodeError ? ` decodeError=${world.lastDecodeError}` : ''
        player._proxyWorldLogger?.info?.(
          `Subchunk response for ${player.profile?.name || 'player'}: packets=${player._proxySubchunkPacketsReceived} entries=${entries} decoded=${world.subchunkCount || 0} retries=${retries}${decode}`
        )
      }
      return
    }
    if (n === 'update_block' || n === 'update_block_synced') {
      world.onUpdateBlock(p)
      return
    }
    if (n === 'update_subchunk_blocks') {
      world.onUpdateSubchunkBlocks(p)
      return
    }
    if (n === 'block_entity_data') {
      world.onBlockEntityData(p)
    }
  })

  player.on('serverbound', (data) => {
    if (data.name !== 'player_auth_input' || !data.params?.position) return
    if (!world.isReady) {
      const feet = {
        x: data.params.position.x,
        y: data.params.position.y - EYE_HEIGHT,
        z: data.params.position.z
      }
      world.verifyAt(feet)
    }
  })
}

module.exports = {
  ensureProxyWorld,
  requestProxySubchunks,
  bindWorldBridge
}
