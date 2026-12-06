'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { cancelProxyBlockBreak } = require('./tpmine')

const typeOptions = [
  { id: 'all', label: 'Todos los minerales' },
  { id: 'diamond', label: 'Diamante' }, { id: 'ancient_debris', label: 'Escombros ancestrales' },
  { id: 'iron', label: 'Hierro' }, { id: 'gold', label: 'Oro' }, { id: 'coal', label: 'Carbón' },
  { id: 'emerald', label: 'Esmeralda' }, { id: 'lapis', label: 'Lapislázuli' },
  { id: 'redstone', label: 'Redstone' }, { id: 'copper', label: 'Cobre' }, { id: 'quartz', label: 'Cuarzo' }
]
const DEFAULT_TYPES = Object.fromEntries(typeOptions.map(({ id }) => [id, id === 'diamond' || id === 'iron']))

function selectedOreTypes (types = {}) {
  if (types.all === true) return ['all']
  return typeOptions.filter(({ id }) => id !== 'all' && types[id] === true).map(({ id }) => id)
}

function syncMiningSettings (player) {
  const ores = selectedOreTypes(player._amTypes)
  player._tpmineOres = ores.length ? ores : []
  player._tpmineRadius = Math.max(8, Math.min(128, Number(player._amRadius) || 48))
  player._tpmineMinVein = Math.max(1, Math.min(64, Number(player._amMinVein) || 1))
  player._tpmineMiningDistance = Math.max(2.5, Math.min(5, Number(player._amMiningDistance) || 4.2))
  player._tpmineWalkSpeed = Math.max(0.12, Math.min(0.6, Number(player._amWalkSpeed) || 0.38))
  player._tpmineTpHop = Math.max(1, Math.min(6, Number(player._amTpSpeed) || 4))
  player._tpmineAutoCollect = player._amAutoCollect !== false
  player._tpmineMinHealth = Math.max(1, Math.min(20, Number(player._amMinHealth) || 8))
}

function resetMining (player) {
  clearTimeout(player._tpmineEatStartTimer)
  player._tpmineEatStartTimer = null
  player._tpmineEatingUntil = 0
  player._amEnabled = false
  player._tpmineEnabled = false
  player._tpmineActiveHijack = false
  player._tpmineTarget = null
  player._tpminePickupSpot = null
  player._tpmineState = 'idle'
  player._tpmineLastAction = 'Inactivo'
  cancelProxyBlockBreak(player)
}

function setAutoMineEnabled (player, enabled) {
  if (enabled) {
    if (!player?.upstream || player._runtimeId == null) throw new Error('Conecta primero a tu mundo antes de iniciar AutoMine')
    cancelProxyBlockBreak(player)
    player._amEnabled = true
    player._tpmineEnabled = true
    player._tpmineTpEnabled = false
    player._tpmineTarget = null
    player._tpminePickupSpot = null
    player._tpmineState = 'scanning'
    player._tpmineLastAction = 'AutoMine: buscando vetas con movimiento normal'
    syncMiningSettings(player)
  } else resetMining(player)
}

module.exports = {
  name: 'AutoMine',
  description: 'Minería por vetas con movimiento normal, protección de salud y recogida configurable.',
  category: 'World',
  typeOptions,
  DEFAULT_TYPES,
  selectedOreTypes,
  syncMiningSettings,
  setAutoMineEnabled,
  onPlayer (player) {
    if (!player._amTypes) player._amTypes = { ...DEFAULT_TYPES }
    const defaults = {
      _amEnabled: false, _amRadius: 48, _amMinVein: 1, _amWalkSpeed: 0.38,
      _amTpSpeed: 4, _amMiningDistance: 4.2, _amAutoEat: true,
      _amAutoCollect: true, _amMinHealth: 8, _amPickupEnabled: true
    }
    for (const [key, value] of Object.entries(defaults)) if (player[key] === undefined) player[key] = value
    syncMiningSettings(player)
  },
  onEnable () {
    registerCommand('automine', 'AutoMine con movimiento normal y ajustes de vetas', (player, args) => {
      const action = String(args[0] || '').toLowerCase()
      const value = String(args[1] || '').toLowerCase()
      if (['on', 'start'].includes(action)) {
        setAutoMineEnabled(player, true)
        return sendMessage(player, theme.toggle('AutoMine', true))
      }
      if (['off', 'stop', 'pause'].includes(action)) {
        resetMining(player)
        return sendMessage(player, theme.toggle('AutoMine', false))
      }
      const type = typeOptions.find(option => option.id === action)
      if (type && ['on', 'off'].includes(value)) {
        player._amTypes ||= { ...DEFAULT_TYPES }
        player._amTypes[type.id] = value === 'on'
        player._tpmineTarget = null
        syncMiningSettings(player)
        return sendMessage(player, theme.line('AutoMine', `${type.label} ${value.toUpperCase()}`))
      }
      const setters = {
        radius: ['_amRadius', 8, 128, 48], minvein: ['_amMinVein', 1, 64, 1],
        walkspeed: ['_amWalkSpeed', 0.12, 0.6, 0.38], tpspeed: ['_amTpSpeed', 1, 6, 4],
        distance: ['_amMiningDistance', 2.5, 5, 4.2], minhealth: ['_amMinHealth', 1, 20, 8]
      }
      if (setters[action]) {
        const [key, min, max, fallback] = setters[action]
        const parsed = Number(value)
        if (!Number.isFinite(parsed)) return sendMessage(player, theme.error(`Uso: .automine ${action} ${min}-${max}`))
        player[key] = Math.max(min, Math.min(max, parsed || fallback))
        syncMiningSettings(player)
        return sendMessage(player, theme.line('AutoMine', `${action}: ${player[key]}`))
      }
      if (['autoeat', 'autocollect'].includes(action) && ['on', 'off'].includes(value)) {
        player[action === 'autoeat' ? '_amAutoEat' : '_amAutoCollect'] = value === 'on'
        syncMiningSettings(player)
        return sendMessage(player, theme.line('AutoMine', `${action}: ${value.toUpperCase()}`))
      }
      setAutoMineEnabled(player, !player._amEnabled)
      sendMessage(player, theme.toggle('AutoMine', player._amEnabled))
    }, { action: { type: 'string', optional: true }, value: { type: 'string', optional: true } })
  }
}
