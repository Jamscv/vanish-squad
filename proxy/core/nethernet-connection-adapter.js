'use strict'

// Adapts a verified NetherNet data channel to bedrock-protocol's connection
// shape. Authentication is deliberately required before exposing packets.
class NetherNetConnectionAdapter {
  constructor (connection, address) {
    if (!connection || typeof connection.send !== 'function' || typeof connection.provesKey !== 'function') {
      throw new TypeError('A NetherNet connection with identity proof is required')
    }
    this.connection = connection
    this.address = address
    this.connected = true
    this.authorized = false

    connection.on('message', message => {
      if (!this.connected) return
      if (this.authorized) this.onEncapsulated?.(Buffer.from(message), this.address)
      else this.onLoginPacket?.(Buffer.from(message), this.address)
    })

    connection.once('close', reason => this.close(reason))
  }

  async authorize (loginPublicKey) {
    if (!this.connected || typeof loginPublicKey !== 'string' || !loginPublicKey ||
        !await this.connection.provesKey(loginPublicKey)) {
      throw new Error('NetherNet identity does not match the verified login key')
    }
    this.authorized = true
  }

  sendReliable (message) {
    if (!this.connected) throw new Error('NetherNet connection is closed')
    return this.connection.send(message)
  }

  close (reason) {
    if (!this.connected) return
    this.connected = false
    this.connection.close(reason)
    this.onClose?.(this.address, reason)
  }
}

module.exports = { NetherNetConnectionAdapter }
