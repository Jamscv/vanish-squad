'use strict'

let prismarineRegistry = null
let bedrock118Chunk = null
let SubChunk = null
let PalettedStorage = null
let Stream = null
let constants = null
let prismarineBlock = null
let prismarineNbt = null
let Vec3 = null

try {
  prismarineRegistry = require('prismarine-registry')
  bedrock118Chunk = require('prismarine-chunk/src/bedrock/1.18/chunk')
  SubChunk = require('prismarine-chunk/src/bedrock/1.18/SubChunk')
  PalettedStorage = require('prismarine-chunk/src/bedrock/common/PalettedStorage')
  Stream = require('prismarine-chunk/src/bedrock/common/Stream')
  constants = require('prismarine-chunk/src/bedrock/common/constants')
  prismarineBlock = require('prismarine-block')
  prismarineNbt = require('prismarine-nbt')
  Vec3 = require('vec3').Vec3
} catch (e) {
  console.log('[world] chunk decoder unavailable:', e && e.message ? e.message : e)
}

let SafeSubChunk = null
if (SubChunk && PalettedStorage) {
  SafeSubChunk = class SafeSubChunk extends SubChunk {
    resolveRuntimeBlock (runtimeId) {
      const byRt = this.registry.blocksByRuntimeId
      const raw = byRt && byRt.__raw ? byRt.__raw[runtimeId] : (byRt && byRt[runtimeId])
      if (raw && raw.name && !String(raw.name).startsWith('custom_block_')) return raw
      const st = this.registry.blockStates && this.registry.blockStates[runtimeId]
      if (st && st.name) return { stateId: runtimeId, ...st }
      if (byRt && byRt[runtimeId]) return byRt[runtimeId]
      return { stateId: runtimeId, id: runtimeId, name: 'custom_block_' + runtimeId, boundingBox: 'block' }
    }

    loadRuntimePalette (storageLayer, stream, paletteSize) {
      this.palette[storageLayer] = []
      for (let i = 0; i < paletteSize; i++) {
        const runtimeId = stream.readZigZagVarInt()
        const block = this.resolveRuntimeBlock(runtimeId)
        this.palette[storageLayer][i] = { stateId: block.stateId != null ? block.stateId : runtimeId, ...block, runtimeId, count: 0 }
      }
    }

    loadPalettedBlocks (storageLayer, stream, bitsPerBlock, format) {
      if ((format === constants.StorageType.Runtime) && (bitsPerBlock === 0)) {
        const runtimeId = stream.readZigZagVarInt()
        const block = this.resolveRuntimeBlock(runtimeId)
        this.blocks[storageLayer] = new PalettedStorage(1)
        this.palette[storageLayer] = [{
          stateId: block && block.stateId != null ? block.stateId : runtimeId,
          id: block && block.id != null ? block.id : runtimeId,
          name: (block && block.name) || ('custom_block_' + runtimeId),
          states: (block && block.states) || {},
          boundingBox: (block && block.boundingBox) || 'block',
          runtimeId,
          count: 4096
        }]
        return
      }
      return super.loadPalettedBlocks(storageLayer, stream, bitsPerBlock, format)
    }
  }
}

const NON_SOLID = new Set([
  'air', 'cave_air', 'void_air', 'water', 'flowing_water', 'lava', 'flowing_lava',
  'tallgrass', 'tall_grass', 'grass', 'short_grass', 'fern', 'large_fern',
  'deadbush', 'dead_bush', 'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet',
  'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'sunflower', 'lilac', 'rose_bush', 'peony',
  'double_plant', 'red_flower', 'yellow_flower', 'bush', 'firefly_bush',
  'leaf_litter', 'wildflowers', 'pink_petals', 'sweet_berry_bush', 'glow_lichen',
  'hanging_roots', 'spore_blossom', 'wheat', 'carrots', 'potatoes', 'beetroot',
  'sugar_cane', 'reeds', 'vine', 'torch', 'soul_torch', 'redstone_torch',
  'lantern', 'soul_lantern', 'snow_layer', 'carpet', 'pressure_plate',
  'stone_pressure_plate', 'wooden_pressure_plate', 'light_weighted_pressure_plate',
  'heavy_weighted_pressure_plate', 'rail', 'golden_rail', 'detector_rail',
  'activator_rail', 'lever', 'redstone_wire', 'tripwire', 'tripwire_hook',
  'string', 'cobweb', 'web', 'ladder', 'scaffolding', 'seagrass', 'kelp',
  'fire', 'soul_fire', 'portal', 'end_portal', 'waterlily'
])

function isBlockNameSolid (name) {
  if (!name) return false
  const n = String(name).toLowerCase().replace(/^minecraft:/, '')
  if (NON_SOLID.has(n)) return false
  if (
    n.includes('sign') ||
    n.includes('banner') ||
    n.includes('button') ||
    n.includes('sapling') ||
    n.includes('flower') ||
    n.includes('mushroom') ||
    n.includes('carpet') ||
    n.includes('torch')
  ) {
    return false
  }
  return true
}

function createWorld (version) {
  const columns = new Map()
  let registry = null
  let Block = null
  let ChunkColumn = null
  let verified = false
  let disabled = false
  let minY = -64
  let worldHeight = 384
  let defaultAirStateId = null
  const airStateIds = new Set()
  const overlayBlocks = new Map()
  const blockEntities = new Map()
  const runtimeNameById = new Map()
  let customAirDetected = false
  let decodedSubchunks = 0
  let lastDecodeError = null
  let lastScanStats = { columns: 0, sections: 0, matches: 0, runtimeIds: 0 }

  function ingestRuntimeBlockName (rid, rawName) {
    if (rid == null || !rawName) return
    const numRid = Number(rid)
    if (!Number.isFinite(numRid)) return
    const clean = String(rawName).toLowerCase().replace(/^minecraft:/, '').trim()
    if (!clean || clean.startsWith('custom_block_')) return
    runtimeNameById.set(numRid, clean)
    if (clean === 'air' || clean === 'cave_air' || clean === 'void_air') {
      airStateIds.add(numRid)
    }
  }

  function initRegistry () {
    if (!prismarineRegistry || !bedrock118Chunk || !Vec3) return
    const candidates = [
      version ? 'bedrock_' + version : null,
      'bedrock_1.26.60',
      'bedrock_1.21.60',
      'bedrock_1.21.50',
      'bedrock_1.21.0'
    ].filter(Boolean)

    for (const v of candidates) {
      try {
        const reg = prismarineRegistry(v)
        if (reg) {
          registry = reg
          if (reg.blocksByName && reg.blocksByName.air && reg.blocksByName.air.defaultState != null) {
            defaultAirStateId = reg.blocksByName.air.defaultState
            airStateIds.add(defaultAirStateId)
          }
          ChunkColumn = bedrock118Chunk(reg)
          Block = prismarineBlock(reg)
          break
        }
      } catch (e) { /* try next */ }
    }
  }

  initRegistry()

  let hashedBlockIds = null

  function wrapRuntimePaletteProxy () {
    if (!registry || !registry.blocksByRuntimeId) return
    const rawMap = registry.blocksByRuntimeId
    if (rawMap.__vanishProxied) return
    const proxied = new Proxy(rawMap, {
      get (target, prop) {
        if (prop === '__vanishProxied') return true
        if (prop === '__raw') return target
        if (prop in target) return target[prop]
        const num = Number(prop)
        if (!Number.isNaN(num)) {
          if (registry.blockStates && registry.blockStates[num]) {
            return { stateId: num, ...registry.blockStates[num] }
          }
          return { stateId: num, id: num, name: 'custom_block_' + num, boundingBox: 'block' }
        }
        return undefined
      }
    })
    registry.blocksByRuntimeId = proxied
  }

  function onStartGame (packet) {
    if (!packet || !registry) return
    runtimeNameById.clear()
    hashedBlockIds = packet.block_network_ids_are_hashes != null ? !!packet.block_network_ids_are_hashes : null
    try {
      if (typeof registry.handleStartGame === 'function') {
        registry.handleStartGame({ ...packet, itemstates: packet.itemstates || [] })
      }
      wrapRuntimePaletteProxy()
      if (registry.blocksByName && registry.blocksByName.air && registry.blocksByName.air.defaultState != null) {
        defaultAirStateId = registry.blocksByName.air.defaultState
        airStateIds.add(defaultAirStateId)
      }
      if (Array.isArray(packet.block_properties)) {
        for (let i = 0; i < packet.block_properties.length; i++) {
          if (packet.block_properties[i]?.name) ingestRuntimeBlockName(i, packet.block_properties[i].name)
        }
      }
      if (Array.isArray(packet.itemstates)) {
        for (const it of packet.itemstates) {
          if (it) ingestRuntimeBlockName(it.runtime_id ?? it.id, it.name || it.name_string)
        }
      }
      Block = prismarineBlock(registry)
      ChunkColumn = bedrock118Chunk(registry)
    } catch (e) { /* mantener fallback */ }
    setDimension(packet.dimension || 0)
  }

  function onItemRegistry (packet) {
    const states = packet?.itemstates
    if (!Array.isArray(states) || disabled) return 0
    let added = 0
    for (const it of states) {
      if (!it) continue
      const rid = it.runtime_id ?? it.id
      const name = it.name || it.name_string
      if (rid != null && name) {
        ingestRuntimeBlockName(rid, name)
        added++
      }
    }
    return added
  }

  function onCreativeContent (packet) {
    const items = packet?.items
    if (!Array.isArray(items) || disabled) return 0
    let added = 0
    for (const entry of items) {
      const item = entry?.item || entry
      if (!item) continue
      const rid = Number(item.block_runtime_id)
      if (!Number.isFinite(rid) || rid === 0) continue
      let name = typeof item.name === 'string' ? item.name : null
      if (!name && registry && registry.blockStates && registry.blockStates[rid]) {
        name = registry.blockStates[rid].name
      }
      if (name) {
        ingestRuntimeBlockName(rid, name)
        added++
      }
    }
    return added
  }

  function setDimension (dim) {
    if (dim === 'nether' || dim === 1) {
      minY = 0
      worldHeight = 128
    } else if (dim === 'end' || dim === 2) {
      minY = 0
      worldHeight = 256
    } else {
      minY = -64
      worldHeight = 384
    }
    clear()
  }

  function resetVerification () {
    verified = false
    customAirDetected = false
    airStateIds.clear()
    if (defaultAirStateId != null) airStateIds.add(defaultAirStateId)
  }

  function clear () {
    columns.clear()
    overlayBlocks.clear()
    blockEntities.clear()
    decodedSubchunks = 0
    lastDecodeError = null
    lastScanStats = { columns: 0, sections: 0, matches: 0, runtimeIds: 0 }
    resetVerification()
  }

  function getOrCreateColumn (cx, cz) {
    if (!ChunkColumn || disabled) return null
    const key = cx + ',' + cz
    let col = columns.get(key)
    if (!col) {
      try {
        col = new ChunkColumn({ minY, worldHeight })
        columns.set(key, col)
      } catch (e) {
        disabled = true
        return null
      }
    }
    return col
  }

  function hasColumnAt (x, z) {
    const cx = Math.floor(x) >> 4
    const cz = Math.floor(z) >> 4
    return columns.has(cx + ',' + cz)
  }

  function hasColumnCoords (cx, cz) {
    return columns.has(cx + ',' + cz)
  }

  function hasSectionAt (cx, cy, cz) {
    const col = columns.get(cx + ',' + cz)
    return !!(col && col.getSection({ y: cy * 16 }))
  }

  function hasDeepSectionsAt (x, z) {
    const cx = Math.floor(x) >> 4
    const cz = Math.floor(z) >> 4
    const col = columns.get(cx + ',' + cz)
    if (!col) return false
    for (let cy = -4; cy <= 0; cy++) {
      if (col.getSection({ y: cy * 16 })) return true
    }
    return false
  }

  function onLevelChunk (packet) {
    if (!packet || !ChunkColumn || disabled) return null
    const cx = packet.x
    const cz = packet.z
    if (cx == null || cz == null) return null
    const col = getOrCreateColumn(cx, cz)
    if (!col) return null
    if (overlayBlocks.size > 0) {
      const nowTs = Date.now()
      for (const [k, ov] of Array.from(overlayBlocks.entries())) {
        if (ov && (nowTs - (ov.ts || 0)) < 8000) continue
        const [ox, , oz] = k.split(',').map(Number)
        if ((ox >> 4) === cx && (oz >> 4) === cz) overlayBlocks.delete(k)
      }
    }
    if (packet.highest_subchunk_count != null) {
      col._highestSubchunk = packet.highest_subchunk_count
    }

    if (packet.sub_chunk_count === -2 || packet.sub_chunk_count === -1) {
      return { needsSubchunks: true, cx, cz, highestSubchunk: packet.highest_subchunk_count }
    }
    const SubCls = SafeSubChunk || SubChunk
    if (packet.sub_chunk_count > 0 && packet.payload && Stream && SubCls && Block && constants) {
      try {
        wrapRuntimePaletteProxy()
        const stream = new Stream(packet.payload)
        col.sections = []
        let maxCy = col.minCY != null ? col.minCY - 1 : -5
        for (let i = 0; i < packet.sub_chunk_count; i++) {
          const sec = new SubCls(registry, Block, { y: i, subChunkVersion: col.subChunkVersion || 9 })
          sec.decode(constants.StorageType.Runtime, stream)
          // SubChunk v9 guarda Y como int8 con signo (ej. 252 = -4 para y=-64..-49)
          const signedY = sec.subChunkVersion >= 9
            ? (sec.y > 127 ? sec.y - 256 : sec.y)
            : (col.minCY + i)
          col.setSection(signedY, sec)
          if (signedY > maxCy) maxCy = signedY
          decodedSubchunks += 1
        }
        col._fullColumn = true
        col._maxDecodedCy = maxCy
        try {
          if (typeof col.loadBiomes === 'function' && stream.peek() != null) {
            col.loadBiomes(stream, constants.StorageType.Runtime)
            const borderLen = stream.readZigZagVarInt()
            if (borderLen >= 0 && borderLen <= 64) {
              stream.readBuffer(borderLen)
              parseTrailingBlockEntities(packet.payload, stream.readOffset)
            }
          }
        } catch (eBe) { /* biomes opcionales */ }
      } catch (e) {
        lastDecodeError = e && e.message ? e.message : String(e)
        // Fallback al decodificador base si el formato varia
        try {
          if (typeof col.networkDecodeNoCache === 'function') {
            col.networkDecodeNoCache(packet.payload, packet.sub_chunk_count)
            let maxCy = col.minCY != null ? col.minCY - 1 : -5
            let decodedCount = 0
            for (let cy = (col.minCY ?? -4); cy < (col.maxCY ?? 20); cy++) {
              if (col.getSection({ y: cy * 16 })) {
                maxCy = cy
                decodedCount += 1
              }
            }
            if (col.blockEntities && typeof col.blockEntities === 'object') {
              for (const be of Object.values(col.blockEntities)) {
                recordBlockEntityNbt(be)
              }
            }
            decodedSubchunks += decodedCount
            col._fullColumn = true
            col._maxDecodedCy = maxCy
          }
        } catch (e2) { /* ignorar chunk incompatible */ }
      }
    } else if (packet.payload && (packet.sub_chunk_count === 0) && Stream && typeof col.loadBiomes === 'function') {
      try {
        const stream = new Stream(packet.payload)
        col.loadBiomes(stream, constants.StorageType.Runtime)
        const borderLen = stream.readZigZagVarInt()
        if (borderLen >= 0 && borderLen <= 64) {
          stream.readBuffer(borderLen)
          parseTrailingBlockEntities(packet.payload, stream.readOffset)
        }
      } catch (e3) { /* ignorar */ }
    }
    return { needsSubchunks: false, cx, cz }
  }

  function onSubChunk (packet) {
    if (!packet || !ChunkColumn || disabled || !Array.isArray(packet.entries)) return { retryKeys: [] }
    const origin = packet.origin || { x: 0, y: 0, z: 0 }
    const SubCls = SafeSubChunk || SubChunk
    wrapRuntimePaletteProxy()
    const retryKeys = []
    for (const entry of packet.entries) {
      if (!entry) continue
      const cx = origin.x + (entry.dx || 0)
      const cy = origin.y + (entry.dy || 0)
      const cz = origin.z + (entry.dz || 0)
      if (overlayBlocks.size > 0 && (entry.result === 'success' || entry.result === 'success_all_air')) {
        const nowTs = Date.now()
        for (const [k, ov] of Array.from(overlayBlocks.entries())) {
          if (ov && (nowTs - (ov.ts || 0)) < 8000) continue
          const [ox, oy, oz] = k.split(',').map(Number)
          if ((ox >> 4) === cx && (oy >> 4) === cy && (oz >> 4) === cz) overlayBlocks.delete(k)
        }
      }
      if (entry.result === 'chunk_not_found') {
        retryKeys.push(cx + ',' + cy + ',' + cz)
        continue
      }
      if (entry.result === 'success_all_air') {
        const col = getOrCreateColumn(cx, cz)
        if (col && SubCls && Block) {
          try {
            const airSec = SubCls.create(registry, Block, cy)
            col.setSection(cy, airSec)
            decodedSubchunks += 1
          } catch (e) {}
        }
        continue
      }
      if (entry.result === 'y_index_out_of_bounds') {
        const col = columns.get(cx + ',' + cz)
        const minCy = col && col.minCY != null ? col.minCY : -4
        const maxCy = col && col.maxCY != null ? col.maxCY : 20
        if (col && cy >= 0 && cy >= minCy && cy < maxCy && SubCls && Block) {
          try {
            const airSec = SubCls.create(registry, Block, cy)
            col.setSection(cy, airSec)
            decodedSubchunks += 1
          } catch (e) {}
        }
        continue
      }
      if (entry.result !== 'success' || !entry.payload) continue
      const col = getOrCreateColumn(cx, cz)
      if (!col) continue
      try {
        if (Stream && SubCls && Block && constants) {
          const stream = new Stream(entry.payload)
          const sec = new SubCls(registry, Block, { y: cy, subChunkVersion: col.subChunkVersion || 9 })
          sec.decode(constants.StorageType.Runtime, stream)
          col.setSection(cy, sec)
          decodedSubchunks += 1
          parseTrailingBlockEntities(entry.payload, stream.readOffset)
        } else if (typeof col.networkDecodeSubChunkNoCache === 'function') {
          const res = col.networkDecodeSubChunkNoCache(cy, entry.payload)
          if (res && typeof res.catch === 'function') res.catch(() => {})
        }
      } catch (e) {
        lastDecodeError = e && e.message ? e.message : String(e)
      }
    }
    return { retryKeys }
  }

  function onUpdateBlock (packet) {
    if (!packet || !packet.position || disabled) return
    if (packet.layer != null && Number(packet.layer) !== 0) return
    const bx = Math.floor(packet.position.x)
    const by = Math.floor(packet.position.y)
    const bz = Math.floor(packet.position.z)
    const rt = packet.block_runtime_id
    if (rt == null) return

    let info = null
    if (registry) {
      const byRt = registry.blocksByRuntimeId
      const rawRt = byRt && byRt.__raw ? byRt.__raw[rt] : (byRt && byRt[rt])
      if (rawRt && rawRt.name) info = rawRt
      else if (registry.blockStates && registry.blockStates[rt]) info = { stateId: rt, ...registry.blockStates[rt] }
      else if (byRt && byRt[rt]) info = byRt[rt]
    }

    const mapped = (info && info.stateId != null) ? info.stateId : rt
    const sessionName = runtimeNameById.get(Number(rt)) || runtimeNameById.get(Number(mapped)) || null
    const isAir = airStateIds.has(mapped) || airStateIds.has(rt) || (defaultAirStateId != null && mapped === defaultAirStateId) || sessionName === 'air' || sessionName === 'cave_air' || sessionName === 'void_air'
    const rawName = isAir
      ? 'air'
      : (sessionName || (info && info.name ? String(info.name).toLowerCase().replace(/^minecraft:/, '') : ('custom_block_' + mapped)))
    const solid = (rawName === 'air' || rawName === 'cave_air' || rawName === 'void_air') ? false : isBlockNameSolid(rawName)

    overlayBlocks.set(bx + ',' + by + ',' + bz, { stateId: mapped, name: rawName, solid, ts: Date.now() })
    if (!solid && (rawName === 'air' || rawName === 'cave_air' || rawName === 'void_air')) {
      blockEntities.delete(bx + ',' + by + ',' + bz)
    }

    if (!ChunkColumn || !Vec3) return
    const cx = bx >> 4
    const cz = bz >> 4
    const col = columns.get(cx + ',' + cz)
    if (!col || typeof col.setBlockStateId !== 'function') return
    if (registry && registry.blockStates && registry.blockStates[mapped]) {
      try {
        col.setBlockStateId(new Vec3(((bx % 16) + 16) % 16, by, ((bz % 16) + 16) % 16), mapped)
      } catch (e) { /* ignore */ }
    }
  }

  function onUpdateSubchunkBlocks (packet) {
    if (!packet || disabled) return
    if (Array.isArray(packet.blocks)) {
      for (const entry of packet.blocks) {
        if (!entry || !entry.position || entry.runtime_id == null) continue
        onUpdateBlock({ position: entry.position, block_runtime_id: entry.runtime_id, layer: 0 })
      }
    }
  }

  function normalizeBlockEntityId (rawId) {
    if (!rawId) return ''
    const clean = String(rawId).replace(/^minecraft:/i, '').trim()
    const ALIASES = {
      Chest: 'chest',
      TrappedChest: 'trapped_chest',
      Barrel: 'barrel',
      ShulkerBox: 'shulker_box',
      UndyedShulkerBox: 'shulker_box',
      EnderChest: 'ender_chest',
      Hopper: 'hopper',
      Dispenser: 'dispenser',
      Dropper: 'dropper',
      MobSpawner: 'mob_spawner',
      Beacon: 'beacon',
      EnchantTable: 'enchanting_table',
      EnchantingTable: 'enchanting_table',
      BrewingStand: 'brewing_stand',
      BlastFurnace: 'blast_furnace',
      Smoker: 'smoker',
      Bed: 'bed',
      RespawnAnchor: 'respawn_anchor',
      Crafter: 'crafter'
    }
    if (ALIASES[clean]) return ALIASES[clean]
    return clean.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  }

  function unwrapNbtValue (tag) {
    if (!tag) return null
    if (tag.value !== undefined) return tag.value
    return tag
  }

  function recordBlockEntityNbt (nbtObj, posOverride = null) {
    if (!nbtObj || typeof nbtObj !== 'object') return false
    const root = (nbtObj.nbt && nbtObj.nbt.value) || nbtObj.value || nbtObj
    if (!root || typeof root !== 'object') return false
    const rawId = unwrapNbtValue(root.id)
    const bx = posOverride && posOverride.x != null ? Math.floor(posOverride.x) : Math.floor(Number(unwrapNbtValue(root.x)))
    const by = posOverride && posOverride.y != null ? Math.floor(posOverride.y) : Math.floor(Number(unwrapNbtValue(root.y)))
    const bz = posOverride && posOverride.z != null ? Math.floor(posOverride.z) : Math.floor(Number(unwrapNbtValue(root.z)))
    if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) return false
    const normName = normalizeBlockEntityId(rawId)
    const cls = classifyStashBlock(normName)
    if (!cls) return false
    blockEntities.set(bx + ',' + by + ',' + bz, {
      x: bx,
      y: by,
      z: bz,
      name: cls.name,
      category: cls.category,
      weight: cls.weight
    })
    return true
  }

  function parseTrailingBlockEntities (buf, startOffset) {
    if (!prismarineNbt || !prismarineNbt.protos || !prismarineNbt.protos.littleVarint || !Buffer.isBuffer(buf)) return
    let offset = startOffset | 0
    while (offset >= 0 && offset < buf.length && buf[offset] === 0x0A) {
      try {
        const { data, metadata } = prismarineNbt.protos.littleVarint.parsePacketBuffer('nbt', buf, offset)
        if (!metadata || !metadata.size || metadata.size <= 0) break
        offset += metadata.size
        recordBlockEntityNbt(data)
      } catch (e) { break }
    }
  }

  function onBlockEntityData (packet) {
    if (!packet || !packet.position || disabled) return false
    return recordBlockEntityNbt(packet.nbt, packet.position)
  }

  function getStateIdAt (bx, by, bz) {
    if (!ChunkColumn || disabled || !Vec3) return null
    const fx = Math.floor(bx)
    const fy = Math.floor(by)
    const fz = Math.floor(bz)
    if (fy < minY || fy >= minY + worldHeight) return null
    const ov = overlayBlocks.get(fx + ',' + fy + ',' + fz)
    if (ov) return ov.stateId
    const cx = fx >> 4
    const cz = fz >> 4
    const col = columns.get(cx + ',' + cz)
    if (!col) return null
    const sec = col.getSection({ y: fy })
    if (!sec) {
      const cy = fy >> 4
      if (col._fullColumn && col._maxDecodedCy != null && cy > col._maxDecodedCy && cy < (col.maxCY != null ? col.maxCY : 20)) {
        return defaultAirStateId != null ? defaultAirStateId : null
      }
      return null
    }
    const lx = ((fx % 16) + 16) % 16
    const lz = ((fz % 16) + 16) % 16
    try {
      const sid = col.getBlockStateId(new Vec3(lx, fy, lz))
      return sid == null ? null : sid
    } catch (e) {
      return null
    }
  }

  function getBlockAt (bx, by, bz) {
    if (!ChunkColumn || disabled || !Vec3) return null
    const fx = Math.floor(bx)
    const fy = Math.floor(by)
    const fz = Math.floor(bz)
    if (fy < minY || fy >= minY + worldHeight) return null
    const ov = overlayBlocks.get(fx + ',' + fy + ',' + fz)
    if (ov) return { name: ov.name, stateId: ov.stateId }
    const cx = fx >> 4
    const cz = fz >> 4
    const col = columns.get(cx + ',' + cz)
    if (!col) return null
    const sec = col.getSection({ y: fy })
    if (!sec) {
      const cy = fy >> 4
      if (col._fullColumn && col._maxDecodedCy != null && cy > col._maxDecodedCy && cy < (col.maxCY != null ? col.maxCY : 20)) {
        return { name: 'air', stateId: defaultAirStateId != null ? defaultAirStateId : 0 }
      }
      return null
    }
    const lx = ((fx % 16) + 16) % 16
    const lz = ((fz % 16) + 16) % 16
    try {
      return col.getBlock(new Vec3(lx, fy, lz))
    } catch (e) {
      return null
    }
  }

  // Calibra el ID de runtime de "aire" en el servidor actual (incluyendo servidores con custom blocks como LifeBoat)
  // y exige confirmar al menos un bloque distinto (suelo) debajo antes de activar fisica.
  // NUNCA marca un bloque solido conocido (stone, deepslate, dirt, gravel, etc.) como aire aunque el bot aparezca enterrado.
  function verifyAt (feetPos) {
    if (!feetPos || disabled || !ChunkColumn) return false
    if (!hasColumnAt(feetPos.x, feetPos.z)) return false

    const headSid = getStateIdAt(feetPos.x, feetPos.y + 1.2, feetPos.z)
    const feetSid = getStateIdAt(feetPos.x, feetPos.y + 0.15, feetPos.z)
    if (headSid == null || feetSid == null) return false

    const headBlock = getBlockAt(feetPos.x, feetPos.y + 1.2, feetPos.z)
    const feetBlock = getBlockAt(feetPos.x, feetPos.y + 0.15, feetPos.z)
    const isKnownSolidBlock = (b) => {
      if (!b || !b.name) return false
      const n = String(b.name).toLowerCase().replace(/^minecraft:/, '')
      if (!n || n === 'unknown' || n.startsWith('custom_block_')) return false
      return isBlockNameSolid(n)
    }
    const isVanillaAirBlock = (b, sid) => {
      if (defaultAirStateId != null && sid === defaultAirStateId) return true
      if (!b || !b.name) return false
      const n = String(b.name).toLowerCase().replace(/^minecraft:/, '')
      return n === 'air' || n === 'cave_air' || n === 'void_air'
    }

    // Si los bloques donde esta el bot son solidos estandar conocidos (ej. stone, deepslate, sand, gravel),
    // calibrar aire con defaultAirStateId sin contaminar airStateIds con piedra!
    if (isKnownSolidBlock(headBlock) || isKnownSolidBlock(feetBlock)) {
      if (decodedSubchunks > 0 && defaultAirStateId != null) {
        airStateIds.add(defaultAirStateId)
        verified = true
        return true
      }
      if (airStateIds.size > 0 && decodedSubchunks > 0) {
        verified = true
        return true
      }
    }

    if (headSid === feetSid) {
      if (isVanillaAirBlock(headBlock, headSid) && decodedSubchunks > 0) {
        airStateIds.add(headSid)
        verified = true
        return true
      }
      let foundSolidBelow = false
      for (let dy = 0.5; dy <= 16.0; dy += 0.5) {
        const belowSid = getStateIdAt(feetPos.x, feetPos.y - dy, feetPos.z)
        if (belowSid != null && belowSid !== headSid) {
          foundSolidBelow = true
          break
        }
      }
      if (!foundSolidBelow) {
        for (let dy = 17; dy <= 220; dy += 1) {
          const belowSid = getStateIdAt(feetPos.x, feetPos.y - dy, feetPos.z)
          if (belowSid != null && belowSid !== headSid) {
            foundSolidBelow = true
            break
          }
        }
      }
      if (!foundSolidBelow) return false

      if (!airStateIds.has(headSid)) {
        airStateIds.add(headSid)
        customAirDetected = true
      }
      verified = true
      return true
    }

    // Fallback si pies estan dentro de una losa/alfombra y cabeza en aire estandar
    if (headBlock && !isBlockNameSolid(headBlock.name)) {
      let foundSolidBelow = false
      for (let dy = 0.2; dy <= 16.0; dy += 0.5) {
        const belowSid = getStateIdAt(feetPos.x, feetPos.y - dy, feetPos.z)
        if (belowSid != null && belowSid !== headSid) {
          foundSolidBelow = true
          break
        }
      }
      if (foundSolidBelow || decodedSubchunks > 0) {
        airStateIds.add(headSid)
        verified = true
        return true
      }
    }

    return false
  }

  function isSolid (bx, by, bz) {
    const sid = getStateIdAt(bx, by, bz)
    if (sid == null) return null
    if (airStateIds.has(sid)) return false
    const b = getBlockAt(bx, by, bz)
    if (b && b.name && !String(b.name).startsWith('custom_block_')) {
      return isBlockNameSolid(b.name)
    }
    if (!customAirDetected) {
      if (!b) return null
      return isBlockNameSolid(b.name)
    }
    return true
  }

  function isHalfHeightBlockName (name) {
    if (!name) return false
    const n = String(name).toLowerCase().replace(/^minecraft:/, '')
    return (
      n.includes('slab') || n.includes('stair') || n.includes('path') ||
      n.includes('farmland') || n.includes('soul_sand') || n.includes('mud') ||
      n.includes('honey') || n.includes('trapdoor') || n.includes('bed') ||
      n.includes('chest') || n.includes('composter') || n.includes('cauldron') ||
      n.includes('hopper') || n.includes('lectern') || n.includes('enchanting_table') ||
      n.includes('end_portal_frame') || n.includes('daylight_detector') || n.includes('cake')
    )
  }

  function isPassableColumn (x, feetY, z) {
    const r = 0.28
    const pts = [
      [x - r, z - r], [x + r, z - r],
      [x - r, z + r], [x + r, z + r]
    ]
    const fracY = feetY - Math.floor(feetY)
    const footCheckY = fracY >= 0.85 ? (feetY + 0.20) : (feetY + 0.08)
    const yChecks = [footCheckY, feetY + 0.92, feetY + 1.65]
    for (const [px, pz] of pts) {
      for (let yi = 0; yi < yChecks.length; yi++) {
        const py = yChecks[yi]
        if (isSolid(px, py, pz) === true) {
          if (yi === 0 && fracY >= 0.45) {
            const b = getBlockAt(px, py, pz)
            if (b && isHalfHeightBlockName(b.name)) continue
          }
          return false
        }
      }
    }
    return true
  }

  // Retorna true si hay suelo, false si esta cargado y es aire, null si el chunk/subchunk no ha cargado
  function hasFloorBelow (x, feetY, z) {
    const r = 0.28
    const pts = [
      [x - r, z - r], [x + r, z - r],
      [x - r, z + r], [x + r, z + r]
    ]
    let anyNull = false
    for (const [px, pz] of pts) {
      const s1 = isSolid(px, feetY - 0.08, pz)
      if (s1 === true) return true
      if (s1 === null) anyNull = true
    }
    return anyNull ? null : false
  }

  function hasSafeGroundWithin (x, feetY, z, maxDrop = 2.5) {
    const startY = Math.floor(feetY - 0.08)
    const endY = Math.floor(feetY - maxDrop)
    const r = 0.28
    const pts = [
      [x - r, z - r], [x + r, z - r],
      [x - r, z + r], [x + r, z + r]
    ]
    let anyNull = false
    for (let cy = startY; cy >= endY; cy--) {
      for (const [px, pz] of pts) {
        const s = isSolid(px, cy, pz)
        if (s === true) return true
        if (s === null) anyNull = true
      }
    }
    return anyNull ? null : false
  }

  function isHazardAt (x, feetY, z) {
    if (!verified || disabled) return false
    const bx = Math.floor(x)
    const bz = Math.floor(z)
    const checks = [Math.floor(feetY - 0.1), Math.floor(feetY + 0.2), Math.floor(feetY + 1.0)]
    for (const by of checks) {
      const sid = getStateIdAt(bx, by, bz)
      if (sid == null || airStateIds.has(sid)) continue
      const b = getBlockAt(bx, by, bz)
      if (!b || !b.name) continue
      const n = String(b.name).toLowerCase()
      if (n.includes('lava') || n.includes('fire') || n.includes('magma') || n.includes('cactus') || n.includes('wither_rose')) {
        return true
      }
    }
    return false
  }

  function isWaterAt (x, feetY, z) {
    if (!verified || disabled) return false
    const bx = Math.floor(x)
    const bz = Math.floor(z)
    for (const by of [Math.floor(feetY + 0.15), Math.floor(feetY + 0.75)]) {
      const sid = getStateIdAt(bx, by, bz)
      if (sid == null || airStateIds.has(sid)) continue
      const b = getBlockAt(bx, by, bz)
      if (!b || !b.name) continue
      const n = String(b.name).toLowerCase().replace(/^minecraft:/, '')
      if (n === 'water' || n === 'flowing_water') return true
    }
    return false
  }

  function findSafeSurfaceY (x, refY, z) {
    if (!verified || disabled) return null
    const baseY = Math.floor(refY)
    const offsets = [0, 1, -1, 2, -2]
    for (const dy of offsets) {
      const cy = baseY + dy
      if (isPassableColumn(x, cy, z) && hasFloorBelow(x, cy, z) === true && !isHazardAt(x, cy, z)) {
        return cy
      }
    }
    return null
  }

  function findTopSurfaceY (x, refY, z, upRange = 18, downRange = 16) {
    if (!verified || disabled) return null
    const top = Math.min(315, Math.floor(refY + upRange))
    const bot = Math.max(minY + 1, Math.floor(refY - downRange))
    for (let cy = top; cy >= bot; cy--) {
      if (isPassableColumn(x, cy, z) && hasFloorBelow(x, cy, z) === true && !isHazardAt(x, cy, z)) {
        return cy
      }
    }
    return null
  }

  function hasLineOfSight (fromPos, toPos) {
    if (!fromPos || !toPos || !verified || disabled) return false
    const dx = toPos.x - fromPos.x
    const dy = toPos.y - fromPos.y
    const dz = toPos.z - fromPos.z
    const dist = Math.hypot(dx, dy, dz)
    if (dist < 0.25) return true
    const steps = Math.max(2, Math.ceil(dist / 0.45))
    for (let i = 1; i < steps; i++) {
      const t = i / steps
      const px = fromPos.x + dx * t
      const py = fromPos.y + dy * t
      const pz = fromPos.z + dz * t
      if (isSolid(px, py + 0.65, pz) === true || isSolid(px, py + 1.45, pz) === true) {
        return false
      }
    }
    return true
  }

  const ALL_ORE_NAMES = [
    'diamond_ore', 'deepslate_diamond_ore',
    'emerald_ore', 'deepslate_emerald_ore',
    'ancient_debris',
    'gold_ore', 'deepslate_gold_ore', 'nether_gold_ore',
    'iron_ore', 'deepslate_iron_ore',
    'lapis_ore', 'deepslate_lapis_ore',
    'redstone_ore', 'deepslate_redstone_ore', 'lit_redstone_ore', 'lit_deepslate_redstone_ore',
    'copper_ore', 'deepslate_copper_ore',
    'coal_ore', 'deepslate_coal_ore',
    'quartz_ore', 'nether_quartz_ore'
  ]

  const ORE_ALIASES = {
    all: ALL_ORE_NAMES,
    todos: ALL_ORE_NAMES,
    todos_minerales: ALL_ORE_NAMES,
    todos_los_minerales: ALL_ORE_NAMES,
    all_ores: ALL_ORE_NAMES,
    '*': ALL_ORE_NAMES,
    diamond: ['diamond_ore', 'deepslate_diamond_ore'],
    diamante: ['diamond_ore', 'deepslate_diamond_ore'],
    diamantes: ['diamond_ore', 'deepslate_diamond_ore'],
    iron: ['iron_ore', 'deepslate_iron_ore'],
    hierro: ['iron_ore', 'deepslate_iron_ore'],
    gold: ['gold_ore', 'deepslate_gold_ore', 'nether_gold_ore'],
    oro: ['gold_ore', 'deepslate_gold_ore', 'nether_gold_ore'],
    emerald: ['emerald_ore', 'deepslate_emerald_ore'],
    esmeralda: ['emerald_ore', 'deepslate_emerald_ore'],
    coal: ['coal_ore', 'deepslate_coal_ore'],
    carbon: ['coal_ore', 'deepslate_coal_ore'],
    lapis: ['lapis_ore', 'deepslate_lapis_ore'],
    lapislazuli: ['lapis_ore', 'deepslate_lapis_ore'],
    redstone: ['redstone_ore', 'deepslate_redstone_ore', 'lit_redstone_ore', 'lit_deepslate_redstone_ore'],
    copper: ['copper_ore', 'deepslate_copper_ore'],
    cobre: ['copper_ore', 'deepslate_copper_ore'],
    quartz: ['quartz_ore', 'nether_quartz_ore'],
    cuarzo: ['quartz_ore', 'nether_quartz_ore'],
    netherite: ['ancient_debris'],
    ancient_debris: ['ancient_debris'],
    escombros: ['ancient_debris']
  }

  function expandOrePatterns (oreList) {
    const out = new Set()
    const raw = Array.isArray(oreList)
      ? oreList
      : String(oreList || 'all').split(',')
    for (const item of raw) {
      const k = String(item || '').trim().toLowerCase().replace(/^minecraft:/, '')
      if (!k) continue
      if (ORE_ALIASES[k]) {
        for (const a of ORE_ALIASES[k]) out.add(a)
      } else {
        out.add(k)
      }
    }
    if (out.size === 0) {
      for (const a of ALL_ORE_NAMES) out.add(a)
    }
    return out
  }

  function isHazardBlockName (name) {
    if (!name) return false
    const n = String(name).toLowerCase().replace(/^minecraft:/, '')
    return (
      n.includes('lava') ||
      n.includes('fire') ||
      n.includes('magma') ||
      n.includes('cactus') ||
      n.includes('wither_rose') ||
      n.includes('powder_snow')
    )
  }

  function getBlockInfo (bx, by, bz) {
    if (!ChunkColumn || disabled) return null
    const fx = Math.floor(bx)
    const fy = Math.floor(by)
    const fz = Math.floor(bz)
    const ov = overlayBlocks.get(fx + ',' + fy + ',' + fz)
    if (ov) {
      return { x: fx, y: fy, z: fz, stateId: ov.stateId, name: ov.name, solid: ov.solid }
    }
    const sid = getStateIdAt(fx, fy, fz)
    if (sid == null) return null
    if (airStateIds.has(sid)) {
      return { x: fx, y: fy, z: fz, stateId: sid, name: 'air', solid: false }
    }
    const b = getBlockAt(fx, fy, fz)
    const sessionName = runtimeNameById.get(Number(sid))
    let name = b && b.name ? String(b.name).toLowerCase().replace(/^minecraft:/, '') : 'unknown'
    if (sessionName && (name === 'unknown' || name.startsWith('custom_block_'))) name = sessionName
    return {
      x: fx,
      y: fy,
      z: fz,
      stateId: sid,
      name,
      solid: isBlockNameSolid(name)
    }
  }

  function isHazardAround (bx, by, bz) {
    if (!verified || disabled) return false
    const fx = Math.floor(bx)
    const fy = Math.floor(by)
    const fz = Math.floor(bz)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const info = getBlockInfo(fx + dx, fy + dy, fz + dz)
          if (info && isHazardBlockName(info.name)) return true
        }
      }
    }
    return false
  }

  function findSafeStandPosNearBlock (bx, by, bz, fromPos) {
    if (!verified || disabled) return null
    const fx = Math.floor(bx)
    const fy = Math.floor(by)
    const fz = Math.floor(bz)
    const ref = fromPos || { x: fx + 0.5, y: fy, z: fz + 0.5 }
    const candidates = []
    for (let r = 1; r <= 3; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (dx === 0 && dz === 0 && r === 0) continue
          for (const dy of [0, -1, 1, -2, 2]) {
            const tx = fx + dx + 0.5
            const ty = fy + dy
            const tz = fz + dz + 0.5
            const reach = Math.hypot((fx + 0.5) - tx, (fy + 0.5) - (ty + 1.4), (fz + 0.5) - tz)
            if (reach > 4.2) continue
            if (!isPassableColumn(tx, ty, tz)) continue
            if (hasFloorBelow(tx, ty, tz) !== true) continue
            if (isHazardAt(tx, ty, tz) || isHazardAround(fx + dx, ty, fz + dz)) continue
            const dFrom = Math.hypot(tx - ref.x, (ty - ref.y) * 1.4, tz - ref.z)
            candidates.push({ x: tx, y: ty, z: tz, dFrom })
          }
        }
      }
      if (candidates.length > 0) break
    }
    candidates.sort((a, b) => a.dFrom - b.dFrom)
    return candidates[0] || null
  }

  function findNearestOpenPocket (originPos, maxRadius = 4) {
    if (!verified || disabled || !originPos) return null
    const fx = Math.floor(originPos.x)
    const fy = Math.floor(originPos.y)
    const fz = Math.floor(originPos.z)
    const candidates = []
    for (let r = 0; r <= maxRadius; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
          for (const dy of [0, 1, -1, 2, -2, 3]) {
            const tx = fx + dx + 0.5
            const ty = fy + dy
            const tz = fz + dz + 0.5
            if (ty <= minY + 1) continue
            if (!isPassableColumn(tx, ty, tz)) continue
            if (hasSafeGroundWithin(tx, ty, tz, 2.2) !== true) continue
            if (isHazardAt(tx, ty, tz) || isHazardAround(fx + dx, ty, fz + dz)) continue
            const dist = Math.hypot(tx - originPos.x, (ty - originPos.y) * 1.25, tz - originPos.z)
            candidates.push({ x: tx, y: ty, z: tz, dist })
          }
        }
      }
      if (candidates.length > 0 && r >= 2) break
    }
    candidates.sort((a, b) => a.dist - b.dist)
    return candidates[0] || null
  }

  function findNearestOres (originPos, oreList, maxRadius = 48, excludeKeys = null, limit = 12) {
    if (!originPos || !ChunkColumn || disabled) return []
    const patterns = expandOrePatterns(oreList)
    const ox = originPos.x
    const oy = originPos.y
    const oz = originPos.z
    const minCx = Math.floor(ox - maxRadius) >> 4
    const maxCx = Math.floor(ox + maxRadius) >> 4
    const minCz = Math.floor(oz - maxRadius) >> 4
    const maxCz = Math.floor(oz + maxRadius) >> 4

    let scannedCols = 0
    let scannedSections = 0
    const matches = []
    const matchedRuntimeIds = new Set()
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const col = columns.get(cx + ',' + cz)
        if (!col) continue
        scannedCols += 1
        const minCy = col.minCY != null ? col.minCY : -4
        const maxCy = (col.maxCY != null ? col.maxCY : 20) - 1
        const baseWx = cx * 16
        const baseWz = cz * 16

        for (let cy = minCy; cy <= maxCy; cy++) {
          const baseWy = cy * 16
          const sec = col.getSection({ y: baseWy })
          if (!sec || !sec.palette || !Array.isArray(sec.palette[0]) || !sec.blocks || !sec.blocks[0]) continue
          scannedSections += 1

          const pal = sec.palette[0]
          const matchingPalIdx = new Map()
          for (let pi = 0; pi < pal.length; pi++) {
            const entry = pal[pi]
            if (!entry) continue
            let rawName = entry.name
            const runtimeIdValue = entry.runtimeId ?? entry.runtime_id ?? entry.rid
            const runtimeId = runtimeIdValue == null ? null : Number(runtimeIdValue)
            if ((!rawName || String(rawName).startsWith('custom_block_')) && runtimeId != null) {
              const sName = runtimeNameById.get(runtimeId)
              if (sName) rawName = sName
              else {
                const runtimeBlock = registry?.blocksByRuntimeId?.__raw?.[runtimeId] || registry?.blocksByRuntimeId?.[runtimeId]
                if (runtimeBlock?.name && !String(runtimeBlock.name).startsWith('custom_block_')) rawName = runtimeBlock.name
              }
            }
            if (!rawName) continue
            const bn = String(rawName).toLowerCase().replace(/^minecraft:/, '')
            if (patterns.has(bn)) {
              matchingPalIdx.set(pi, { name: bn, stateId: entry.stateId || 0, runtimeId })
              if (runtimeId != null && Number.isFinite(runtimeId)) matchedRuntimeIds.add(runtimeId)
            }
          }
          if (matchingPalIdx.size === 0) continue

          const storage = sec.blocks[0]
          for (let lx = 0; lx < 16; lx++) {
            const wx = baseWx + lx
            const dx = wx + 0.5 - ox
            if (Math.abs(dx) > maxRadius) continue
            for (let lz = 0; lz < 16; lz++) {
              const wz = baseWz + lz
              const dz = wz + 0.5 - oz
              const distXZ = Math.hypot(dx, dz)
              if (distXZ > maxRadius) continue
              for (let ly = 0; ly < 16; ly++) {
                const palIdx = storage.get(lx, ly, lz)
                const matched = matchingPalIdx.get(palIdx)
                if (!matched) continue
                const wy = baseWy + ly
                const dy = wy + 0.5 - oy
                const dist = Math.hypot(dx, dy, dz)
                const key = wx + ',' + wy + ',' + wz
                if (excludeKeys && excludeKeys.has(key)) continue
                matches.push({
                  key,
                  x: wx,
                  y: wy,
                  z: wz,
                  name: matched.name,
                  stateId: matched.stateId,
                  runtimeId: matched.runtimeId,
                  uid: matched.runtimeId,
                  dist,
                  priorityScore: dist
                })
              }
            }
          }
        }
      }
    }

    const getOreTierBonus = (name) => {
      if (name.includes('diamond') || name.includes('ancient_debris')) return -3.0
      if (name.includes('emerald')) return -2.0
      if (name.includes('gold') || name.includes('iron') || name.includes('lapis') || name.includes('redstone')) return -0.8
      return 0
    }

    matches.sort((a, b) => a.dist - b.dist)
    const shortlist = matches.slice(0, Math.max(limit * 12, 96))
    const safeMatches = []
    for (const m of shortlist) {
      if (isHazardAround(m.x, m.y, m.z)) continue
      const exposed = (
        isSolid(m.x + 1, m.y, m.z) === false ||
        isSolid(m.x - 1, m.y, m.z) === false ||
        isSolid(m.x, m.y + 1, m.z) === false ||
        isSolid(m.x, m.y - 1, m.z) === false ||
        isSolid(m.x, m.y, m.z + 1) === false ||
        isSolid(m.x, m.y, m.z - 1) === false
      )
      const standPos = findSafeStandPosNearBlock(m.x, m.y, m.z, originPos)
      m.exposed = exposed
      m.standPos = standPos
      m.priorityScore = m.dist + getOreTierBonus(m.name) + (standPos ? 0 : 12) + (exposed ? 0 : 6)
      safeMatches.push(m)
    }

    lastScanStats = { columns: scannedCols, sections: scannedSections, matches: safeMatches.length, runtimeIds: matchedRuntimeIds.size }
    safeMatches.sort((a, b) => a.priorityScore - b.priorityScore)
    return safeMatches.slice(0, limit)
  }

  function isHazardInPath (start, end) {
    if (!verified || disabled || !start || !end) return false
    const dx = end.x - start.x
    const dy = end.y - start.y
    const dz = end.z - start.z
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))) * 2
    for (let i = 0; i <= steps; i++) {
      const r = steps === 0 ? 0 : i / steps
      const px = Math.floor(start.x + dx * r)
      const py = Math.floor(start.y + dy * r)
      const pz = Math.floor(start.z + dz * r)
      for (let xOff = -1; xOff <= 1; xOff++) {
        for (let yOff = -1; yOff <= 1; yOff++) {
          for (let zOff = -1; zOff <= 1; zOff++) {
            const info = getBlockInfo(px + xOff, py + yOff, pz + zOff)
            if (info && isHazardBlockName(info.name)) return true
          }
        }
      }
    }
    return false
  }

  // 3D connected vein clustering (largest safe vein, tie-broken by nearest)
  function findBestVein (originPos, oreList, maxRadius = 48, excludeKeys = null, minVeinSize = 1) {
    if (!originPos || !ChunkColumn || disabled) return null
    const candidates = findNearestOres(originPos, oreList, maxRadius, excludeKeys, 120)
    if (!candidates.length) return null

    const byKey = new Map()
    for (const c of candidates) byKey.set(c.key, c)
    const patterns = expandOrePatterns(oreList)
    const visited = new Set()
    const veins = []
    const MAX_VEIN_SCANS = 100

    for (const seed of candidates) {
      if (veins.length >= MAX_VEIN_SCANS) break
      if (seed.y <= -62) continue
      if (visited.has(seed.key)) continue

      const vein = []
      const queue = [seed]
      visited.add(seed.key)

      while (queue.length && vein.length < 32) {
        const cur = queue.shift()
        vein.push(cur)
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              if (dx === 0 && dy === 0 && dz === 0) continue
              const nx = cur.x + dx
              const ny = cur.y + dy
              const nz = cur.z + dz
              const nKey = nx + ',' + ny + ',' + nz
              if (visited.has(nKey)) continue
              if (excludeKeys && excludeKeys.has(nKey)) continue
              let neighbor = byKey.get(nKey)
              if (!neighbor) {
                const info = getBlockInfo(nx, ny, nz)
                if (!info || !info.solid || !patterns.has(info.name)) continue
                neighbor = {
                  key: nKey,
                  x: nx,
                  y: ny,
                  z: nz,
                  name: info.name,
                  stateId: info.stateId || 0,
                  dist: Math.hypot((nx + 0.5) - originPos.x, (ny + 0.5) - originPos.y, (nz + 0.5) - originPos.z),
                  standPos: findSafeStandPosNearBlock(nx, ny, nz, originPos)
                }
              }
              visited.add(nKey)
              queue.push(neighbor)
            }
          }
        }
      }
      veins.push(vein)
    }

    let bestVein = null
    let bestOre = null
    let bestSize = -1
    let bestDist = Infinity

    for (const vein of veins) {
      if (vein.length < Math.max(1, minVeinSize)) continue
      let closestSafe = null
      let closestSafeDist = Infinity
      let veinClosestDist = Infinity

      for (const ore of vein) {
        if (isHazardAround(ore.x, ore.y, ore.z)) continue
        const stand = ore.standPos || { x: ore.x + 0.5, y: ore.y + 1, z: ore.z + 0.5 }
        if (isHazardAt(stand.x, stand.y, stand.z) || isHazardAt(stand.x, stand.y + 1, stand.z)) continue
        if (isHazardInPath(originPos, stand)) continue
        const d = ore.dist != null ? ore.dist : Math.hypot((ore.x + 0.5) - originPos.x, (ore.y + 0.5) - originPos.y, (ore.z + 0.5) - originPos.z)
        if (d < veinClosestDist) veinClosestDist = d
        if (d < closestSafeDist) {
          closestSafeDist = d
          closestSafe = ore
        }
      }

      if (!closestSafe) continue
      const isRare = closestSafe.name.includes('diamond') || closestSafe.name.includes('ancient_debris') || closestSafe.name.includes('emerald')
      const effectiveSize = vein.length + (isRare ? 2 : 0)
      if (effectiveSize > bestSize || (effectiveSize === bestSize && veinClosestDist < bestDist)) {
        bestSize = effectiveSize
        bestDist = veinClosestDist
        bestOre = closestSafe
        bestVein = vein
      }
    }

    if (!bestVein || !bestOre) return null
    const ordered = bestVein.filter(b => b.key !== bestOre.key)
    ordered.sort((a, b) => (a.dist || 0) - (b.dist || 0))
    ordered.unshift(bestOre)
    return { vein: ordered, firstOre: bestOre, veinSize: bestVein.length }
  }

  const STASH_STORAGE_BLOCKS = new Set([
    'chest', 'trapped_chest', 'barrel', 'ender_chest', 'shulker_box', 'undyed_shulker_box',
    'hopper', 'dispenser', 'dropper'
  ])
  const STASH_BASE_BLOCKS = new Set([
    'enchanting_table', 'beacon', 'anvil', 'chipped_anvil', 'damaged_anvil',
    'brewing_stand', 'blast_furnace', 'lit_blast_furnace', 'smoker', 'lit_smoker', 'respawn_anchor', 'end_portal_frame', 'bed'
  ])
  const STASH_VALUABLE_BLOCKS = new Set([
    'diamond_block', 'emerald_block', 'netherite_block', 'gold_block', 'ancient_debris'
  ])

  function classifyStashBlock (rawName) {
    const bn = String(rawName || '').toLowerCase().replace(/^minecraft:/, '')
    if (!bn || bn === 'air' || bn === 'cave_air' || bn === 'void_air') return null
    if (bn === 'mob_spawner' || bn.includes('spawner')) return { name: bn, category: 'spawner', weight: 40 }
    if (STASH_STORAGE_BLOCKS.has(bn) || bn.endsWith('_shulker_box') || bn.endsWith('_chest')) {
      const w = bn.includes('shulker') ? 32 : (bn === 'ender_chest' ? 20 : 12)
      return { name: bn, category: 'stash', weight: w }
    }
    if (STASH_VALUABLE_BLOCKS.has(bn)) {
      const w = (bn === 'netherite_block' || bn === 'ancient_debris') ? 35 : 22
      return { name: bn, category: 'valuable', weight: w }
    }
    if (STASH_BASE_BLOCKS.has(bn) || bn.endsWith('_bed')) {
      const w = bn === 'beacon' ? 45 : (bn === 'enchanting_table' || bn.includes('anvil') ? 16 : 8)
      return { name: bn, category: 'base', weight: w }
    }
    return null
  }

  function findStashesInLoadedChunks (originPos, maxRadius = 220, limit = 80) {
    if (disabled) return []
    const ox = originPos ? originPos.x : 0
    const oy = originPos ? originPos.y : 64
    const oz = originPos ? originPos.z : 0
    const hitsByCoord = new Map()

    if (ChunkColumn) {
      for (const [k, col] of columns) {
        const [cxStr, czStr] = k.split(',')
        const cx = Number(cxStr)
        const cz = Number(czStr)
        const chunkCenterX = cx * 16 + 8
        const chunkCenterZ = cz * 16 + 8
        if (originPos && maxRadius > 0 && Math.hypot(chunkCenterX - ox, chunkCenterZ - oz) > maxRadius + 16) continue

        const minCy = col.minCY != null ? col.minCY : -4
        const maxCy = (col.maxCY != null ? col.maxCY : 20) - 1
        const baseWx = cx * 16
        const baseWz = cz * 16

        for (let cy = minCy; cy <= maxCy; cy++) {
          const baseWy = cy * 16
          const sec = col.getSection({ y: baseWy })
          if (!sec || !sec.palette || !Array.isArray(sec.palette[0]) || !sec.blocks || !sec.blocks[0]) continue

          const pal = sec.palette[0]
          const palMatches = new Map()
          for (let pi = 0; pi < pal.length; pi++) {
            const entry = pal[pi]
            if (!entry) continue
            let rawName = entry.name
            if ((!rawName || String(rawName).startsWith('custom_block_')) && entry.stateId != null && registry && registry.blockStates && registry.blockStates[entry.stateId]) {
              rawName = registry.blockStates[entry.stateId].name
            }
            const cls = classifyStashBlock(rawName)
            if (cls) palMatches.set(pi, cls)
          }
          if (palMatches.size === 0) continue

          const storage = sec.blocks[0]
          for (let lx = 0; lx < 16; lx++) {
            const wx = baseWx + lx
            for (let lz = 0; lz < 16; lz++) {
              const wz = baseWz + lz
              if (originPos && maxRadius > 0 && Math.hypot(wx + 0.5 - ox, wz + 0.5 - oz) > maxRadius) continue
              for (let ly = 0; ly < 16; ly++) {
                const palIdx = storage.get(lx, ly, lz)
                const cls = palMatches.get(palIdx)
                if (!cls) continue
                const wy = baseWy + ly
                hitsByCoord.set(wx + ',' + wy + ',' + wz, {
                  x: wx,
                  y: wy,
                  z: wz,
                  name: cls.name,
                  category: cls.category,
                  weight: cls.weight
                })
              }
            }
          }
        }
      }
    }

    // Combinar actualizaciones dinamicas (update_block / update_subchunk_blocks)
    for (const [coordKey, ov] of overlayBlocks) {
      if (!ov) continue
      const [wx, wy, wz] = coordKey.split(',').map(Number)
      if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) continue
      if (originPos && maxRadius > 0 && Math.hypot(wx + 0.5 - ox, wz + 0.5 - oz) > maxRadius) continue
      const cls = ov.solid === false ? null : classifyStashBlock(ov.name)
      if (!cls) {
        hitsByCoord.delete(coordKey)
      } else {
        hitsByCoord.set(coordKey, {
          x: wx,
          y: wy,
          z: wz,
          name: cls.name,
          category: cls.category,
          weight: cls.weight
        })
      }
    }

    // Combinar entidades de bloque (block_entity_data / NBT en chunks, util si el server hashea IDs)
    for (const [coordKey, be] of blockEntities) {
      if (!be) continue
      if (originPos && maxRadius > 0 && Math.hypot(be.x + 0.5 - ox, be.z + 0.5 - oz) > maxRadius) continue
      const ov = overlayBlocks.get(coordKey)
      if (ov && !ov.solid && (ov.name === 'air' || ov.name === 'cave_air' || ov.name === 'void_air')) continue
      if (!hitsByCoord.has(coordKey)) {
        hitsByCoord.set(coordKey, {
          x: be.x,
          y: be.y,
          z: be.z,
          name: be.name,
          category: be.category,
          weight: be.weight
        })
      }
    }

    const rawHits = Array.from(hitsByCoord.values())
    if (rawHits.length === 0) return []

    // Agrupar bloques cercanos (<= 14b horizontal, <= 16b vertical) en clusters de stash/base
    const visited = new Uint8Array(rawHits.length)
    const clusters = []
    for (let i = 0; i < rawHits.length; i++) {
      if (visited[i]) continue
      visited[i] = 1
      const group = [rawHits[i]]
      let qi = 0
      while (qi < group.length) {
        const cur = group[qi++]
        for (let j = 0; j < rawHits.length; j++) {
          if (visited[j]) continue
          const nxt = rawHits[j]
          if (
            Math.abs(nxt.x - cur.x) <= 12 &&
            Math.abs(nxt.z - cur.z) <= 12 &&
            Math.abs(nxt.y - cur.y) <= 16
          ) {
            visited[j] = 1
            group.push(nxt)
            if (group.length >= 256) break
          }
        }
        if (group.length >= 256) break
      }

      const counts = {}
      let sumX = 0
      let sumY = 0
      let sumZ = 0
      let score = 0
      let hasSpawner = false
      let hasStorage = false
      let hasValuable = false
      let storageCount = 0

      for (const h of group) {
        sumX += h.x
        sumY += h.y
        sumZ += h.z
        counts[h.name] = (counts[h.name] || 0) + 1
        score += h.weight
        if (h.category === 'spawner') hasSpawner = true
        if (h.category === 'stash') { hasStorage = true; storageCount += 1 }
        if (h.category === 'valuable') hasValuable = true
      }

      // Evitar ruido de 1 sola mesa/cama suelta si no tiene cofre, spawner, bloque valioso o multiples utilidades
      if (!hasSpawner && !hasStorage && !hasValuable && group.length < 2) continue

      const cx = Math.round(sumX / group.length)
      const cy = Math.round(sumY / group.length)
      const cz = Math.round(sumZ / group.length)
      const category = hasSpawner
        ? 'spawner'
        : (hasStorage ? 'stash' : (hasValuable ? 'valuable' : 'base'))
      const cellKey = `${Math.floor(cx / 16)},${Math.floor(cy / 24)},${Math.floor(cz / 16)}:${category}`
      const dist = originPos ? Math.hypot(cx - ox, cy - oy, cz - oz) : 0

      clusters.push({
        id: cellKey,
        category,
        x: cx,
        y: cy,
        z: cz,
        totalBlocks: group.length,
        storageCount,
        counts,
        score,
        dist
      })
    }

    clusters.sort((a, b) => (b.score - a.score) || (a.dist - b.dist))
    return clusters.slice(0, limit)
  }

  function getPaletteSummary (originPos, maxRadius = 48) {
    const counts = new Map()
    let colsScanned = 0
    let sectionsScanned = 0
    let customCount = 0
    let minSecY = 99
    let maxSecY = -99
    const ox = originPos ? originPos.x : 0
    const oz = originPos ? originPos.z : 0
    for (const [k, col] of columns) {
      const [cxStr, czStr] = k.split(',')
      const cx = Number(cxStr)
      const cz = Number(czStr)
      if (originPos && Math.hypot(cx * 16 + 8 - ox, cz * 16 + 8 - oz) > maxRadius + 16) continue
      colsScanned += 1
      const minCy = col.minCY != null ? col.minCY : -4
      const maxCy = (col.maxCY != null ? col.maxCY : 20) - 1
      for (let cy = minCy; cy <= maxCy; cy++) {
        const sec = col.getSection({ y: cy * 16 })
        if (!sec || !sec.palette || !Array.isArray(sec.palette[0])) continue
        sectionsScanned += 1
        if (cy < minSecY) minSecY = cy
        if (cy > maxSecY) maxSecY = cy
        for (const entry of sec.palette[0]) {
          if (!entry) continue
          const n = String(entry.name || 'unknown')
          if (n.startsWith('custom_block_')) customCount += 1
          counts.set(n, (counts.get(n) || 0) + 1)
        }
      }
    }
    const top = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([name, secRefs]) => ({ name, secRefs }))
    return {
      hashedBlockIds,
      colsScanned,
      sectionsScanned,
      minSecY,
      maxSecY,
      customCount,
      uniqueNames: counts.size,
      top
    }
  }

  function getVoxelSnapshot (centerPos, rx = 11, ryDown = 4, ryUp = 7) {
    if (!centerPos || !ChunkColumn || disabled) return null
    const cx0 = Math.floor(centerPos.x)
    const cy0 = Math.floor(centerPos.y)
    const cz0 = Math.floor(centerPos.z)
    const palette = []
    const palIndex = new Map()
    const blocks = []

    const getPal = (name) => {
      const clean = String(name || 'stone').toLowerCase().replace(/^minecraft:/, '')
      let idx = palIndex.get(clean)
      if (idx == null) {
        idx = palette.length
        palette.push(clean)
        palIndex.set(clean, idx)
      }
      return idx
    }

    const isTransparent = (bx, by, bz) => {
      const sid = getStateIdAt(bx, by, bz)
      if (sid == null) return true
      if (airStateIds.has(sid)) return true
      const b = getBlockAt(bx, by, bz)
      const bn = b && b.name ? String(b.name).toLowerCase().replace(/^minecraft:/, '') : ''
      if (!bn || bn === 'air' || bn === 'cave_air' || bn === 'void_air') return true
      return bn.includes('water') || bn.includes('glass') || bn.includes('leaves') || !isBlockNameSolid(bn)
    }

    for (let dy = -ryDown; dy <= ryUp; dy++) {
      const wy = cy0 + dy
      if (wy < minY || wy >= minY + worldHeight) continue
      for (let dx = -rx; dx <= rx; dx++) {
        const wx = cx0 + dx
        for (let dz = -rx; dz <= rx; dz++) {
          const wz = cz0 + dz
          const sid = getStateIdAt(wx, wy, wz)
          if (sid == null || airStateIds.has(sid)) continue
          const b = getBlockAt(wx, wy, wz)
          const bn = b && b.name ? String(b.name).toLowerCase().replace(/^minecraft:/, '') : (customAirDetected ? 'stone' : '')
          if (!bn || bn === 'air' || bn === 'cave_air' || bn === 'void_air') continue

          const exposed = (
            isTransparent(wx, wy + 1, wz) ||
            isTransparent(wx, wy - 1, wz) ||
            isTransparent(wx + 1, wy, wz) ||
            isTransparent(wx - 1, wy, wz) ||
            isTransparent(wx, wy, wz + 1) ||
            isTransparent(wx, wy, wz - 1)
          )
          if (!exposed) continue
          blocks.push(dx, dy, dz, getPal(bn))
          if (blocks.length >= 2600 * 4) {
            return { cx: cx0, cy: cy0, cz: cz0, palette, blocks }
          }
        }
      }
    }
    return { cx: cx0, cy: cy0, cz: cz0, palette, blocks }
  }

  return {
    get isReady () { return verified && !disabled },
    get chunkCount () { return columns.size },
    get subchunkCount () { return decodedSubchunks },
    get blockEntityCount () { return blockEntities.size },
    get lastScanStats () { return lastScanStats },
    get lastDecodeError () { return lastDecodeError },
    onStartGame,
    onItemRegistry,
    onCreativeContent,
    setDimension,
    resetVerification,
    clear,
    hasColumnAt,
    hasColumnCoords,
    hasSectionAt,
    hasDeepSectionsAt,
    onLevelChunk,
    onSubChunk,
    onUpdateBlock,
    onUpdateSubchunkBlocks,
    onBlockEntityData,
    verifyAt,
    getBlockInfo,
    isSolid,
    isPassableColumn,
    hasFloorBelow,
    hasSafeGroundWithin,
    isHazardAt,
    isHazardAround,
    isWaterAt,
    findSafeSurfaceY,
    findTopSurfaceY,
    findSafeStandPosNearBlock,
    findNearestOpenPocket,
    findNearestOres,
    findBestVein,
    isHazardInPath,
    findStashesInLoadedChunks,
    getPaletteSummary,
    getVoxelSnapshot,
    expandOrePatterns,
    hasLineOfSight
  }
}

module.exports = { createWorld }
