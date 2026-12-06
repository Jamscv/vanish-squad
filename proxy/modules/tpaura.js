'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')

module.exports = {
  name: 'TPAura',
  description: 'Extended blink-reach combat aura linked with KillAura Modo Bestia.',
  category: 'Combat',
  onPlayer (player) {
    if (player._tpauraEnabled === undefined) player._tpauraEnabled = false
  },
  onEnable () {
    registerCommand('tpaura', 'Toggle blink TP-Aura (.tpaura on/off/range <n>)', (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      if (cmd === 'on' || cmd === 'off') {
        player._tpauraEnabled = cmd === 'on'
        if (player._tpauraEnabled) player._kaEnabled = true
        return sendMessage(player, theme.toggle('TPAura', player._tpauraEnabled))
      }
      if (cmd === 'range') {
        const r = Math.max(4, Math.min(28, parseFloat(args[1]) || 12))
        player._kaBeastRange = r
        player._kaRange = Math.max(player._kaRange || 6, r)
        return sendMessage(player, theme.line('TPAura', `Range §f${r}`))
      }
      player._tpauraEnabled = !player._tpauraEnabled
      if (player._tpauraEnabled) player._kaEnabled = true
      sendMessage(player, theme.toggle('TPAura', player._tpauraEnabled))
    }, {
      action: { type: 'enum', enumName: 'TPAuraAction', values: ['on', 'off', 'range'], optional: true },
      value: { type: 'string', optional: true }
    })
  }
}