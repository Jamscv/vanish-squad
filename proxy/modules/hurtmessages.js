'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')

module.exports = {
  name: 'HurtMessages',
  description: 'Displays a message when other entities take damage',

  onPlayer (player) {
    if (player._hurtMessagesEnabled === undefined) player._hurtMessagesEnabled = false

    player.on('clientbound', (data) => {
      if (!player._hurtMessagesEnabled || data.name !== 'set_entity_data') return

      const entityId = data.params.runtime_entity_id
      if (entityId === player.entityId) return

      const metadata = data.params.metadata
      if (metadata && metadata.some(meta => meta.key === 11 && meta.value > 0)) {
        sendMessage(player, theme.line('HurtMessages', `entity ${entityId} took damage`))
      }
    })
  },

  onEnable () {
    registerCommand('hurtmessages', 'hurt notifications', (player, args) => {
      const arg = (args[0] || '').toLowerCase()
      if (arg === 'on') {
        player._hurtMessagesEnabled = true
        sendMessage(player, theme.toggle('HurtMessages', true))
      } else if (arg === 'off') {
        player._hurtMessagesEnabled = false
        sendMessage(player, theme.toggle('HurtMessages', false))
      } else {
        sendMessage(player, theme.line('HurtMessages', `is ${theme.status(player._hurtMessagesEnabled)}`))
      }
    }, {
      action: {
        type: 'enum',
        enumName: 'HurtMessagesAction',
        values: ['on', 'off'],
        optional: false
      }
    })
  }
}