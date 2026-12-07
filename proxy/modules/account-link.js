'use strict'

const { verifiedXuid } = require('../core/account-link')

function refreshIdentity (player) {
  const xuid = verifiedXuid(player)
  player._accountLinkXuid = xuid
  player._accountLinkVerified = xuid !== null
  return xuid
}

module.exports = {
  name: 'AccountLink',
  description: 'Microsoft/Xbox account identity verified by XUID.',
  category: 'Security',
  refreshIdentity,
  onPlayer (player) {
    if (player._accountLinkBound) return
    player._accountLinkBound = true
    const refresh = () => refreshIdentity(player)
    player.on('login', refresh)
    player.on('join', refresh)
    player.once('close', () => {
      player._accountLinkVerified = false
      player._accountLinkXuid = null
    })
    refresh()
  }
}
