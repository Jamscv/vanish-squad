'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')

const typeOptions = [
  { id: 'all', label: 'All Ores' },
  { id: 'diamond', label: 'Diamond' },
  { id: 'ancient_debris', label: 'Ancient Debris' },
  { id: 'iron', label: 'Iron' },
  { id: 'gold', label: 'Gold' },
  { id: 'coal', label: 'Coal' },
  { id: 'emerald', label: 'Emerald' },
  { id: 'lapis', label: 'Lapis' },
  { id: 'redstone', label: 'Redstone' },
  { id: 'copper', label: 'Copper' },
  { id: 'quartz', label: 'Quartz' }
]

const ORE_FILTERS = Object.fromEntries(typeOptions.map(({ id }) => [id, id === 'all' || id === 'diamond' || id === 'iron']))

function syncOresToTpMine (player) {
  if (!player._amTypes) return
  if (player._amTypes.all) {
    player._tpmineOres = ['all']
    return
  }
  const picked = Object.entries(player._amTypes).filter(([, on]) => on).map(([id]) => id)
  player._tpmineOres = picked.length ? picked : ['all']
  player._tpmineTarget = null
}

module.exports = {
  name: 'AutoMine',
  description: 'Links AutoMine presets directly to autonomous TP-Mine.',
  category: 'World',
  typeOptions,
  onPlayer (player) {
    if (player._amEnabled === undefined) player._amEnabled = !!player._tpmineEnabled
    if (!player._amTypes) player._amTypes = { ...ORE_FILTERS }
    if (!Number.isInteger(player._amMinVein)) player._amMinVein = 1
  },
  onEnable () {
    registerCommand('automine', 'Toggle TP-Mine / configure ore targets', (player, args) => {
      const value = (args[0] || '').toLowerCase()
      if (value === 'on' || value === 'off') {
        const next = value === 'on'
        player._amEnabled = next
        player._tpmineEnabled = next
        return sendMessage(player, theme.toggle('AutoMine / TP-Mine', next))
      }
      const type = typeOptions.find(option => option.id === value)
      const state = (args[1] || '').toLowerCase()
      if (type && (state === 'on' || state === 'off')) {
        player._amTypes ||= { ...ORE_FILTERS }
        player._amTypes[type.id] = state === 'on'
        syncOresToTpMine(player)
        return sendMessage(player, theme.line('AutoMine', `${type.label} ${state.toUpperCase()}`))
      }
      player._amEnabled = !player._amEnabled
      player._tpmineEnabled = player._amEnabled
      sendMessage(player, theme.toggle('AutoMine / TP-Mine', player._amEnabled))
    })
  }
}
