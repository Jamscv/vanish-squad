'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')

module.exports = {
  name: 'Aimbot',
  description: 'Automatically aim at the nearest player',

  onPlayer (player, relay) {
    if (player._aimbotEnabled === undefined) player._aimbotEnabled = false
    if (player._aimbotRange === undefined) player._aimbotRange = 8
    if (player._aimbotSmooth === undefined) player._aimbotSmooth = 10

    player.on('clientbound', (data) => {
      if (data.name === 'start_game' && data.params) player._aimbotRid = data.params.runtime_entity_id
    })

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params?.position) return
      if (!player._aimbotEnabled) return

      const params = data.params
      const entities = player._kaEntities
      if (!entities || entities.size === 0) return

      let closest = null
      let closestDist = player._aimbotRange

      for (const [rid, ent] of entities) {
        if (rid === player._aimbotRid) continue
        if (ent.type && ent.type !== 'player') continue
        if (player._friends && player._friends.has(ent.name)) continue

        const dx = ent.x - params.position.x
        const dy = ent.y - (params.position.y + 1.62)
        const dz = ent.z - params.position.z
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)

        if (dist <= closestDist) {
          closest = { x: ent.x, y: ent.y, z: ent.z }
          closestDist = dist
        }
      }

      if (!closest) return

      const eyeY = params.position.y + 1.62
      const dx = closest.x - params.position.x
      const dy = closest.y - eyeY
      const dz = closest.z - params.position.z
      const hDist = Math.sqrt(dx * dx + dz * dz)

      let targetYaw = Math.atan2(-dx, dz) * 180 / Math.PI
      let targetPitch = Math.atan2(-dy, hDist) * 180 / Math.PI

      let currentYaw = params.yaw || 0
      let currentPitch = params.pitch || 0

      let diffYaw = targetYaw - currentYaw
      while (diffYaw < -180) diffYaw += 360
      while (diffYaw > 180) diffYaw -= 360

      let diffPitch = targetPitch - currentPitch

      const step = player._aimbotSmooth
      if (Math.abs(diffYaw) > step) targetYaw = currentYaw + Math.sign(diffYaw) * step
      if (Math.abs(diffPitch) > step) targetPitch = currentPitch + Math.sign(diffPitch) * step

      params.yaw = targetYaw
      params.head_yaw = targetYaw
      params.pitch = targetPitch
    })
  },

  onEnable (relay) {
    registerCommand('aimbot', 'Automatically aim at the nearest player.', (player, args) => {
      const action = (args[0] || '').toLowerCase()
      const val = parseFloat(args[1])

      if (!action) {
        player._aimbotEnabled = !player._aimbotEnabled
        sendMsg(player, theme.toggle('Aimbot', player._aimbotEnabled))
      } else if (action === 'range' && !isNaN(val)) {
        player._aimbotRange = val
        sendMsg(player, theme.line('Aimbot', `range set to §f${val}`))
      } else if (action === 'smooth' && !isNaN(val)) {
        player._aimbotSmooth = val
        sendMsg(player, theme.line('Aimbot', `smoothness set to §f${val}`))
      } else {
        sendMsg(player, theme.line('Aimbot', '.aimbot [range/smooth] <value>'))
      }
    }, {
      action: {
        type: 'enum',
        enumName: 'AimbotAction',
        values: ['range', 'smooth'],
        optional: true
      },
      value: {
        type: 'float',
        optional: true
      }
    })
  }
}

function sendMsg(p, t) {
  sendMessage(p, t)
}