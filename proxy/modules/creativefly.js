'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageCreativeFly } = require('../core/command-enums')
const { sendFlyAbilities } = require('./fly')
const { bindAuthPipeline } = require('../core/auth-pipeline.cjs')

const DOUBLE_TAP_MS = 400

function sendAbilities (player, flying) {
  const rid = player._runtimeId
  if (!rid) return
  const speed = Math.max(0.5, Math.min(10, Number(player._cflySpeed) || 2))
  player._flyHSpeed = speed
  player._flyVSpeed = speed
  sendFlyAbilities(player, flying)
}

function stopFly (player) {
  player._cflyFlying = false
  player._flyFlying = !!player._flyEnabled
  sendAbilities(player, !!player._flyEnabled)
  sendMessage(player, theme.toggle('CreativeFly', false))
}

module.exports = {
  name: 'CreativeFly',
  description: 'Double-tap jump creative flight with server-auth stabilization.',
  category: 'Movement',
  onPlayer (player) {
    bindAuthPipeline(player)
    if (player._cflyBound) return
    player._cflyBound = true
    if (player._cflyEnabled === undefined) player._cflyEnabled = false
    if (player._cflySpeed === undefined) player._cflySpeed = 2
    player._cflyFlying = false
    player._cflyLastJump = 0
    player._cflyWasJumping = false

    player.on('clientbound', (data) => {
      if (data.name === 'respawn' && player._cflyFlying) stopFly(player)
      if (data.name === 'change_dimension' && player._cflyFlying) stopFly(player)
    })

    player.on('serverbound', (data) => {
      if (!player._cflyEnabled) return
      if (data.name !== 'player_auth_input' || !data.params || !player._runtimeId) return
      const flags = data.params.input_data
      if (!flags || typeof flags !== 'object') return
      const jumping = !!(flags.jumping || flags.want_up || flags.jump_current_raw)
      if (jumping && !player._cflyWasJumping) {
        const now = Date.now()
        if (now - player._cflyLastJump < DOUBLE_TAP_MS) {
          player._cflyFlying = !player._cflyFlying
          player._flyFlying = player._cflyFlying || !!player._flyEnabled
          sendAbilities(player, player._cflyFlying)
          sendMessage(player, theme.toggle('CreativeFly', player._cflyFlying))
          player._cflyLastJump = 0
        } else {
          player._cflyLastJump = now
        }
      }
      player._cflyWasJumping = jumping
    })
  },
  onEnable () {
    registerCommand('creativefly', 'Double-tap jump smooth creative fly', (player, args) => {
      const arg = (args[0] || '').toLowerCase()
      if (arg === 'on') {
        player._cflyEnabled = true
        player._cflyFlying = false
        sendAbilities(player, true)
        sendMessage(player, theme.toggle('CreativeFly', true))
      } else if (arg === 'off') {
        player._cflyEnabled = false
        if (player._cflyFlying) {
          player._cflyFlying = false
          player._flyFlying = !!player._flyEnabled
          sendAbilities(player, !!player._flyEnabled)
        }
        sendMessage(player, theme.toggle('CreativeFly', false))
      } else if (arg === 'speed') {
        const val = parseFloat(args[1])
        if (isNaN(val) || val <= 0 || val > 10) {
          sendMessage(player, theme.error('creativefly speed <1-10>'))
          return
        }
        player._cflySpeed = val
        if (player._cflyFlying) sendAbilities(player, true)
        sendMessage(player, theme.line('CreativeFly', `Speed ${val}`))
      } else {
        player._cflyEnabled = !player._cflyEnabled
        sendMessage(player, theme.toggle('CreativeFly', player._cflyEnabled))
      }
    }, usageCreativeFly())
  }
}