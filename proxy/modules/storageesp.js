'use strict'

/**
 * StorageESP — nametag markers on storage / utility blocks.
 *
 * Two detection paths:
 *   • Tile-entity NBT string scan (chests, barrels, shulkers, brewing, beacons,
 *     enchanting tables, etc.)
 *   • Chunk palette scan (bookshelves — they're regular blocks, no NBT)
 *
 * Each block gets one pre-colored glyph square (from glyph_F8.png) as its
 * marker. Per-type colors live in STORAGE_TYPES.
 *
 * .storageesp on / off / <type> [on|off] / range / list / status / clear
 */

const path = require('path')
const fs = require('fs')
const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageStorageEsp } = require('../core/command-enums')
const {
  enrichChunkParams,
  applyStartGamePalette,
  ensurePaletteMap,
  getAirRuntimeId,
  getPalette,
  ingestBlobCache,
  nameFromRid,
  setPaletteEntry
} = require('../core/chunk-scan')
const { ingestUpdateBlockProperties } = require('../core/palette-chunk-scan')

const AIR_BLOCK_NAMES = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:nether_air'
])

function coerceRid (rid) {
  if (typeof rid === 'number') return rid
  if (typeof rid === 'bigint') return Number(rid)
  if (typeof rid === 'string' && rid !== '') {
    const p = parseInt(rid, 10)
    if (!isNaN(p)) return p
  }
  return null
}

function isAirAt (player, rid, blockName) {
  if (blockName) return AIR_BLOCK_NAMES.has(blockName)
  if (rid === getAirRuntimeId(player)) return true
  const mapped = ensurePaletteMap(player).get(rid)
  return mapped ? AIR_BLOCK_NAMES.has(mapped) : false
}

function resolveBlockName (player, rid) {
  const palette = getPalette(player)
  const paletteMap = ensurePaletteMap(player)
  let name = nameFromRid(rid, palette, paletteMap, player)
  if (!name && palette && rid >= 0 && rid < palette.length && palette[rid]) {
    name = palette[rid]
  }
  if (!name && RUNTIME_ID_TO_NAME && rid >= 0 && rid < RUNTIME_ID_TO_NAME.length) {
    const entry = RUNTIME_ID_TO_NAME[rid]
    name = typeof entry === 'string' ? entry : entry?.name || null
  }
  return name || null
}

const BREAK_ACTIONS = new Set(['stop_break', 'predict_destroy', 'abort_break'])
const BREAK_ACTION_IDS = new Set([2, 5, 6])

function posKey (pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`
}

function handlePlayerBreakAt (player, pos) {
  if (!pos) return
  const key = posKey(pos)
  if (!player._seFound.has(key) && !player._seMarkers.has(key)) return
  removeEntry(player, key)
  if (player._seBlockRid) player._seBlockRid.delete(key)
}

function handleServerboundBlockActions (player, actions) {
  if (!Array.isArray(actions)) return
  for (const act of actions) {
    if (!act?.position || !BREAK_ACTIONS.has(act.action)) continue
    handlePlayerBreakAt(player, act.position)
  }
}

function syncLivePalette (player, params) {
  if (!ingestUpdateBlockProperties(player, params)) return
  const pal = player._livePalette
  if (!Array.isArray(pal) || !pal.some(Boolean)) return
  applyStartGamePalette(player, {
    block_properties: pal.map((name) => (name ? { name } : {}))
  })
}

const BASE_FAKE_RID = 900000

// Block-palette for bookshelf detection (palette path, not tile-entity).
let RUNTIME_ID_TO_NAME = null
try {
  RUNTIME_ID_TO_NAME = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'block-palette.json'), 'utf8'))
  if (!Array.isArray(RUNTIME_ID_TO_NAME)) RUNTIME_ID_TO_NAME = null
} catch (e) { console.error('[StorageESP] block-palette.json missing:', e.message) }

// Each storage type. `paletteOnly: true` means it's a regular block, not a
// tile entity, so we detect it via the chunk-palette scanner instead of the
// tile-entity NBT scanner. `glyph` is the pre-colored unicode codepoint
// from the resource pack's font/glyph_F8.png — color is baked in for the
// in-world nametag. `color` is the §-code used in chat list/status output.
const STORAGE_TYPES = [
  { id: 'chest',     tile: 'Chest',       label: 'Chest',           glyph: '\uF800', color: '§6',
    blockNames: ['minecraft:chest', 'minecraft:trapped_chest'] },
  { id: 'barrel',    tile: 'Barrel',      label: 'Barrel',          glyph: '\uF801', color: '§8',
    blockNames: ['minecraft:barrel'] },
  { id: 'shulker',   tile: 'ShulkerBox',  label: 'Shulker Box',     glyph: '\uF802', color: '§d',
    shulker: true },
  { id: 'hopper',    tile: 'Hopper',      label: 'Hopper',          glyph: '\uF803', color: '§8',
    blockNames: ['minecraft:hopper'] },
  { id: 'dropper',   tile: 'Dropper',     label: 'Dropper',         glyph: '\uF804', color: '§7',
    blockNames: ['minecraft:dropper'] },
  { id: 'dispenser', tile: 'Dispenser',   label: 'Dispenser',       glyph: '\uF805', color: '§7',
    blockNames: ['minecraft:dispenser'] },
  { id: 'furnace',   tile: 'Furnace',     label: 'Furnace',         glyph: '\uF806', color: '§7',
    blockNames: ['minecraft:furnace', 'minecraft:lit_furnace', 'minecraft:blast_furnace', 'minecraft:lit_blast_furnace', 'minecraft:smoker', 'minecraft:lit_smoker'] },
  { id: 'brewing',   tile: 'BrewingStand',label: 'Brewing Stand',   glyph: '\uF807', color: '§e',
    blockNames: ['minecraft:brewing_stand'] },
  { id: 'beacon',    tile: 'Beacon',      label: 'Beacon',          glyph: '\uF808', color: '§b',
    blockNames: ['minecraft:beacon'] },
  { id: 'etable',    tile: 'EnchantTable',label: 'Enchanting Table', glyph: '\uF809', color: '§5',
    blockNames: ['minecraft:enchanting_table'] },
  { id: 'bookshelf', tile: null,          label: 'Bookshelf',        glyph: '\uF80A', color: '§c',
    blockNames: ['minecraft:bookshelf', 'minecraft:chiseled_bookshelf'] },
  { id: 'netherwart', tile: null,         label: 'Nether Wart',      glyph: '\uF81A', color: '§4',
    blockNames: ['minecraft:nether_wart'] },
  { id: 'echest',    tile: 'EnderChest',  label: 'Ender Chest',     glyph: '\uF800', color: '§5',
    blockNames: ['minecraft:ender_chest'] }
]
const TILE_TYPES = STORAGE_TYPES.filter(t => t.tile)
const SHULKER_TYPE = STORAGE_TYPES.find(t => t.id === 'shulker')
const STORAGE_BUFFERS = TILE_TYPES.map(t => ({ ...t, buf: Buffer.from(t.tile, 'utf8') }))

const PALETTE_LOOKUP = new Map()
for (const t of STORAGE_TYPES) {
  for (const n of t.blockNames || []) PALETTE_LOOKUP.set(n, t)
}

function normalizeBlockName (name) {
  if (!name || typeof name !== 'string') return null
  if (name.startsWith('minecraft:')) return name
  if (name.includes(':')) return name
  return `minecraft:${name}`
}

function storageTypeFromBlockName (name) {
  const n = normalizeBlockName(name)
  if (!n) return null
  const direct = PALETTE_LOOKUP.get(n)
  if (direct) return direct
  if (n.startsWith('minecraft:lit_')) {
    const unlit = PALETTE_LOOKUP.get(n.replace('minecraft:lit_', 'minecraft:'))
    if (unlit) return unlit
  }
  if (n.endsWith('_shulker_box')) return SHULKER_TYPE
  return null
}

function isSameStorageType (prevEntry, blockName) {
  if (!prevEntry || !blockName) return false
  const t = storageTypeFromBlockName(blockName)
  return !!(t && t.id === prevEntry.typeId)
}

const MAX_RANGE = 256
const DEFAULT_RANGE = MAX_RANGE

const TRACER_BEADS         = 10
const TRACER_UPDATE_TICKS  = 4
const TRACER_MAX_TARGETS   = 10
const TRACER_GLYPH         = '▪'
const TRACER_BASE_RID      = 1500000    // separate space from wireframe markers

module.exports = {
  name: 'StorageESP',
  description: 'Wireframe ESP + tracers on storage blocks (.storageesp)',

  onPlayer (player, relay) {
    if (player._seEnabled === undefined) player._seEnabled = false
    if (player._seTracersEnabled === undefined) player._seTracersEnabled = false
    if (!player._seTypes) player._seTypes = {}
    // Fill in any missing types as ON. This way new types added later
    // (bookshelf, etc.) default to enabled even for players whose persisted
    // config was saved before the type existed.
    for (const t of STORAGE_TYPES) {
      if (player._seTypes[t.id] === undefined) player._seTypes[t.id] = true
    }
    player._seFound = new Map()         // "x,y,z" -> { x, y, z, typeId, label, color }
    player._seMarkers = new Map()       // "x,y,z" -> [beadRids] (wireframe)
    player._seTracerLines = new Map()   // "x,y,z" -> [beadRids] (tracer line)
    player._seNextRid = BASE_FAKE_RID
    player._seTracerNextRid = TRACER_BASE_RID
    player._sePos = null
    if (player._seRange === undefined) player._seRange = DEFAULT_RANGE
    player._seBlockRid = new Map()

    player.on('clientbound', (data, des) => {
      if (data.name === 'start_game') {
        applyStartGamePalette(player, data.params)
        player._seFound.clear(); player._seMarkers.clear(); player._seNextRid = BASE_FAKE_RID
        player._seBlockRid.clear()
        clearAllTracers(player); player._seTracerNextRid = TRACER_BASE_RID
        return
      }
      if (data.name === 'change_dimension' || data.name === 'transfer') {
        player._seFound.clear(); player._seMarkers.clear(); player._seNextRid = BASE_FAKE_RID
        player._seBlockRid.clear()
        clearAllTracers(player); player._seTracerNextRid = TRACER_BASE_RID
        return
      }
      if (data.name === 'update_block_properties' && data.params) {
        syncLivePalette(player, data.params)
        return
      }
      if (data.name === 'client_cache_miss_response' && data.params) {
        ingestBlobCache(player, data.params)
        return
      }
      if (data.name === 'container_open' && data.params?.coordinates) {
        touchStorageAt(player, data.params.coordinates)
        return
      }
      if (data.name === 'update_block' && data.params?.position) {
        applyStorageBlockUpdate(player, data.params)
        return
      }
      if (data.name === 'update_sub_chunk_blocks' && data.params) {
        applyStorageSubChunkBlocks(player, data.params)
        return
      }
      if (data.name === 'subchunk' && data.params && player._seEnabled) {
        try { ingestSubchunkStorage(player, data.params, des) } catch (e) {}
        return
      }

      if (!player._seEnabled) return
      if (data.name === 'level_chunk' && data.params && data.params.sub_chunk_count > 0) {
        try {
          const params = enrichChunkParams(data.params, des, 'level_chunk')
          const chunkX = params.x
          const chunkZ = params.z
          const freshKeys = new Set()

          if (RUNTIME_ID_TO_NAME) {
            for (const b of scanChunkForPaletteBlocks(params, player)) {
              if (!player._seTypes[b.typeId]) continue
              const key = `${b.x},${b.y},${b.z}`
              freshKeys.add(key)
              ingestFound(player, key, b)
            }
          }

          if (params.payload && params.payload.length > 10) {
            for (const f of scanChunk(params.payload)) {
              if (!player._seTypes[f.typeId]) continue
              const key = `${f.x},${f.y},${f.z}`
              freshKeys.add(key)
              ingestFound(player, key, f)
            }
          }

          pruneChunkColumn(player, chunkX, chunkZ, freshKeys)
        } catch (e) {}
      }
    })

    player.on('serverbound', (data) => {
      if (data.name === 'player_action' && data.params?.position) {
        const action = data.params.action
        if (BREAK_ACTION_IDS.has(action) || BREAK_ACTIONS.has(action)) {
          handlePlayerBreakAt(player, data.params.position)
        }
        return
      }
      if (data.name !== 'player_auth_input' || !data.params || !data.params.position) return
      handleServerboundBlockActions(player, data.params.block_action)
      player._sePos = data.params.position
      if (!player._seEnabled) return
      player._seTick = (player._seTick || 0) + 1
      if (player._seTick % 10 === 0) updateMarkers(player)              // range/type prune ~2x/sec
      if (player._seTracersEnabled && player._seTick % TRACER_UPDATE_TICKS === 0) updateTracers(player)
    })
  },

  onEnable (relay) {
    registerCommand('storageesp', 'Nametag ESP on storage (.storageesp on/off/<type>/range/list/status/clear)', (player, args) => {
      const a = (args[0] || '').toLowerCase()
      if (a === 'on') {
        player._seEnabled = true
        sendMessage(player, theme.toggle('StorageESP', true))
      } else if (a === 'off') {
        player._seEnabled = false
        despawnAll(player); clearAllTracers(player); player._seFound.clear()
        sendMessage(player, theme.toggle('StorageESP', false))
      } else if (a === 'tracers') {
        const sub = (args[1] || '').toLowerCase()
        player._seTracersEnabled = sub === 'on' ? true : sub === 'off' ? false : !player._seTracersEnabled
        if (!player._seTracersEnabled) clearAllTracers(player)
        sendMessage(player, theme.line('StorageESP', `§7tracers ${player._seTracersEnabled ? '§aON' : '§cOFF'}`))
      } else if (a === 'range') {
        const n = parseInt(args[1])
        if (n >= 10 && n <= MAX_RANGE) { player._seRange = n; sendMessage(player, theme.line('StorageESP', `range ${n}m`)) }
        else sendMessage(player, theme.error(`range 10-${MAX_RANGE}`))
      } else if (a === 'list') {
        const lines = [theme.heading('StorageESP Types')]
        for (const t of STORAGE_TYPES) lines.push(`  ${t.color}${t.label}: ${player._seTypes[t.id] ? '§aON' : '§cOFF'}`)
        sendMessage(player, lines.join('\n'))
      } else if (a === 'status') {
        sendMessage(player, theme.line('StorageESP', `${player._seEnabled ? '§aON' : '§cOFF'} §7· tracers ${player._seTracersEnabled ? '§aON' : '§cOFF'} §7· found §f${player._seFound.size} §7· shown §f${player._seMarkers.size} §7· range §f${player._seRange}m`))
      } else if (a === 'clear') {
        despawnAll(player); clearAllTracers(player); player._seFound.clear()
        sendMessage(player, theme.line('StorageESP', '§7cleared'))
      } else if (a) {
        const t = STORAGE_TYPES.find(x => x.id === a)
        if (!t) { sendMessage(player, theme.error(`types: ${STORAGE_TYPES.map(x => x.id).join(', ')}`)); return }
        const sub = (args[1] || '').toLowerCase()
        player._seTypes[t.id] = sub === 'on' ? true : sub === 'off' ? false : !player._seTypes[t.id]
        sendMessage(player, theme.line('StorageESP', `${t.color}${t.label} §7→ ${player._seTypes[t.id] ? '§aON' : '§cOFF'}`))
      } else {
        sendMessage(player, theme.line('StorageESP', '.storageesp on/off/tracers/<type>/range/list/status/clear'))
      }
    }, usageStorageEsp())
  }
}

// ─── Marker spawn/despawn — single pre-colored glyph per block ───────────
// One armor stand per block, nametag = the type's pre-colored unicode
// codepoint from font/glyph_F8.png. Color is baked into the glyph texture
// so no §-color codes are used.

const NAMETAG_OFFSET_Y = 0.5

function spawnMarker (player, key, f) {
  if (player._seMarkers.has(key)) return
  if (!player._sePos) return
  const beads = []
  const rid = player._seNextRid++
  const pos = { x: f.x + 0.5, y: f.y + 0.5 - NAMETAG_OFFSET_Y, z: f.z + 0.5 }
  try {
    player.queue('add_entity', {
      unique_id: BigInt(-rid),
      runtime_id: BigInt(rid),
      entity_type: 'minecraft:armor_stand',
      position: pos,
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0, yaw: 0, head_yaw: 0, body_yaw: 0,
      attributes: [],
      metadata: [
        { key: 'flags', type: 'long', value: {
          no_ai: true,
          can_show_nametag: true,
          always_show_nametag: true,
          affected_by_gravity: false,
          has_collision: false
        } },
        { key: 'nametag',              type: 'string', value: f.glyph },
        { key: 'scale',                type: 'float',  value: 0.01 },
        { key: 'boundingbox_width',    type: 'float',  value: 0 },
        { key: 'boundingbox_height',   type: 'float',  value: 0 },
        { key: 'always_show_nametag',  type: 'byte',   value: 1 }
      ],
      properties: { ints: [], floats: [] },
      links: []
    })
    beads.push(rid)
  } catch (e) {}
  player._seMarkers.set(key, beads)
}

// Re-orient pass dropped — single-glyph nametags don't rotate, no need to
// tear down + respawn each tick.

function despawn (player, key) {
  const beads = player._seMarkers.get(key)
  if (!beads) return
  for (const rid of beads) {
    try { player.queue('remove_entity', { entity_id_self: BigInt(-rid) }) } catch (e) {}
    try { player.queue('remove_entity', { entity_id_self: BigInt(rid) }) } catch (e) {}
  }
  player._seMarkers.delete(key)
}

function despawnTracer (player, key) {
  const beads = player._seTracerLines.get(key)
  if (!beads) return
  for (const rid of beads) {
    try { player.queue('remove_entity', { entity_id_self: BigInt(-rid) }) } catch (e) {}
    try { player.queue('remove_entity', { entity_id_self: BigInt(rid) }) } catch (e) {}
  }
  player._seTracerLines.delete(key)
}

function removeEntry (player, key) {
  if (player._seMarkers.has(key)) despawn(player, key)
  if (player._seTracerLines.has(key)) despawnTracer(player, key)
  player._seFound.delete(key)
}

function touchStorageAt (player, pos) {
  if (!pos || !player._seEnabled) return
  const key = posKey(pos)
  const entry = player._seFound.get(key)
  if (!entry || !player._seTypes[entry.typeId]) return
  if (player._sePos && dist(player._sePos, entry) <= player._seRange) {
    if (!player._seMarkers.has(key)) spawnMarker(player, key, entry)
  }
}

function applyStorageBlockUpdate (player, params) {
  const pos = params?.position
  const rid = coerceRid(params?.block_runtime_id ?? params?.runtime_id)
  if (!pos || rid == null) return

  if (!player._seBlockRid) player._seBlockRid = new Map()

  const key = posKey(pos)
  const prevRid = player._seBlockRid.get(key)
  const prevEntry = player._seFound.get(key)
  const blockName = resolveBlockName(player, rid)

  if (blockName) setPaletteEntry(player, rid, blockName)

  if (isAirAt(player, rid, blockName)) {
    removeEntry(player, key)
    player._seBlockRid.delete(key)
    return
  }

  if (prevEntry && prevRid != null && prevRid !== rid) {
    if (blockName) {
      if (!isSameStorageType(prevEntry, blockName) && !storageTypeFromBlockName(blockName)) {
        removeEntry(player, key)
        player._seBlockRid.delete(key)
        return
      }
    } else {
      // Lit furnace / state tick — keep tracking when palette name isn't resolved yet.
      player._seBlockRid.set(key, rid)
      if (player._seEnabled && player._seTypes[prevEntry.typeId]) {
        ingestFound(player, key, { ...prevEntry, rid })
      }
      return
    }
  }

  player._seBlockRid.set(key, rid)

  if (!player._seEnabled) return
  if (!blockName) return

  const type = storageTypeFromBlockName(blockName)
  if (!type) {
    if (prevEntry) removeEntry(player, key)
    return
  }
  if (!player._seTypes[type.id]) {
    if (player._seMarkers.has(key)) despawn(player, key)
    return
  }

  ingestFound(player, key, {
    x: Math.floor(pos.x),
    y: Math.floor(pos.y),
    z: Math.floor(pos.z),
    typeId: type.id,
    label: type.label,
    color: type.color,
    glyph: type.glyph,
    rid
  })

  if (player._seTracersEnabled) updateTracers(player)
}

function applyStorageSubChunkBlocks (player, params) {
  const baseX = params?.x
  const baseY = params?.y
  const baseZ = params?.z
  if (baseX == null || baseY == null || baseZ == null) return
  const blocks = [...(params?.blocks || []), ...(params?.extra || [])]
  for (const b of blocks) {
    const rel = b?.position
    const rid = coerceRid(b?.runtime_id ?? b?.block_runtime_id ?? b?.id)
    if (!rel || rid == null) continue
    applyStorageBlockUpdate(player, {
      position: {
        x: baseX + rel.x,
        y: baseY + rel.y,
        z: baseZ + rel.z
      },
      block_runtime_id: rid
    })
  }
}

function ingestFound (player, key, entry) {
  const prev = player._seFound.get(key)
  const had = !!prev
  if (prev && prev.typeId !== entry.typeId && player._seMarkers.has(key)) {
    despawn(player, key)
  }
  player._seFound.set(key, entry)
  if (entry.rid != null) player._seBlockRid.set(key, entry.rid)
  if (player._sePos && dist(player._sePos, entry) <= player._seRange) {
    if (player._seMarkers.has(key)) despawn(player, key)
    spawnMarker(player, key, entry)
  }
  if (!had && player._seFound.size > 3000) {
    const oldest = player._seFound.keys().next().value
    removeEntry(player, oldest)
  }
}

function resolveSubchunkPayload (entry, blobCache) {
  const direct = entry?.payload || entry?.data
  if (direct) {
    if (Buffer.isBuffer(direct)) return direct.length > 0 ? direct : null
    if (direct instanceof Uint8Array) return direct.length > 0 ? Buffer.from(direct) : null
    if (Array.isArray(direct)) return direct.length > 0 ? Buffer.from(direct) : null
  }
  if (entry?.blob_id != null && blobCache) {
    return blobCache.get(String(entry.blob_id)) || null
  }
  return null
}

function ingestSubchunkStorage (player, params, des) {
  const enriched = enrichChunkParams(params, des, 'subchunk')
  const origin = enriched?.origin || { x: 0, y: 0, z: 0 }
  const entries = enriched?.entries
  if (!Array.isArray(entries)) return

  const blobCache = player._blobCache

  for (const e of entries) {
    const chunkX = (origin.x || 0) + (e.dx || 0)
    const chunkZ = (origin.z || 0) + (e.dz || 0)
    const subY = (origin.y || 0) + (e.dy || 0)

    if (e.result === 'success_all_air') {
      pruneSubchunkRegion(player, chunkX, chunkZ, subY)
      continue
    }
    if (e.result && e.result !== 'success') continue

    const payload = resolveSubchunkPayload(e, blobCache)
    if (!payload || payload.length < 4) continue

    const freshKeys = new Set()
    const sub = parsePalSubChunk(payload, 0, player)
    if (sub) {
      const yIndex = sub.subY !== undefined ? sub.subY : subY
      const found = []
      extractPaletteBlocks(sub, chunkX, chunkZ, yIndex, found, player)
      for (const b of found) {
        if (!player._seTypes[b.typeId]) continue
        const key = `${b.x},${b.y},${b.z}`
        freshKeys.add(key)
        ingestFound(player, key, b)
      }
    }

    for (const f of scanChunk(payload)) {
      if (!player._seTypes[f.typeId]) continue
      const key = `${f.x},${f.y},${f.z}`
      freshKeys.add(key)
      ingestFound(player, key, f)
    }

    // Only drop blocks explicitly confirmed air/non-storage in this delta — never
    // prune tracked storage just because a partial subchunk rescan missed it.
    applySubchunkBlockDeltas(player, sub, chunkX, chunkZ, sub?.subY !== undefined ? sub.subY : subY, freshKeys)
  }

  if (player._seEnabled && player._seTracersEnabled) updateTracers(player)
}

function applySubchunkBlockDeltas (player, sub, chunkX, chunkZ, subY, freshKeys) {
  if (!sub?.layers?.[0]) return
  const baseY = subY * 16
  const layer = sub.layers[0]
  if (!layer.indices?.length || !layer.palette?.length) return
  for (let i = 0; i < 4096; i++) {
    const block = layer.palette[layer.indices[i]]
    if (!block) continue
    let blockName = block.name
    if (blockName && blockName.startsWith('runtime:')) {
      const parsed = parseInt(blockName.slice(8), 10)
      if (!isNaN(parsed)) blockName = resolveBlockName(player, parsed)
    }
    const lx = (i >> 8) & 0xF
    const lz = (i >> 4) & 0xF
    const ly = i & 0xF
    const key = `${chunkX * 16 + lx},${baseY + ly},${chunkZ * 16 + lz}`
    if (freshKeys.has(key)) continue
    if (!player._seFound.has(key)) continue
    if (!blockName || blockName.startsWith('runtime:')) continue
    const norm = normalizeBlockName(blockName)
    if (!norm) continue
    if (AIR_BLOCK_NAMES.has(norm)) {
      removeEntry(player, key)
      if (player._seBlockRid) player._seBlockRid.delete(key)
      continue
    }
    if (!storageTypeFromBlockName(norm)) {
      removeEntry(player, key)
      if (player._seBlockRid) player._seBlockRid.delete(key)
    }
  }
}

function pruneSubchunkRegion (player, chunkX, chunkZ, subY, freshKeys = null) {
  const minX = chunkX * 16
  const maxX = minX + 15
  const minZ = chunkZ * 16
  const maxZ = minZ + 15
  const minY = subY * 16
  const maxY = minY + 15
  for (const key of [...player._seFound.keys()]) {
    const parts = key.split(',')
    if (parts.length !== 3) continue
    const x = Number(parts[0])
    const y = Number(parts[1])
    const z = Number(parts[2])
    if (x < minX || x > maxX || z < minZ || z > maxZ || y < minY || y > maxY) continue
    if (freshKeys && freshKeys.has(key)) continue
    removeEntry(player, key)
    if (player._seBlockRid) player._seBlockRid.delete(key)
  }
}

function pruneChunkColumn (player, chunkX, chunkZ, freshKeys) {
  const minX = chunkX * 16
  const maxX = minX + 15
  const minZ = chunkZ * 16
  const maxZ = minZ + 15
  for (const key of [...player._seFound.keys()]) {
    const parts = key.split(',')
    if (parts.length !== 3) continue
    const x = Number(parts[0])
    const z = Number(parts[2])
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue
    if (!freshKeys.has(key)) removeEntry(player, key)
  }
}

function despawnAll (player) {
  for (const [key] of player._seMarkers) despawn(player, key)
  player._seMarkers.clear()
}

function updateMarkers (player) {
  if (!player._sePos) return
  // Despawn markers that fell out of range or were removed from tracking.
  for (const [key] of player._seMarkers) {
    const f = player._seFound.get(key)
    if (!f || dist(player._sePos, f) > player._seRange + 16) {
      despawn(player, key)
      if (!f) despawnTracer(player, key)
    }
  }
  // Spawn in-range, enabled, not-yet-shown.
  for (const [key, f] of player._seFound) {
    if (!player._seTypes[f.typeId]) { if (player._seMarkers.has(key)) despawn(player, key); continue }
    if (player._seMarkers.has(key)) continue
    if (dist(player._sePos, f) <= player._seRange) spawnMarker(player, key, f)
  }
}

// ─── Storage tracers (per-block bead lines, colored per type) ──────────────

function updateTracers (player) {
  if (!player._sePos) return
  // Build candidate list: enabled type, in range, sort by distance.
  const candidates = []
  for (const [key, f] of player._seFound) {
    if (!player._seTypes[f.typeId]) continue
    const d = dist(player._sePos, f)
    if (d > player._seRange) continue
    candidates.push({ key, f, d })
  }
  candidates.sort((a, b) => a.d - b.d)
  if (candidates.length > TRACER_MAX_TARGETS) candidates.length = TRACER_MAX_TARGETS

  // Tear down then redraw — same despawn-respawn pattern as player tracers.
  clearAllTracers(player)
  for (const { f } of candidates) spawnTracerLine(player, f)
}

function spawnTracerLine (player, f) {
  const key = `${f.x},${f.y},${f.z}`
  const beads = []
  // Source: player torso (eye y - 0.62)
  // Target: block center
  const sx = player._sePos.x
  const sy = player._sePos.y - 0.62 - NAMETAG_OFFSET_Y
  const sz = player._sePos.z
  const ex = f.x + 0.5
  const ey = f.y + 0.5 - NAMETAG_OFFSET_Y
  const ez = f.z + 0.5
  const tag = `${f.color}§l${TRACER_GLYPH}`
  for (let i = 0; i < TRACER_BEADS; i++) {
    const r = (i + 1) / (TRACER_BEADS + 1)
    const pos = {
      x: sx + (ex - sx) * r,
      y: sy + (ey - sy) * r,
      z: sz + (ez - sz) * r
    }
    const rid = player._seTracerNextRid++
    spawnBeadAt(player, rid, pos, tag)
    beads.push(rid)
  }
  player._seTracerLines.set(key, beads)
}

function clearAllTracers (player) {
  for (const [, beads] of player._seTracerLines) {
    for (const rid of beads) {
      try { player.queue('remove_entity', { entity_id_self: BigInt(-rid) }) } catch (e) {}
      try { player.queue('remove_entity', { entity_id_self: BigInt(rid) }) } catch (e) {}
    }
  }
  player._seTracerLines.clear()
}

// Generic single-bead spawn helper used by the tracer code (the wireframe
// markers inline their own queue() call to keep that path zero-overhead).
function spawnBeadAt (player, rid, pos, nametag) {
  try {
    player.queue('add_entity', {
      unique_id: BigInt(-rid),
      runtime_id: BigInt(rid),
      entity_type: 'minecraft:armor_stand',
      position: { x: pos.x, y: pos.y, z: pos.z },
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0, yaw: 0, head_yaw: 0, body_yaw: 0,
      attributes: [],
      metadata: [
        { key: 'flags', type: 'long', value: {
          no_ai: true,
          can_show_nametag: true,
          always_show_nametag: true,
          affected_by_gravity: false,
          has_collision: false
        } },
        { key: 'nametag',              type: 'string', value: nametag },
        { key: 'scale',                type: 'float',  value: 0.01 },
        { key: 'boundingbox_width',    type: 'float',  value: 0 },
        { key: 'boundingbox_height',   type: 'float',  value: 0 },
        { key: 'always_show_nametag',  type: 'byte',   value: 1 }
      ],
      properties: { ints: [], floats: [] },
      links: []
    })
  } catch (e) {}
}

// ─── Tile-entity string scan (stashfinder method) ──────────────────────────

function scanChunk (payload) {
  const results = []
  for (const t of STORAGE_BUFFERS) {
    let idx = 0
    while (idx < payload.length) {
      const pos = payload.indexOf(t.buf, idx)
      if (pos === -1) break
      const regionStart = Math.max(0, pos - 80)
      const regionEnd = Math.min(payload.length, pos + 200)
      const region = payload.slice(regionStart, regionEnd)
      const coords = extractXYZ(region, pos - regionStart)
      if (coords) {
        const key = `${coords.x},${coords.y},${coords.z}`
        if (!results.some(r => `${r.x},${r.y},${r.z}` === key)) {
          results.push({ x: coords.x, y: coords.y, z: coords.z, typeId: t.id, label: t.label, color: t.color, glyph: t.glyph })
        }
      }
      idx = pos + t.buf.length
    }
  }
  return results
}

function extractXYZ (data, anchor = 0) {
  const tags = []
  for (let i = 0; i < data.length - 4; i++) {
    if (data[i] === 0x03 && i + 2 < data.length && data[i + 1] === 1 && i + 3 <= data.length) {
      const nc = data[i + 2]
      const r = readZigzagVarint(data, i + 3)
      if (r.bytesRead > 0 && (nc === 0x78 || nc === 0x79 || nc === 0x7a)) {
        tags.push({ i, axis: nc, value: r.value })
      }
    }
  }
  let best = null
  let bestDist = Infinity
  for (const xt of tags) {
    if (xt.axis !== 0x78) continue
    const yc = tags.find(t => t.axis === 0x79 && t.i >= xt.i && t.i - xt.i < 48)
    const zc = tags.find(t => t.axis === 0x7a && t.i >= xt.i && t.i - xt.i < 48)
    if (!yc || !zc) continue
    const mid = (xt.i + zc.i) / 2
    const dist = Math.abs(mid - anchor)
    if (dist < bestDist) {
      bestDist = dist
      best = { x: xt.value, y: yc.value, z: zc.value }
    }
  }
  if (best &&
      Math.abs(best.x) < 30000000 &&
      Math.abs(best.y) < 512 &&
      Math.abs(best.z) < 30000000) {
    return best
  }
  return null
}

function readZigzagVarint (buf, offset) {
  let val = 0, shift = 0, n = 0
  while (true) {
    if (offset + n >= buf.length) return { value: 0, bytesRead: 0 }
    const b = buf[offset + n]; n++
    val |= (b & 0x7F) << shift; shift += 7
    if ((b & 0x80) === 0) break
    if (n > 5) return { value: 0, bytesRead: 0 }
  }
  return { value: (val >>> 1) ^ -(val & 1), bytesRead: n }
}

// ─── Palette scanner (for non-tile-entity blocks like bookshelves) ────────
// Shared ore parser. Runs only when a palette-only type is on.

function scanChunkForPaletteBlocks (params, player) {
  const chunkX = params.x, chunkZ = params.z, subChunkCount = params.sub_chunk_count, payload = params.payload
  if (!payload || subChunkCount <= 0) return []
  const out = []
  let off = 0
  for (let sci = 0; sci < subChunkCount; sci++) {
    if (off >= payload.length) break
    const sub = parsePalSubChunk(payload, off, player)
    if (!sub) break
    off = sub.end
    extractPaletteBlocks(sub, chunkX, chunkZ, sub.subY !== undefined ? sub.subY : (sci - 4), out, player)
  }
  return out
}

function extractPaletteBlocks (sub, chunkX, chunkZ, subY, out, player) {
  const baseY = subY * 16
  const layer = sub.layers[0]
  if (!layer || layer.indices.length !== 4096 || layer.palette.length === 0) return
  for (let i = 0; i < 4096; i++) {
    const block = layer.palette[layer.indices[i]]
    if (!block) continue
    let blockName = block.name
    if (blockName && blockName.startsWith('runtime:')) {
      const parsed = parseInt(blockName.slice(8), 10)
      if (!isNaN(parsed)) blockName = resolveBlockName(player, parsed)
    }
    if (!blockName) continue
    const t = storageTypeFromBlockName(blockName)
    if (!t) continue
    const lx = (i >> 8) & 0xF, lz = (i >> 4) & 0xF, ly = i & 0xF
    out.push({
      x: chunkX * 16 + lx,
      y: baseY + ly,
      z: chunkZ * 16 + lz,
      typeId: t.id, label: t.label, color: t.color, glyph: t.glyph
    })
  }
}

function parsePalSubChunk (buf, off, player) {
  if (off >= buf.length) return null
  const version = buf.readUInt8(off++)
  let layerCount, subY
  if (version === 1) layerCount = 1
  else if (version === 8) { if (off >= buf.length) return null; layerCount = buf.readUInt8(off++) }
  else if (version === 9) { if (off + 1 >= buf.length) return null; layerCount = buf.readUInt8(off++); subY = buf.readInt8(off++) }
  else return null
  const layers = []
  for (let i = 0; i < layerCount; i++) {
    const l = parsePalStorageLayer(buf, off, player)
    if (!l) return null
    off = l.end
    layers.push(l)
  }
  return { version, subY, layers, end: off }
}

function parsePalStorageLayer (buf, off, player) {
  if (off >= buf.length) return null
  const flags = buf.readUInt8(off++)
  const bpb = flags >> 1
  const isRuntime = (flags & 1) === 1
  let indices
  if (bpb === 0) { indices = new Array(4096).fill(0) }
  else {
    const blocksPerWord = Math.floor(32 / bpb)
    const wordCount = Math.ceil(4096 / blocksPerWord)
    if (off + wordCount * 4 > buf.length) return null
    indices = new Array(4096)
    const mask = (1 << bpb) - 1
    let bi = 0
    for (let w = 0; w < wordCount; w++) {
      const word = buf.readUInt32LE(off); off += 4
      for (let b = 0; b < blocksPerWord && bi < 4096; b++) indices[bi++] = (word >> (bpb * b)) & mask
    }
  }
  let palSize
  if (isRuntime) {
    const v = readPalVarInt(buf, off); if (!v) return null
    palSize = v.value; off = v.end
  } else { return null /* persistent palette unsupported */ }
  if (palSize < 0 || palSize > 4096) return null
  const sessionPalette = player ? getPalette(player) : RUNTIME_ID_TO_NAME
  const palette = []
  for (let i = 0; i < palSize; i++) {
    const v = readPalZigzag(buf, off); if (!v) return null
    let name = null
    if (player) name = resolveBlockName(player, v.value)
    if (!name && sessionPalette && v.value >= 0 && v.value < sessionPalette.length) {
      const entry = sessionPalette[v.value]
      name = typeof entry === 'string' ? entry : entry?.name || null
    }
    palette.push({ name: name || ('runtime:' + v.value), rid: v.value })
    if (name) setPaletteEntry(player, v.value, name)
    off = v.end
  }
  return { bpb, isRuntime, indices, palette, end: off }
}

function readPalVarInt (buf, off) {
  let value = 0, shift = 0, n = 0
  while (true) {
    if (off + n >= buf.length || n > 5) return null
    const byte = buf.readUInt8(off + n); n++
    value |= (byte & 0x7F) << shift; shift += 7
    if ((byte & 0x80) === 0) break
  }
  return { value, end: off + n }
}

function readPalZigzag (buf, off) {
  const v = readPalVarInt(buf, off); if (!v) return null
  return { value: (v.value >>> 1) ^ -(v.value & 1), end: v.end }
}

function dist (p, b) {
  if (!p) return Infinity
  const dx = p.x - b.x, dy = p.y - b.y, dz = p.z - b.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}


