'use strict'

const { join } = require('node:path')
const { NetherNetConnectionAdapter } = require('./nethernet-connection-adapter')
const { netherNetRelayPlayer } = require('./nethernet-relay-player')

async function startNetherNetRelay (relay, { host, port, udpPort, version, identityFile, log = () => {} }) {
  const {
    HttpSignaling, NetherNetServer, NetherNetIdentity, PortAllocator,
    joinStatusJson, loadNativeDriver
  } = await import('@jsprismarine/nethernet')

  const driver = await loadNativeDriver({ log: line => log(`WebRTC: ${line.text}`) })
  const server = new NetherNetServer({
    driver,
    host,
    ports: new PortAllocator({ start: udpPort, end: udpPort })
  })
  const identity = NetherNetIdentity.loadOrCreate(identityFile || join(process.cwd(), 'nethernet-identity.pem'))

  const signaling = new HttpSignaling({
    answerer: server,
    status: () => joinStatusJson({
      motd: String(relay.options.motd?.motd || 'Vanish Proxy'),
      levelName: String(relay.options.motd?.levelName || 'Vanish Proxy'),
      protocol: relay.options.protocolVersion,
      version,
      playerCount: relay.clientCount,
      maxPlayers: relay.options.maxPlayers,
      gameType: 0
    }),
    sign: answer => identity.sign(answer),
    logger: { debug: log, info: log, warn: log, error: error => log(String(error)) }
  })

  const NetherPlayer = netherNetRelayPlayer(relay.RelayPlayer)
  const players = new Map()

  server.on('openConnection', connection => {
    const remote = connection.peer.remoteAddress?.()
    const label = `${remote?.address || 'unknown'}/${remote?.port || 0}`
    const address = new String(label) // bedrock-protocol also uses address.hash as a map key
    address.hash = `nethernet:${connection.id}`

    const adapter = new NetherNetConnectionAdapter(connection, address)
    const previous = relay.RelayPlayer
    relay.RelayPlayer = NetherPlayer
    try { relay.onOpenConnection(adapter) } finally { relay.RelayPlayer = previous }

    const player = relay.clients[address]
    if (!player) {
      adapter.close('Relay rejected connection')
      return
    }
    players.set(connection.id, player)
    adapter.onLoginPacket = bytes => relay.onEncapsulated(bytes, address)
    adapter.onEncapsulated = bytes => relay.onEncapsulated(bytes, address)
    adapter.onClose = () => {
      players.delete(connection.id)
      player.close('NetherNet closed')
    }
    log(`NetherNet DTLS data channel opened: ${label}`)
  })

  try {
    await signaling.listen(port, host)
    log(`NetherNet HTTP signaling listening on TCP ${port}; WebRTC UDP ${udpPort}`)
  } catch (error) {
    signaling.close()
    server.close('Startup failed')
    throw error
  }

  return {
    close () {
      signaling.close()
      server.close('Relay stopped')
      for (const player of players.values()) player.close('Relay stopped')
      players.clear()
    }
  }
}

module.exports = { startNetherNetRelay }
