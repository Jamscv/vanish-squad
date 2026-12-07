'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { verifiedXuid, hasVerifiedAccount } = require('./account-link')
const chatCommands = require('../modules/chat-commands')
const accountLink = require('../modules/account-link')

test('AccountLink trusts only authenticated Microsoft identity with matching XUID', () => {
  const player = {
    authentication: { authenticated: true },
    profile: { xuid: '2535462584052056' },
    userData: { XUID: '2535462584052056' }
  }
  assert.equal(verifiedXuid(player), '2535462584052056')
  assert.equal(hasVerifiedAccount(player), true)
  assert.equal(verifiedXuid({ ...player, profile: { xuid: '' } }), '2535462584052056')
})

test('AccountLink rejects offline, missing, zero, malformed, and mismatched identities', () => {
  for (const player of [
    { profile: { xuid: '2535462584052056' } },
    { authentication: { authenticated: false }, profile: { xuid: '2535462584052056' } },
    { authentication: { authenticated: true }, profile: { xuid: '0' } },
    { authentication: { authenticated: true }, profile: { xuid: 'bad-xuid' } },
    { authentication: { authenticated: true }, profile: { xuid: '2535462584052056' }, userData: { XUID: '1' } }
  ]) {
    assert.equal(hasVerifiedAccount(player), false)
  }
})

test('module commands accept a verified Microsoft account and reject an unverified one', () => {
  let executions = 0
  chatCommands.registerCommand('accountlinktest', 'test identity gate', () => { executions++ })
  assert.throws(() => chatCommands.executeCommand({ profile: { name: 'guest' } }, 'accountlinktest'), /XUID verificado/)
  assert.equal(executions, 0)
  assert.equal(chatCommands.executeCommand({
    authentication: { authenticated: true },
    profile: { xuid: '2535462584052056' },
    userData: { XUID: '2535462584052056' }
  }, 'accountlinktest'), true)
  assert.equal(executions, 1)
})

test('AccountLink refreshes after Microsoft login and clears on disconnect', () => {
  const player = new EventEmitter()
  accountLink.onPlayer(player)
  player.authentication = { authenticated: true }
  player.profile = { xuid: '2535462584052056' }
  player.userData = { XUID: '2535462584052056' }
  player.emit('join')
  assert.equal(player._accountLinkVerified, true)
  assert.equal(player._accountLinkXuid, '2535462584052056')
  player.emit('close')
  assert.equal(player._accountLinkVerified, false)
  assert.equal(player._accountLinkXuid, null)
})
