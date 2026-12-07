'use strict'

function packetReason (packet) {
  const value = packet?.message ?? packet?.reason ?? packet?.filtered_message
  if (typeof value === 'string') return value.trim().slice(0, 300) || 'Motivo vacío'
  if (value == null) return 'Motivo no incluido'
  try { return JSON.stringify(value).slice(0, 300) } catch (_) { return String(value).slice(0, 300) }
}

function attachUpstreamDiagnostics (upstream, { playerName = 'jugador', log = () => {} } = {}) {
  if (!upstream || typeof upstream.on !== 'function') return () => {}

  let disconnectPacketSeen = false
  const onDisconnect = packet => {
    if (disconnectPacketSeen) return
    disconnectPacketSeen = true
    log('warn', `El servidor destino desconectó a ${playerName}: ${packetReason(packet)}`)
  }
  const onError = error => {
    log('error', `Error en conexión upstream de ${playerName}: ${String(error?.message || error).slice(0, 300)}`)
  }
  const onClose = () => {
    if (!disconnectPacketSeen) {
      log('warn', `El transporte upstream de ${playerName} se cerró sin paquete disconnect del servidor`)
    }
  }

  // bedrock-protocol emits `disconnect` and `kick` on the upstream Client,
  // before RelayPlayer can see a clientbound packet. Avoid duplicate logs
  // because a disconnect packet may also pass through RelayPlayer.
  upstream.on('disconnect', onDisconnect)
  upstream.on('kick', onDisconnect)
  upstream.on('error', onError)
  upstream.once('close', onClose)

  return () => {
    upstream.removeListener('disconnect', onDisconnect)
    upstream.removeListener('kick', onDisconnect)
    upstream.removeListener('error', onError)
    upstream.removeListener('close', onClose)
  }
}

module.exports = { packetReason, attachUpstreamDiagnostics }
