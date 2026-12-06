'use strict'

/**
 * OreESP — colored glyph nametags on ores (same style as StorageESP).
 * Uses OreTracker for positions; glyphs from font/glyph_F8.png (F80D+).
 *
 * .oreesp on / off / <type> [on|off] / range / list / status / clear
 */

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageOreEsp } = require('../core/command-enums')
const { registerOreConsumer, getTrackedOres } = require('./ore-tracker')
const {
  applyStartGamePalette,
  getAirRuntimeId,
  ingestBlobCache,
  nameFromRid,
  ensurePaletteMap,
  getPalette,
  setPaletteEntry
} = require('../core/chunk-scan')
const { ingestUpdateBlockProperties } = require('../core/palette-chunk-scan')

const MAX_RANGE = 256
const DEFAULT_RANGE = MAX_RANGE
const BASE_FAKE_RID = 950000
const NAMETAG_OFFSET_Y = 0.5

const AIR_BLOCK_NAMES = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:nether_air'
])

const ORE_TYPES = [
  { id: 'coal',     label: 'Coal',     glyph: '\uF80D', color: '§8',
    names: ['minecraft:coal_ore', 'minecraft:deepslate_coal_ore'] },
  { id: 'iron',     label: 'Iron',     glyph: '\uF80E', color: '§7',
    names: ['minecraft:iron_ore', 'minecraft:deepslate_iron_ore'] },
  { id: 'gold',     label: 'Gold',     glyph: '\uF80F', color: '§6',
    names: ['minecraft:gold_ore', 'minecraft:deepslate_gold_ore', 'minecraft:nether_gold_ore'] },
  { id: 'diamond',  label: 'Diamond',  glyph: '\uF810', color: '§b',
    names: ['minecraft:diamond_ore', 'minecraft:deepslate_diamond_ore'] },
  { id: 'emerald',  label: 'Emerald',  glyph: '\uF811', color: '§a',
    names: ['minecraft:emerald_ore', 'minecraft:deepslate_emerald_ore'] },
  { id: 'lapis',    label: 'Lapis',    glyph: '\uF812', color: '§9',
    names: ['minecraft:lapis_ore', 'minecraft:deepslate_lapis_ore'] },
  { id: 'redstone', label: 'Redstone', glyph: '\uF813', color: '§c',
    names: ['minecraft:redstone_ore', 'minecraft:lit_redstone_ore',
      'minecraft:deepslate_redstone_ore', 'minecraft:lit_deepslate_redstone_ore'] },
  { id: 'copper',   label: 'Copper',   glyph: '\uF814', color: '§6',
    names: ['minecraft:copper_ore', 'minecraft:deepslate_copper_ore'] },
  { id: 'debris',   label: 'Debris',   glyph: '\uF815', color: '§4',
    names: ['minecraft:ancient_debris'] },
  { id: 'quartz',   label: 'Quartz',   glyph: '\uF816', color: '§f',
    names: ['minecraft:quartz_ore', 'minecraft:nether_quartz_ore'] }
]

const NAME_LOOKUP = new Map()
for (const t of ORE_TYPES) {
  for (const n of t.names) NAME_LOOKUP.set(n, t)
}

function posKey (pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`
}

function oreTypeFromName (name) {
  if (!name) return null
  let n = name
  if (!n.startsWith('minecraft:')) n = `minecraft:${n}`
  return NAME_LOOKUP.get(n) || null
}

function matchesFilter (name, filter) {
  if (!filter) return true
  const n = (name || '').replace('minecraft:', '')
  return n.includes(filter) || (name || '').includes(filter)
}

function coerceRid (rid) {
  if (typeof rid === 'number') return rid
  if (typeof rid === 'bigint') return Number(rid)
  if (typeof rid === 'string' && rid !== '') {
    const p = parseInt(rid, 10)
    if (!isNaN(p)) return p
  }
  return null
}

function resolveBlockName (player, rid) {
  const palette = getPalette(player)
  const paletteMap = ensurePaletteMap(player)
  return nameFromRid(rid, palette, paletteMap, player)
}

function syncLivePalette (player, params) {
  if (!ingestUpdateBlockProperties(player, params)) return
  const pal = player._livePalette
  if (!Array.isArray(pal) || !pal.some(Boolean)) return
  applyStartGamePalette(player, {
    block_properties: pal.map((name) => (name ? { name } : {}))
  })
}

function dist (p, b) {
  if (!p) return Infinity
  const dx = p.x - b.x
  const dy = p.y - b.y
  const dz = p.z - b.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function despawn (player, key) {
  const beads = player._oeMarkers.get(key)
  if (!beads) return
  for (const rid of beads) {
    try { player.queue('remove_entity', { entity_id_self: BigInt(-rid) }) } catch (e) {}
    try { player.queue('remove_entity', { entity_id_self: BigInt(rid) }) } catch (e) {}
  }
  player._oeMarkers.delete(key)
}

function removeEntry (player, key) {
  despawn(player, key)
  player._oeFound.delete(key)
}

function spawnMarker (player, key, entry) {
  if (player._oeMarkers.has(key) || !player._oePos) return
  const rid = player._oeNextRid++
  const pos = { x: entry.x + 0.5, y: entry.y + 0.5 - NAMETAG_OFFSET_Y, z: entry.z + 0.5 }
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
        { key: 'nametag', type: 'string', value: entry.glyph },
        { key: 'scale', type: 'float', value: 0.01 },
        { key: 'boundingbox_width', type: 'float', value: 0 },
        { key: 'boundingbox_height', type: 'float', value: 0 },
        { key: 'always_show_nametag', type: 'byte', value: 1 }
      ],
      properties: { ints: [], floats: [] },
      links: []
    })
    player._oeMarkers.set(key, [rid])
  } catch (e) {}
}

function ingestFound (player, key, ore) {
  const type = oreTypeFromName(ore.name)
  if (!type || !player._oeTypes[type.id]) return
  if (!matchesFilter(ore.name, player._oeFilter)) return

  const entry = {
    x: ore.x,
    y: ore.y,
    z: ore.z,
    typeId: type.id,
    label: type.label,
    color: type.color,
    glyph: type.glyph,
    name: ore.name
  }
  const had = player._oeFound.has(key)
  player._oeFound.set(key, entry)
  if (player._oePos && dist(player._oePos, entry) <= player._oeRange) {
    if (player._oeMarkers.has(key)) despawn(player, key)
    spawnMarker(player, key, entry)
  }
  if (!had && player._oeFound.size > 4000) {
    removeEntry(player, player._oeFound.keys().next().value)
  }
}

function seedFromTracker (player) {
  let n = 0
  for (const [, ore] of getTrackedOres(player)) {
    const key = `${ore.x},${ore.y},${ore.z}`
    ingestFound(player, key, ore)
    n++
  }
  return n
}

function updateMarkers (player) {
  if (!player._oePos) return
  for (const [key] of player._oeMarkers) {
    const f = player._oeFound.get(key)
    if (!f || dist(player._oePos, f) > player._oeRange + 16) despawn(player, key)
  }
  for (const [key, f] of player._oeFound) {
    if (!player._oeTypes[f.typeId]) {
      if (player._oeMarkers.has(key)) despawn(player, key)
      continue
    }
    if (player._oeMarkers.has(key)) continue
    if (dist(player._oePos, f) <= player._oeRange) spawnMarker(player, key, f)
  }
}

function despawnAll (player) {
  for (const [key] of player._oeMarkers) despawn(player, key)
  player._oeMarkers.clear()
}

function applyOreBlockUpdate (player, params) {
  const pos = params?.position
  const rid = coerceRid(params?.block_runtime_id ?? params?.runtime_id)
  if (!pos || rid == null) return

  const key = posKey(pos)
  const blockName = resolveBlockName(player, rid)
  if (blockName) setPaletteEntry(player, rid, blockName)

  if (blockName && AIR_BLOCK_NAMES.has(blockName)) {
    removeEntry(player, key)
    return
  }
  if (rid === getAirRuntimeId(player)) {
    removeEntry(player, key)
    return
  }

  if (!player._oeEnabled || !blockName) return
  const type = oreTypeFromName(blockName)
  if (!type) {
    if (player._oeFound.has(key)) removeEntry(player, key)
    return
  }
  ingestFound(player, key, {
    x: Math.floor(pos.x),
    y: Math.floor(pos.y),
    z: Math.floor(pos.z),
    name: blockName
  })
}

module.exports = {
  name: 'OreESP',
  description: 'Glyph ESP on ores (.oreesp)',

  onPlayer (player) {
    if (player._oeEnabled === undefined) player._oeEnabled = false
    if (!player._oeTypes) {
      player._oeTypes = {}
      for (const t of ORE_TYPES) player._oeTypes[t.id] = true
    }
    player._oeFound = new Map()
    player._oeMarkers = new Map()
    player._oeNextRid = BASE_FAKE_RID
    player._oePos = null
    if (player._oeRange === undefined) player._oeRange = DEFAULT_RANGE
    player._oeFilter = player._oeFilter ?? null

    if (!player._oeConsumer) {
      player._oeConsumer = {
        onOres: (ores) => {
          if (!player._oeEnabled || !ores?.length) return
          for (const ore of ores) ingestFound(player, `${ore.x},${ore.y},${ore.z}`, ore)
        }
      }
      registerOreConsumer(player, player._oeConsumer)
    }

    player.on('clientbound', (data, des) => {
      if (data.name === 'start_game') {
        applyStartGamePalette(player, data.params)
        despawnAll(player)
        player._oeFound.clear()
        player._oeNextRid = BASE_FAKE_RID
        return
      }
      if (data.name === 'change_dimension' || data.name === 'transfer') {
        despawnAll(player)
        player._oeFound.clear()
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
      if (data.name === 'update_block' && data.params?.position) {
        applyOreBlockUpdate(player, data.params)
        return
      }
      if (data.name === 'update_sub_chunk_blocks' && data.params) {
        const baseX = data.params.x
        const baseY = data.params.y
        const baseZ = data.params.z
        const blocks = [...(data.params.blocks || []), ...(data.params.extra || [])]
        for (const b of blocks) {
          const rel = b?.position
          const rid = coerceRid(b?.runtime_id ?? b?.block_runtime_id ?? b?.id)
          if (!rel || rid == null) continue
          applyOreBlockUpdate(player, {
            position: { x: baseX + rel.x, y: baseY + rel.y, z: baseZ + rel.z },
            block_runtime_id: rid
          })
        }
        return
      }
    })

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params?.position) return
      player._oePos = data.params.position
      if (!player._oeEnabled) return
      player._oeTick = (player._oeTick || 0) + 1
      if (player._oeTick % 10 === 0) updateMarkers(player)
    })
  },

  onEnable () {
    registerCommand('oreesp', 'Glyph ESP on ores (.oreesp on/off/<type>/range/list/status/clear)', (player, args) => {
      const a = (args[0] || '').toLowerCase()
      if (a === 'on') {
        player._oeEnabled = true
        seedFromTracker(player)
        sendMessage(player, theme.toggle('OreESP', true))
      } else if (a === 'off') {
        player._oeEnabled = false
        despawnAll(player)
        player._oeFound.clear()
        sendMessage(player, theme.toggle('OreESP', false))
      } else if (a === 'range') {
        const n = parseInt(args[1])
        if (n >= 10 && n <= MAX_RANGE) {
          player._oeRange = n
          sendMessage(player, theme.line('OreESP', `range ${n}m`))
        } else sendMessage(player, theme.error(`range 10-${MAX_RANGE}`))
      } else if (a === 'filter' || a === 'block') {
        const f = (args[1] || '').toLowerCase().replace(/^minecraft:/, '')
        if (!f || f === 'clear' || f === 'none') {
          player._oeFilter = null
          sendMessage(player, theme.line('OreESP', '§7filter cleared'))
        } else {
          player._oeFilter = f
          sendMessage(player, theme.line('OreESP', `§7filter -> §f${f}`))
        }
      } else if (a === 'list') {
        const lines = [theme.heading('OreESP Types')]
        for (const t of ORE_TYPES) {
          lines.push(`  ${t.color}${t.label}: ${player._oeTypes[t.id] ? '§aON' : '§cOFF'}`)
        }
        sendMessage(player, lines.join('\n'))
      } else if (a === 'status') {
        sendMessage(player, theme.line('OreESP',
          `${player._oeEnabled ? '§aON' : '§cOFF'} §7· found §f${player._oeFound.size} §7· shown §f${player._oeMarkers.size} §7· range §f${player._oeRange}m`))
      } else if (a === 'clear') {
        despawnAll(player)
        player._oeFound.clear()
        sendMessage(player, theme.line('OreESP', '§7cleared'))
      } else if (a) {
        const t = ORE_TYPES.find(x => x.id === a)
        if (!t) {
          sendMessage(player, theme.error(`types: ${ORE_TYPES.map(x => x.id).join(', ')}`))
          return
        }
        const sub = (args[1] || '').toLowerCase()
        player._oeTypes[t.id] = sub === 'on' ? true : sub === 'off' ? false : !player._oeTypes[t.id]
        sendMessage(player, theme.line('OreESP', `${t.color}${t.label} §7-> ${player._oeTypes[t.id] ? '§aON' : '§cOFF'}`))
      } else {
        sendMessage(player, theme.line('OreESP', '.oreesp on/off/filter/<type>/range/list/status/clear'))
      }
    }, usageOreEsp())
  }
}