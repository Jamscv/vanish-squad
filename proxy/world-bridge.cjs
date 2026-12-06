'use strict'

const { createWorld } = require('../bot/world.cjs')
const { EYE_HEIGHT } = require('./core/auth-pipeline.cjs')

function ensureProxyWorld (player, version) {
  if (player._proxyWorld) return player._proxyWorld
  const world = createWorld(version || '1.26.30')
  player._proxyWorld = world
  player._proxyRequestedSubchunks = new Set()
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
  const minCy = deep ? -4 : Math.max(-4, baseCy - 2)
  const maxCy = deep ? 12 : Math.min(19, baseCy + 2)

  if (!player._proxyRequestedSubchunks) player._proxyRequestedSubchunks = new Set()
  const missing = []
  for (let dx = -xzRange; dx <= xzRange; dx++) {
    for (let dz = -xzRange; dz <= xzRange; dz++) {
      const cx = baseCx + dx
      const cz = baseCz + dz
      if (!world.hasColumnCoords(cx, cz)) continue
      if (world.hasDeepSectionsAt(cx, cz)) continue
      for (let absCy = minCy; absCy <= maxCy; absCy++) {
        const key = `${cx},${absCy},${cz}`
        if (player._proxyRequestedSubchunks.has(key)) continue
        player._proxyRequestedSubchunks.add(key)
        missing.push({ dx: cx, dy: absCy, dz: cz })
      }
    }
  }
  if (!missing.length) return
  try {
    upstream.queue('subchunk_request', {
      dimension: 0,
      origin: { x: 0, y: 0, z: 0 },
      requests: missing.slice(0, 128)
    })
  } catch (_) {}
}

function bindWorldBridge (player, version) {
  if (!player || player._proxyWorldBound) return
  player._proxyWorldBound = true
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
    if (n === 'change_dimension' || n === 'transfer') {
      if (player._proxyRequestedSubchunks) player._proxyRequestedSubchunks.clear()
      return
    }
    if (n === 'level_chunk') {
      const info = world.onLevelChunk(p)
      if (info && info.needsSubchunks && player._proxyRequestedSubchunks) {
        for (let absCy = -4; absCy <= 19; absCy++) {
          player._proxyRequestedSubchunks.delete(`${info.cx},${absCy},${info.cz}`)
        }
        if (player._tpmineEnabled || !world.isReady) {
          requestProxySubchunks(player, true)
        }
      }
      return
    }
    if (n === 'subchunk') {
      const res = world.onSubChunk(p)
      if (res && Array.isArray(res.retryKeys) && player._proxyRequestedSubchunks) {
        for (const k of res.retryKeys) player._proxyRequestedSubchunks.delete(k)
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
