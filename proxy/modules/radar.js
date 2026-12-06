'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')

module.exports = {
  name: 'Radar',
  description: 'Track player and entity activity',

  onPlayer (player, relay) {
    player._radarEnabled = false
    player._radarShowMobs = false
    player._radarCache = new Map()
    if (!player._trackedEntities) player._trackedEntities = new Map()

    player.on('clientbound', (data, des) => {
      if (!player._radarEnabled) return

      if (data.name === 'add_player' || data.name === 'add_entity' || data.name === 'add_actor') {
        const params = data.params
        const id = params.runtime_id || params.runtime_entity_id
        const name = params.username || params.entity_type || 'unknown'
        const isPlayer = data.name === 'add_player'
        
        if (!isPlayer && !player._radarShowMobs) return
        
        const pos = params.position
        if (pos) {
          player._trackedEntities.set(String(id), { name, type: isPlayer ? 'player' : 'mob' })
          sendMsg(player, theme.line('Radar', `+ ${name} @ §f${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}`))
        }
      }

      if (data.name === 'move_entity' || data.name === 'move_player') {
        const id = data.params.runtime_id || data.params.runtime_entity_id
        const ent = player._trackedEntities.get(String(id))
        if (ent) {
          if (ent.type === 'mob' && !player._radarShowMobs) return
          const pos = data.params.position
          const key = String(id)
          const last = player._radarCache.get(key)
          if (!last || Math.abs(last.x - pos.x) > 5 || Math.abs(last.y - pos.y) > 5 || Math.abs(last.z - pos.z) > 5) {
            player._radarCache.set(key, { x: pos.x, y: pos.y, z: pos.z })
            sendMsg(player, theme.line('Radar', `→ ${ent.name} @ §f${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}`))
          }
        }
      }
    })
  },

  onEnable (relay) {
    registerCommand('radar', 'tracks entities.', (player, args) => {
      const action = args[0]
      if (action === 'mobs') {
        player._radarShowMobs = !player._radarShowMobs
        sendMsg(player, theme.toggle('Radar Mobs', player._radarShowMobs))
      } else {
        player._radarEnabled = !player._radarEnabled
        sendMsg(player, theme.toggle('Radar', player._radarEnabled))
      }
    }, {
      action: {
        type: 'enum',
        enumName: 'RadarAction',
        values: ['mobs'],
        optional: true
      }
    })
  }
}

function sendMsg (p, t) {
  sendMessage(p, t)
}