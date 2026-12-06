'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { performance } = require('node:perf_hooks')

async function measureRelayConnection (player, now = () => performance.now()) {
  const upstream = player?.upstream
  if (!upstream || typeof upstream.ping !== 'function') throw new Error('Destination connection is not ready.')
  const start = now()
  await upstream.ping()
  return {
    roundTripMs: Math.max(0, Math.round(now() - start)),
    authenticated: typeof player.profile?.xuid === 'string' && /^[1-9]\d{0,19}$/.test(player.profile.xuid),
    transport: upstream.options?.transport === 'nethernet' ? 'NetherNet' : 'RakNet'
  }
}

module.exports = {
  name: 'LifeboatMode',
  description: 'Read-only relay connection diagnostics.',
  category: 'Network',
  measureRelayConnection,
  onEnable () {
    registerCommand('lifeboatmode', 'Diagnose relay connection', async (player, args) => {
      const action = (args[0] || '').toLowerCase()
      if (action && action !== 'diagnose') return sendMessage(player, theme.error('Este módulo solo ofrece diagnósticos de lectura'))
      try {
        const result = await measureRelayConnection(player)
        const identity = result.authenticated ? 'Xbox identity present' : 'Xbox identity unavailable'
        sendMessage(player, theme.line('Relay diagnostics', `${result.roundTripMs} ms · ${result.transport} · ${identity}`))
      } catch (error) { sendMessage(player, theme.error(error.message)) }
    }, { action: { type: 'enum', enumName: 'RelayDiagnostics', values: ['diagnose'], optional: true } })
  }
}
