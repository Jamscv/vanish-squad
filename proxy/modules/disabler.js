'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { patchAuthForItemUse } = require('../core/noslow-auth')
const { bindAuthPipeline } = require('../core/auth-pipeline.cjs')

const VALID_MODES = ['lifeboat', 'sml', 'sm']

function syncDisablerFlags (player, enabled, mode) {
  player._disablerEnabled = !!enabled
  player._lifeboatModeEnabled = !!enabled
  if (mode && VALID_MODES.includes(mode)) {
    player._disablerMode = mode
  }
}

module.exports = {
  name: 'Disabler',
  description: 'Lifeboat/Paradox/SM anti-cheat disabler + NoSlow auth sanitizer',
  category: 'Network',
  onPlayer (player) {
    bindAuthPipeline(player)
    if (player._disablerBound) return
    player._disablerBound = true
    if (player._disablerEnabled === undefined) player._disablerEnabled = false
    if (!player._disablerMode) player._disablerMode = 'lifeboat'
    player._lifeboatModeEnabled = !!player._disablerEnabled

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params) return
      const active = !!(player._disablerEnabled || player._lifeboatModeEnabled)
      if (!active) return
      player._disablerEnabled = true
      player._lifeboatModeEnabled = true

      const p = data.params
      const mode = VALID_MODES.includes(player._disablerMode) ? player._disablerMode : 'lifeboat'
      if (!p.input_data || typeof p.input_data !== 'object') p.input_data = {}

      // NoSlow restoration when eating/blocking/using item
      patchAuthForItemUse(player, p)

      if (mode === 'sm') {
        p.tick = 0n
        player._proxyTick = 0n
        return
      }

      // Lifeboat / SML oscillation + jump flag desync
      const tickVal = BigInt(p.tick || player._proxyTick || 0n)
      const phase = Number(tickVal % 3n)
      const percent = phase / 3
      const mining = !!(player._tpmineEnabled || player._amEnabled)
      const amp = mining ? 0.015 : 0.02
      const targetY = percent < 0.5 ? amp : -amp
      if (p.position && typeof p.position.y === 'number') {
        p.position.y += targetY * percent
      }
      if (!mining && !player._flyFlying) {
        if (phase === 0) p.input_data.start_jumping = true
        p.input_data.jumping = true
      }
    })

    player.on('clientbound', (data, des) => {
      const active = !!(player._disablerEnabled || player._lifeboatModeEnabled)
      if (!active || !data?.params) return
      if (data.name === 'correct_player_move_prediction' && data.params.position) {
        const cur = player._proxyServerPos || player._proxyClientPos
        if (!cur) return
        const srv = data.params.position
        const dist = Math.hypot(srv.x - cur.x, (srv.y - 1.62) - cur.y, srv.z - cur.z)
        if (dist < 1.85) {
          des.canceled = true
        }
      }
    })
  },
  onEnable () {
    registerCommand('disabler', 'Toggle or configure AC disabler (.disabler on/off/lifeboat/sml/sm)', (player, args) => {
      const arg = (args[0] || '').toLowerCase()
      if (arg === 'on' || arg === 'off') {
        syncDisablerFlags(player, arg === 'on')
        return sendMessage(player, theme.toggle('Disabler', player._disablerEnabled))
      }
      if (VALID_MODES.includes(arg)) {
        syncDisablerFlags(player, true, arg)
        return sendMessage(player, theme.line('Disabler', `Mode §f${arg.toUpperCase()} §7(ON)`))
      }
      syncDisablerFlags(player, !player._disablerEnabled)
      sendMessage(player, theme.toggle('Disabler', player._disablerEnabled))
    }, {
      action: { type: 'enum', enumName: 'DisablerAction', values: ['on', 'off', 'lifeboat', 'sml', 'sm'], optional: true }
    })
  }
}
