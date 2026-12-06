'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageSurfaceTp } = require('../core/command-enums')
const { instantFlight } = require('../core/instant-tp')

const DEFAULT_Y = 90
const ARRIVE_DIST = 1.5

module.exports = {
  name: 'SurfaceTp',
  description: 'Instant TP to surface Y level',

  onPlayer (player, relay) {
    if (player._surfaceTpY === undefined) player._surfaceTpY = DEFAULT_Y
    player._surfaceTpRid = null
    player._surfaceTpPos = null
    player._surfaceTpPhase = 'idle'
    player._surfaceTpTarget = null

    player.on('clientbound', (data, des) => {
      if (data.name === 'start_game' && data.params) {
        player._surfaceTpRid = data.params.runtime_entity_id
      }
      if (data.name === 'change_dimension' || data.name === 'transfer') {
        player._surfaceTpPhase = 'idle'
        player._surfaceTpTarget = null
      }
      if (player._surfaceTpPhase === 'flying') {
        if (data.name === 'move_player' || data.name === 'correct_player_movement') {
          if (data.name === 'move_player' && data.params?.position && player._surfaceTpPos) {
            const p = data.params.position
            if (Math.abs(p.x - player._surfaceTpPos.x) > 200 ||
                Math.abs(p.y - player._surfaceTpPos.y) > 200 ||
                Math.abs(p.z - player._surfaceTpPos.z) > 200) {
              player._surfaceTpPhase = 'idle'
              player._surfaceTpTarget = null
              return
            }
          }
          des.canceled = true
        }
      }
    })

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params?.position) return
      player._surfaceTpPos = data.params.position
      if (player._surfaceTpPhase !== 'flying' || !player._surfaceTpTarget || !player._surfaceTpRid) return

      const arrived = instantFlight(player, data.params, player._surfaceTpTarget, player._surfaceTpRid,
        { arriveDistance: ARRIVE_DIST, keepTick: true })
      if (arrived) {
        player._surfaceTpPhase = 'idle'
        player._surfaceTpTarget = null
      }
    })
  },

  onEnable (relay) {
    registerCommand('surfacetp', 'A cheat that teleports straight up to surface Y', (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      if (cmd === 'set') {
        const n = parseFloat(args[1])
        if (isNaN(n) || n < -64 || n > 320) {
          sendMessage(player, theme.error('surfacetp set <y>  (y must be -64..320)'))
          return
        }
        player._surfaceTpY = n
        sendMessage(player, theme.line('SurfaceTp', `default Y set to ${n}`))
        return
      }

      let targetY = player._surfaceTpY
      if (cmd) {
        const n = parseFloat(cmd)
        if (!isNaN(n)) {
          if (n < -64 || n > 320) {
            sendMessage(player, theme.error('y must be -64..320'))
            return
          }
          targetY = n
        }
      }

      const pos = player._surfaceTpPos
      if (!pos || !player._surfaceTpRid) {
        sendMessage(player, theme.error('SurfaceTp: not ready (no position yet)'))
        return
      }
      player._surfaceTpTarget = { x: pos.x, y: targetY, z: pos.z }
      player._surfaceTpPhase = 'flying'
      sendMessage(player, theme.line('SurfaceTp', `-> ${Math.round(pos.x)}, ${targetY}, ${Math.round(pos.z)}`))
    }, usageSurfaceTp())
  }
}