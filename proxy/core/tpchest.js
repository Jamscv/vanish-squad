'use strict'

const { instantFlight } = require('../core/instant-tp')
const { triggerModuleTpPulse } = require('../core/mod-status')
const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const fs = require('fs')
const path = require('path')
const nbt = require('prismarine-nbt')

let RUNTIME_ID_TO_NAME = null
try {
  RUNTIME_ID_TO_NAME = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'block-palette.json'), 'utf8'))
} catch (e) {}

const CHEST_NAMES = new Set(['minecraft:chest', 'minecraft:trapped_chest', 'minecraft:ender_chest'])
const AIR_RUNTIME_ID = 13080

module.exports = {
  name: 'TpChest',
  description: 'Sneak to TP to surface chests',

  onPlayer (player, relay) {
    player._tpchestEnabled = false
    player._tpchestMap = new Map()
    player._tpchestVisited = new Map()
    player._tpchestLastSneak = false
    player._tpchestRid = null

    player.on('clientbound', (data, des) => {
      if (data.name === 'start_game') {
        player._tpchestRid = data.params.runtime_entity_id
        player._tpchestMap.clear()
        player._tpchestVisited.clear()
      }
      if (data.name === 'level_chunk' && player._tpchestEnabled) {
        scanChunk(data.params, player)
      }
      if (data.name === 'update_block') {
        const { position, block_runtime_id } = data.params
        const key = `${position.x},${position.y},${position.z}`
        if (block_runtime_id === AIR_RUNTIME_ID) {
          player._tpchestMap.delete(key)
        }
      }
    })

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !player._tpchestEnabled || !player._tpchestRid) return
      const sneak = !!(data.params.input_data.sneaking || data.params.input_data.sneak_down)
      if (sneak && !player._tpchestLastSneak) {
        tpToNearest(player, data.params)
      }
      player._tpchestLastSneak = sneak
    })
  },

  onEnable (relay) {
    registerCommand('tpchest', 'Toggle TpChest (.tpchest on/off)', (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      if (cmd === 'on') {
        player._tpchestEnabled = true
        sendMsg(player, theme.toggle('TpChest', true))
      } else if (cmd === 'off') {
        player._tpchestEnabled = false
        sendMsg(player, theme.toggle('TpChest', false))
      }
    })
  }
}

function scanChunk (params, player) {
  if (!params.payload || params.sub_chunk_count <= 0) return
  let off = 0
  for (let sci = 0; sci < params.sub_chunk_count; sci++) {
    const sub = parseSubChunk(params.payload, off)
    if (!sub) break
    off = sub.end
    const subY = sub.subY !== undefined ? sub.subY : (sci - 4)
    const baseY = subY * 16
    for (const layer of sub.layers) {
      if (!layer.palette) continue
      for (let i = 0; i < 4096; i++) {
        const block = layer.palette[layer.indices[i]]
        if (!block || !CHEST_NAMES.has(block.name)) continue
        const lx = (i >> 8) & 0xF
        const lz = (i >> 4) & 0xF
        const ly = i & 0xF
        const worldX = params.x * 16 + lx
        const worldY = baseY + ly
        const worldZ = params.z * 16 + lz
        if (worldY > (player._tpchestPos ? player._tpchestPos.y - 5 : -64)) {
          player._tpchestMap.set(`${worldX},${worldY},${worldZ}`, { x: worldX, y: worldY, z: worldZ })
        }
      }
    }
  }
}

function tpToNearest (player, authParams) {
  const pos = authParams.position
  let best = null
  let bestDist = Infinity
  const now = Date.now()

  for (const [key, chest] of player._tpchestMap.entries()) {
    if (player._tpchestVisited.has(key) && (now - player._tpchestVisited.get(key) < 5000)) continue
    const dx = chest.x - pos.x
    const dy = chest.y - pos.y
    const dz = chest.z - pos.z
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (dist < bestDist) {
      bestDist = dist
      best = { key, pos: { x: chest.x + 0.5, y: chest.y + 1, z: chest.z + 0.5 } }
    }
  }

  if (best) {
    player._tpchestVisited.set(best.key, now)
    instantFlight(player, authParams, best.pos, player._tpchestRid)
    triggerModuleTpPulse(player)
    sendMsg(player, theme.line('TpChest', '§7Teleported to chest'))
  } else {
    sendMsg(player, theme.error('No surface chests found'))
  }
}

function sendMsg (p, t) {
sendMessage(p, t)


}

function parseSubChunk (buf, off) {
  if (off >= buf.length) return null
  const version = buf.readUInt8(off++)
  let layerCount, subY
  if (version === 1) layerCount = 1
  else if (version === 8) {
    if (off >= buf.length) return null
    layerCount = buf.readUInt8(off++)
  } else if (version === 9) {
    if (off + 1 >= buf.length) return null
    layerCount = buf.readUInt8(off++)
    subY = buf.readInt8(off++)
  } else return null
  const layers = []
  for (let i = 0; i < layerCount; i++) {
    const layer = parseStorageLayer(buf, off)
    if (!layer) return null
    off = layer.end
    layers.push(layer)
  }
  return { version, subY, layers, end: off }
}

function parseStorageLayer (buf, off) {
  if (off >= buf.length) return null
  const flags = buf.readUInt8(off++)
  const bpb = flags >> 1
  const isRuntime = (flags & 1) === 1
  let indices
  if (bpb === 0) {
    indices = new Array(4096).fill(0)
  } else {
    const blocksPerWord = Math.floor(32 / bpb)
    const wordCount = Math.ceil(4096 / blocksPerWord)
    if (off + wordCount * 4 > buf.length) return null
    indices = new Array(4096)
    const mask = (1 << bpb) - 1
    let bi = 0
    for (let w = 0; w < wordCount; w++) {
      const word = buf.readUInt32LE(off)
      off += 4
      for (let b = 0; b < blocksPerWord && bi < 4096; b++) {
        indices[bi++] = (word >> (bpb * b)) & mask
      }
    }
  }
  let palSize
  if (isRuntime) {
    const v = readVarInt(buf, off)
    if (!v) return null
    palSize = v.value
    off = v.end
  } else {
    if (off + 4 > buf.length) return null
    palSize = buf.readInt32LE(off)
    off += 4
  }
  if (palSize < 0 || palSize > 4096) return null
  const palette = []
  for (let i = 0; i < palSize; i++) {
    if (isRuntime) {
      const v = readZigzagVarintChunk(buf, off)
      if (!v) return null
      const entry = (RUNTIME_ID_TO_NAME && v.value >= 0 && v.value < RUNTIME_ID_TO_NAME.length) ? RUNTIME_ID_TO_NAME[v.value] : null
      const name = entry ? (typeof entry === 'string' ? entry : entry.name) : null
      palette.push({ name: name || ('runtime:' + v.value) })
      off = v.end
    } else {
      const entry = readNbtCompound(buf, off)
      if (!entry) return null
      palette.push(entry.block)
      off = entry.end
    }
  }
  return { bpb, isRuntime, indices, palette, end: off }
}

function readVarInt (buf, off) {
  let value = 0, shift = 0, n = 0
  while (true) {
    if (off + n >= buf.length || n > 5) return null
    const byte = buf.readUInt8(off + n)
    n++
    value |= (byte & 0x7F) << shift
    shift += 7
    if ((byte & 0x80) === 0) break
  }
  return { value, end: off + n }
}

function readZigzagVarintChunk (buf, off) {
  const v = readVarInt(buf, off)
  if (!v) return null
  return { value: (v.value >>> 1) ^ -(v.value & 1), end: v.end }
}

function readNbtCompound (buf, off) {
  try {
    const proto = nbt.protos && nbt.protos.little
    if (!proto) return null
    const slice = buf.slice(off)
    const result = proto.parsePacketBuffer('nbt', slice)
    const consumed = result && result.metadata && result.metadata.size
    if (!consumed || consumed > slice.length) return null
    let blockName = 'unknown'
    try {
      const s = nbt.simplify(result.data)
      if (s && typeof s.name === 'string') blockName = s.name
    } catch (e) {
      const root = result.data && result.data.value
      if (root && root.name && typeof root.name.value === 'string') blockName = root.name.value
    }
    return { block: { name: blockName }, end: off + consumed }
  } catch (e) { return null }
}