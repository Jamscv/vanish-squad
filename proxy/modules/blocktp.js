'use strict'

const path = require('path')
const fs = require('fs')
const nbt = require('prismarine-nbt')
const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')

let RUNTIME_ID_TO_NAME = null
try {
  RUNTIME_ID_TO_NAME = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'block-palette.json'), 'utf8'))
  if (!Array.isArray(RUNTIME_ID_TO_NAME)) RUNTIME_ID_TO_NAME = null
} catch (e) {}

const enumValues = ['off']
if (Array.isArray(RUNTIME_ID_TO_NAME)) {
  for (let i = 0; i < RUNTIME_ID_TO_NAME.length; i++) {
    const entry = RUNTIME_ID_TO_NAME[i]
    let name = typeof entry === 'string' ? entry : (entry && entry.name)
    if (name) {
      if (name.startsWith('minecraft:')) {
        name = name.split(':')[1]
      }
      if (!enumValues.includes(name)) {
        enumValues.push(name)
      }
    }
  }
}

const MAX_PACKET_STEP = 3.0
const LONG_DIST_STEP = 3.0
const TICKS_PER_STEP = 3
const ARRIVE_DISTANCE = 1.5

function findBlocksInChunk(params, targetName) {
  const chunkX = params.x, chunkZ = params.z, subChunkCount = params.sub_chunk_count, payload = params.payload
  const results = []
  if (!payload || subChunkCount <= 0) return results
  let off = 0
  for (let sci = 0; sci < subChunkCount; sci++) {
    if (off >= payload.length) break
    const sub = parseSubChunk(payload, off)
    if (!sub) break
    off = sub.end
    const subY = sub.subY !== undefined ? sub.subY : (sci - 4)
    const baseY = subY * 16
    for (let layerIdx = 0; layerIdx < sub.layers.length; layerIdx++) {
      const layer = sub.layers[layerIdx]
      if (!layer || layer.indices.length !== 4096 || layer.palette.length === 0) continue
      for (let i = 0; i < 4096; i++) {
        const block = layer.palette[layer.indices[i]]
        if (block && block.name) {
          let bName = block.name
          if (bName.startsWith('minecraft:')) {
            bName = bName.split(':')[1]
          }
          if (bName === targetName) {
            const lx = (i >> 8) & 0xF, lz = (i >> 4) & 0xF, ly = i & 0xF
            results.push({ x: chunkX * 16 + lx, y: baseY + ly, z: chunkZ * 16 + lz })
          }
        }
      }
    }
  }
  return results
}

function parseSubChunk(buf, off) {
  if (off >= buf.length) return null
  const version = buf.readUInt8(off++); let layerCount, subY
  if (version === 1) layerCount = 1
  else if (version === 8) { if (off >= buf.length) return null; layerCount = buf.readUInt8(off++) }
  else if (version === 9) { if (off + 1 >= buf.length) return null; layerCount = buf.readUInt8(off++); subY = buf.readInt8(off++) }
  else return null
  const layers = []
  for (let i = 0; i < layerCount; i++) { const layer = parseStorageLayer(buf, off); if (!layer) return null; off = layer.end; layers.push(layer) }
  return { version, subY, layers, end: off }
}

function parseStorageLayer(buf, off) {
  if (off >= buf.length) return null
  const flags = buf.readUInt8(off++), bpb = flags >> 1, isRuntime = (flags & 1) === 1
  let indices
  if (bpb === 0) { indices = new Array(4096).fill(0) }
  else {
    const blocksPerWord = Math.floor(32 / bpb), wordCount = Math.ceil(4096 / blocksPerWord)
    if (off + wordCount * 4 > buf.length) return null
    indices = new Array(4096); const mask = (1 << bpb) - 1; let bi = 0
    for (let w = 0; w < wordCount; w++) { const word = buf.readUInt32LE(off); off += 4; for (let b = 0; b < blocksPerWord && bi < 4096; b++) indices[bi++] = (word >> (bpb * b)) & mask }
  }
  let palSize
  if (isRuntime) { const v = readVarInt(buf, off); if (!v) return null; palSize = v.value; off = v.end }
  else { if (off + 4 > buf.length) return null; palSize = buf.readInt32LE(off); off += 4 }
  if (palSize < 0 || palSize > 4096) return null
  const palette = []
  for (let i = 0; i < palSize; i++) {
    if (isRuntime) {
      const v = readZigzagVarintChunk(buf, off); if (!v) return null
      const name = (RUNTIME_ID_TO_NAME && v.value >= 0 && v.value < RUNTIME_ID_TO_NAME.length) ? (typeof RUNTIME_ID_TO_NAME[v.value] === 'string' ? RUNTIME_ID_TO_NAME[v.value] : RUNTIME_ID_TO_NAME[v.value].name) : null
      palette.push({ name: name || ('runtime:' + v.value) }); off = v.end
    } else {
      const entry = readNbtCompound(buf, off); if (!entry) return null; palette.push(entry.block); off = entry.end
    }
  }
  return { bpb, isRuntime, indices, palette, end: off }
}

function readVarInt(buf, off) { let value = 0, shift = 0, n = 0; while (true) { if (off + n >= buf.length || n > 5) return null; const byte = buf.readUInt8(off + n); n++; value |= (byte & 0x7F) << shift; shift += 7; if ((byte & 0x80) === 0) break }; return { value, end: off + n } }
function readZigzagVarintChunk(buf, off) { const v = readVarInt(buf, off); if (!v) return null; return { value: (v.value >>> 1) ^ -(v.value & 1), end: v.end } }
function readNbtCompound(buf, off) {
  try {
    const proto = nbt.protos && nbt.protos.little; if (!proto) return null
    const slice = buf.slice(off), result = proto.parsePacketBuffer('nbt', slice)
    const consumed = result && result.metadata && result.metadata.size; if (!consumed || consumed > slice.length) return null
    let blockName = 'unknown'
    try { const s = nbt.simplify(result.data); if (s && typeof s.name === 'string') blockName = s.name } catch (e) { const root = result.data && result.data.value; if (root && root.name && typeof root.name.value === 'string') blockName = root.name.value }
    return { block: { name: blockName }, end: off + consumed }
  } catch (e) { return null }
}

function sendMsg (p, t) { sendMessage(p, t) }

function instantFlight(player, authParams, dest, rid, options = {}) {
  if (!dest) return true

  let currentX = authParams.position.x
  let currentY = authParams.position.y
  let currentZ = authParams.position.z
  let lastTickValue = typeof authParams.tick === 'bigint' ? Number(authParams.tick) : (Number(authParams.tick) || 0)
  let isFlying = true

  const arriveDist = options.arriveDistance !== undefined ? options.arriveDistance : ARRIVE_DISTANCE
  const stepSize = options.stepSize !== undefined ? options.stepSize : MAX_PACKET_STEP
  const ticksPerStep = options.ticksPerStep !== undefined ? options.ticksPerStep : TICKS_PER_STEP
  const keepTick = options.keepTick === true
  const tickZero = options.tickZero === true
  const onGround = options.onGround === true

  while (isFlying) {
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
        delta: authParams.delta ? { x: 0, y: 0, z: 0 } : undefined
      }
      player.upstream.queue('player_auth_input', subPacket)
    }
  }

  authParams.position.x = currentX
  authParams.position.y = currentY
  authParams.position.z = currentZ
  
  if (tickZero) authParams.tick = 0n
  else if (!keepTick) authParams.tick = BigInt(lastTickValue)
  
  if (authParams.delta) {
    authParams.delta.x = 0
    authParams.delta.y = 0
    authParams.delta.z = 0
  }

  player.queue('move_player', {
    runtime_id: Number(rid),
    position: { x: currentX, y: currentY, z: currentZ },
    pitch: authParams.pitch || 0,
    yaw: authParams.yaw || 0,
    head_yaw: authParams.yaw || 0,
    mode: 'teleport',
    on_ground: onGround,
    ridden_runtime_id: 0,
    teleport: { cause: 'unknown', source_entity_type: 0 },
    tick: 0
  })

  return true
}

module.exports = {
  name: 'BlockTp',
  description: 'Teleports to a selected block type from chunk data',
  onPlayer(player) {
    player._blockTpTarget = null
    player._blockTpPendingDest = null
    player._blockTpRId = 0

    player.on('clientbound', (data) => {
      if (data.name === 'start_game' && data.params) {
        player._blockTpRId = data.params.runtime_entity_id
      }
      if (data.name === 'level_chunk' && data.params && player._blockTpTarget) {
        const p = data.params
        if (p.payload && p.payload.length > 10) {
          const found = findBlocksInChunk(p, player._blockTpTarget)
          if (found.length > 0) {
            const f = found[0]
            const nameSaved = player._blockTpTarget
            player._blockTpTarget = null
            player._blockTpPendingDest = { x: f.x + 0.5, y: f.y + 1.5, z: f.z + 0.5 }
            sendMsg(player, theme.line('BlockTp', `found ${nameSaved} — teleporting...`))
          }
        }
      }
    })

    player.on('serverbound', (data) => {
      if (data.name === 'player_auth_input' && player._blockTpPendingDest) {
        instantFlight(player, data.params, player._blockTpPendingDest, player._blockTpRId || 0)
        player._blockTpPendingDest = null
      }
    })
  },
  onEnable() {
    registerCommand('blocktp', 'Teleport to a block', (player, args) => {
      if (!args[0]) return
      if (args[0].toLowerCase() === 'off') {
        player._blockTpTarget = null
        player._blockTpPendingDest = null
        sendMsg(player, theme.toggle('BlockTp', false))
      } else {
        player._blockTpTarget = args[0]
        player._blockTpPendingDest = null
        sendMsg(player, theme.line('BlockTp', `scanning for §f${args[0]}`))
      }
    }, {
      block: {
        type: 'enum',
        values: enumValues,
        optional: false
      }
    })
  }
}