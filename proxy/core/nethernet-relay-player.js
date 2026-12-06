'use strict'

const { parseLoginEnvelope } = require('bedrock-protocol/src/auth/loginEnvelope')
const { LoginPhase } = require('bedrock-protocol/src/auth/loginState')
const { ClientStatus } = require('bedrock-protocol/src/connection')

// NetherNet protects the data channel with DTLS. Its login proves the same
// P-384 key that signed the channel's DTLS certificate fingerprint; there is
// no RakNet server_to_client_handshake packet on this transport.
function netherNetRelayPlayer (RelayPlayer) {
  return class NetherNetRelayPlayer extends RelayPlayer {
    constructor (server, connection) {
      super(server, connection)
      this.batchHeader = null
    }

    async onLogin (packet) {
      try {
        this.loginState.transition(LoginPhase.VerifyingLogin)
        const envelope = parseLoginEnvelope(packet)
        this.emit('loggingIn', packet.data)
        if (!this.handleClientProtocolVersion(envelope.protocolVersion)) {
          this.loginState.reject()
          return
        }
        const verified = await this.verifyLogin(envelope)
        this.loginState.require(LoginPhase.VerifyingLogin)
        if (!verified.authentication?.authenticated || !verified.identity?.XUID || verified.identity.XUID === '0') {
          throw new Error('NetherNet requires an authenticated Xbox identity')
        }
        await this.connection.authorize(verified.clientPublicKeyBase64)
        this.loginState.require(LoginPhase.VerifyingLogin)
        this.authentication = verified.authentication
        this.userData = verified.identity
        this.skinData = verified.clientData
        this.profile = {
          name: verified.identity.displayName,
          uuid: verified.identity.identity,
          xuid: verified.identity.XUID
        }
        this.version = envelope.protocolVersion
        this.loginState.transition(LoginPhase.AwaitingClientHandshake)
        this.loginState.transition(LoginPhase.Complete)
        this.status = ClientStatus.Initializing
        this.write('play_status', { status: 'login_success' })
        this.emit('login', { user: verified.identity, authentication: verified.authentication })
        this.emit('join')
      } catch (error) {
        this.rejectLogin(error)
      }
    }
  }
}

module.exports = { netherNetRelayPlayer }
