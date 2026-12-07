'use strict'

const STATUS = ['disconnected', 'connecting', 'authenticating', 'initializing', 'initialized']

function errorText (error) {
  return String(error?.message || error || 'unknown error').replace(/[\r\n]+/g, ' ').slice(0, 240)
}

function packetSize (packet) {
  return Buffer.isBuffer(packet) || packet instanceof Uint8Array ? packet.byteLength : 0
}

function packetId (packet) {
  if (!packetSize(packet)) return 'unknown'
  return `0x${Buffer.from(packet)[0].toString(16).padStart(2, '0')}`
}

function packetStage (player) {
  const status = Number(player?.status)
  const statusName = STATUS[status] || `status-${String(player?.status ?? 'unknown')}`
  return `${player?.startRelaying ? 'relay' : 'handshake'}/${statusName}`
}

function safeLog (log, level, message) {
  try { log?.(level, message) } catch (_) {}
}

function tracePacket (player, log, level, message, name) {
  const count = Number(player._vanishPacketTraceCount || 0)
  if (count < 128 || level === 'error' || name === 'crafting_data' || name === 'disconnect') {
    player._vanishPacketTraceCount = count + 1
    safeLog(log, level, message)
  }
}

function withParseTrace (player, direction, packet, log, action) {
  const parser = player.server?.deserializer
  if (!parser || typeof parser.parsePacketBuffer !== 'function') return action()

  const originalParse = parser.parsePacketBuffer
  const originalDump = parser.dumpFailedBuffer
  const size = packetSize(packet)
  const stage = packetStage(player)
  const context = { direction, packet, size, stage, name: null }

  parser.parsePacketBuffer = function (input, ...args) {
    if (input !== packet) return originalParse.call(this, input, ...args)
    try {
      const decoded = originalParse.call(this, input, ...args)
      context.name = decoded?.data?.name || 'unknown'
      tracePacket(player, log, 'info', `[PacketTrace] ${direction} name=${context.name} bytes=${size} stage=${stage}`, context.name)
      return decoded
    } catch (error) {
      tracePacket(player, log, 'error', `[PacketTrace] ${direction} name=unparsed id=${packetId(packet)} bytes=${size} stage=${stage} parse=${errorText(error)}`, 'unparsed')
      throw error
    }
  }

  // bedrock-protocol's default parse-error dump prints packet bytes. Keep the
  // exception and normal disconnect path, but log metadata only for this frame.
  if (typeof originalDump === 'function') {
    parser.dumpFailedBuffer = function (input, prefix) {
      if (input === packet) {
        tracePacket(player, log, 'error', `[PacketTrace] ${direction} name=unparsed id=${packetId(packet)} bytes=${size} stage=${stage} deserialization failed`, 'unparsed')
        return
      }
      return originalDump.call(this, input, prefix)
    }
  }

  player._vanishPacketContext = context
  try {
    return action()
  } finally {
    player._vanishPacketContext = null
    parser.parsePacketBuffer = originalParse
    if (typeof originalDump === 'function') parser.dumpFailedBuffer = originalDump
  }
}

function instrumentRelayPlayer (BaseRelayPlayer, { log = () => {}, tracePackets = false } = {}) {
  return class DiagnosticRelayPlayer extends BaseRelayPlayer {
    readPacket (packet) {
      if (!tracePackets) return super.readPacket(packet)
      return withParseTrace(this, 'client->relay', packet, log, () => super.readPacket(packet))
    }

    readUpstream (packet) {
      if (tracePackets) return withParseTrace(this, 'server->relay', packet, log, () => super.readUpstream(packet))

      const parser = this.server?.deserializer
      const originalDump = parser?.dumpFailedBuffer
      const context = { direction: 'server->relay', packet, size: packetSize(packet), stage: packetStage(this) }
      this._vanishPacketContext = context
      if (typeof originalDump === 'function') {
        parser.dumpFailedBuffer = function (input, prefix) {
          if (input === packet) return
          return originalDump.call(this, input, prefix)
        }
      }
      try {
        return super.readUpstream(packet)
      } finally {
        this._vanishPacketContext = null
        if (typeof originalDump === 'function') parser.dumpFailedBuffer = originalDump
      }
    }

    queue (name, params) {
      const context = this._vanishPacketContext
      if (name === 'crafting_data' && context?.direction === 'server->relay') {
        if (tracePackets) safeLog(log, 'info', `[PacketTrace] relay->client name=crafting_data bytes=${context.size} stage=${context.stage} forwarding=original-frame`)
        // Crafting recipes are opaque to the modules; keep their exact schema
        // bytes while Connection.sendBuffer still applies client framing,
        // batching, compression, and encryption.
        return this.sendBuffer(context.packet)
      }
      try {
        return super.queue(name, params)
      } catch (error) {
        const direction = context?.direction === 'server->relay' ? 'relay->client' : 'client->server'
        if (tracePackets) safeLog(log, 'error', `[PacketTrace] ${direction} name=${name} bytes=${context?.size ?? 'unknown'} stage=${context?.stage || packetStage(this)} serialize=${errorText(error)}`)
        throw error
      }
    }
  }
}

function instrumentUpstreamQueue (upstream, { log = () => {}, tracePackets = false } = {}) {
  if (!upstream || upstream._vanishQueueTraced) return
  upstream._vanishQueueTraced = true
  for (const method of ['queue', 'write']) {
    const original = upstream[method]
    if (typeof original !== 'function') continue
    upstream[method] = function (name, params, ...rest) {
      try {
        return original.call(this, name, params, ...rest)
      } catch (error) {
        if (tracePackets) safeLog(log, 'error', `[PacketTrace] relay->server name=${String(name || 'unknown')} bytes=unknown stage=${packetStage(this)} serialize=${errorText(error)}`)
        throw error
      }
    }
  }
}

module.exports = { packetSize, packetStage, instrumentRelayPlayer, instrumentUpstreamQueue }
