'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { instantFlight } = require('../core/instant-tp')
const { triggerModuleTpPulse } = require('../core/mod-status')

module.exports = {
  name: 'teleport',
  description: 'tp',

  onEnable () {
    registerCommand('tp', 'teleports to coordinates', (player, args) => {
      if (!args[0] || !args[1] || !args[2]) {
        sendMessage(player, theme.error('Usage: ?tp <x> <y> <z>'))
        return
      }

      const x = parseFloat(args[0])
      const y = parseFloat(args[1])
      const z = parseFloat(args[2])

      if (isNaN(x) || isNaN(y) || isNaN(z)) {
        sendMessage(player, theme.error('Invalid coordinates'))
        return
      }

      const rid = player._runtimeId || player._kaRid || player._killauraRid
      if (rid == null) {
        sendMessage(player, theme.error('Runtime ID not found'))
        return
      }

      const baseAuth = player._kaLastAuth || {
        position: player._kaPos ? { ...player._kaPos } : { x: 0, y: 0, z: 0 },
        tick: 0n,
        pitch: player._kaRot?.pitch || 0,
        yaw: player._kaRot?.yaw || 0
      }

      const dest = { x, y, z }
      const success = instantFlight(player, baseAuth, dest, rid, {
        onGround: true,
        tickZero: false
      })

      if (success) {
        if (player._kaLastAuth) {
          player._kaLastAuth.position = { ...dest }
        }
        if (player._kaPos) {
          player._kaPos.x = x
          player._kaPos.y = y
          player._kaPos.z = z
        }
        triggerModuleTpPulse(player, 'teleport', `${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}`)
        sendMessage(player, theme.line('Teleport', `-> ${x} ${y} ${z}`))
      }
    }, {
      x: {
        type: 'float',
        optional: false
      },
      y: {
        type: 'float',
        optional: false
      },
      z: {
        type: 'float',
        optional: false
      }
    })
  },

  onPlayer (player) {}
}