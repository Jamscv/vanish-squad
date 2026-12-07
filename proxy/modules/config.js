'use strict'

const fs = require('fs')
const path = require('path')
const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { usageConfig } = require('../core/command-enums')

const CONFIG_DIR = path.join(__dirname, '..', 'player-configs')
try { fs.mkdirSync(CONFIG_DIR, { recursive: true }) } catch (_) {}

const KEYS = [
  '_arraylistEnabled',
  '_amEnabled', '_amTypes', '_amMinVein', '_amRadius', '_amWalkSpeed', '_amTpSpeed',
  '_amMiningDistance', '_amAutoEat', '_amAutoCollect', '_amMinHealth', '_amEatAtHunger',
  '_tpmineEnabled', '_tpmineTpEnabled', '_tpmineTpHop', '_tpmineRadius', '_tpmineOres',
  '_tpmineMinVein', '_tpmineMiningDistance', '_tpmineWalkSpeed', '_tpmineAutoCollect', '_tpmineMinHealth',
  '_lifeboatModeEnabled',
  '_joinMessageEnabled',
  '_aimbotEnabled', '_aimbotRange', '_aimbotSmooth',
  '_flyEnabled', '_flySpeed',
  '_cflyEnabled', '_cflySpeed',
  '_noclipEnabled', '_noclipSpeed', '_noclipVerticalSpeed',
  '_nofallEnabled',
  '_fbEnabled',
  '_tracersEnabled', '_tracersRange',
  '_oeEnabled', '_oeRange', '_oeFilter', '_oeTypes',
  '_seEnabled', '_seTracersEnabled', '_seRange', '_seTypes',
  '_kaEnabled', '_killauraRange',
  '_kaRange', '_kaCps',
  '_infinitereachEnabled',
  '_tpauraEnabled',
  '_surfaceTpY',
  '_radarEnabled',
  '_chestTpEnabled',
  '_hurtMessagesEnabled',
  '_pickaxeSpoofEnabled'
]

// Persist settings across sessions, but never resume packet-changing modules
// automatically during the Bedrock join handshake. They can be enabled after
// the world is ready or explicitly restored with `.config load`.
const RUNTIME_TOGGLES = new Set([
  '_arraylistEnabled', '_amEnabled', '_tpmineEnabled', '_lifeboatModeEnabled',
  '_joinMessageEnabled', '_aimbotEnabled', '_flyEnabled', '_cflyEnabled',
  '_noclipEnabled', '_nofallEnabled', '_tracersEnabled', '_oeEnabled',
  '_seEnabled', '_seTracersEnabled', '_kaEnabled', '_tpauraEnabled',
  '_infinitereachEnabled', '_radarEnabled', '_fbEnabled', '_hurtMessagesEnabled',
  '_pickaxeSpoofEnabled', '_chestTpEnabled'
])

const PRESETS = {
  vanish: {
    label: 'Vanish Proxy preset',
    flags: {
      _fbEnabled: true,
      _cflyEnabled: true,
      _cflySpeed: 6,
      _nofallEnabled: true,
      _tracersEnabled: true,
      _seEnabled: true,
      _seRange: 256,
      _arraylistEnabled: true
    }
  }
}

function configPath (name) {
  return path.join(CONFIG_DIR, `${name.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}.json`)
}

function accountPath (player) {
  const xuid = String(player.profile?.xuid || '')
  if (player.authentication?.authenticated && /^[1-9]\d{0,19}$/.test(xuid)) {
    return path.join(CONFIG_DIR, `xuid-${xuid}.json`)
  }
  return player.profile?.name ? configPath(player.profile.name) : null
}

function save (player) {
  const file = accountPath(player)
  if (!file) return false
  const data = {}
  for (const key of KEYS) {
    if (player[key] !== undefined) data[key] = player[key]
  }
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
    return true
  } catch (e) {
    console.error('[Config] save failed:', e.message)
    return false
  }
}

function load (player, { restoreRuntimeToggles = true } = {}) {
  const fp = accountPath(player)
  if (!fp || !fs.existsSync(fp)) return false
  try {
    const data = JSON.parse(fs.readFileSync(fp, 'utf8'))
    for (const key of KEYS) {
      if (!restoreRuntimeToggles && RUNTIME_TOGGLES.has(key)) continue
      if (key in data) player[key] = data[key]
    }
    if (!restoreRuntimeToggles) {
      for (const key of RUNTIME_TOGGLES) player[key] = false
    }
    return true
  } catch (e) {
    console.error('[Config] load failed:', e.message)
    return false
  }
}

function reset (player) {
  const file = accountPath(player)
  if (!file) return false
  try { fs.unlinkSync(file); return true } catch (_) { return false }
}

function applyPreset (player, presetName) {
  const preset = PRESETS[presetName.toLowerCase()]
  if (!preset) return null
  const applied = []
  for (const [flag, value] of Object.entries(preset.flags)) {
    player[flag] = value
    applied.push(flag.replace(/^_/, '').replace(/Enabled$/, ''))
  }
  return { label: preset.label, applied }
}

function listSaved (player) {
  const fp = accountPath(player)
  if (!fp || !fs.existsSync(fp)) return null
  try {
    const data = JSON.parse(fs.readFileSync(fp, 'utf8'))
    return Object.entries(data)
      .filter(([k, v]) => v !== false && v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0))
      .map(([k, v]) => `  ${theme.secondary}${k.replace(/^_/, '')} ${theme.accent}= ${theme.highlight}${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join('\n')
  } catch (_) { return null }
}

module.exports = {
  name: 'Config',
  description: 'Auto-save/load module settings per player',
  save,

  onPlayer (player, relay) {
    if (player._moduleConfigBound) return
    player._moduleConfigBound = true
    player.on('clientbound', (data) => {
      if (data.name !== 'start_game' || player._moduleDefaults) return
      player._moduleDefaults = Object.fromEntries(KEYS.filter(key => player[key] !== undefined)
        .map(key => [key, structuredClone(player[key])]))
      load(player, { restoreRuntimeToggles: false })
    })
    player.on('close', () => {
      if (player._moduleDefaults) save(player)
    })
  },

  onEnable (relay) {
    registerCommand('config', 'Save/load module settings (.config save/load/reset/list/presets)', (player, args) => {
      const arg = (args[0] || '').toLowerCase()
      if (arg === 'save') {
        save(player)
        sendMessage(player, theme.line('Config', 'saved'))
      } else if (arg === 'load') {
        const presetName = (args[1] || '').toLowerCase()
        if (presetName) {
          const result = applyPreset(player, presetName)
          if (result) {
            sendMessage(player, theme.line('Config', `${result.label}: ${result.applied.join(', ')}`))
          } else if (load(player)) {
            sendMessage(player, theme.line('Config', 'loaded'))
          } else {
            sendMessage(player, theme.error(`No preset or save: ${presetName}`))
          }
        } else if (load(player)) {
          sendMessage(player, theme.line('Config', 'loaded'))
        } else {
          sendMessage(player, theme.error('No saved config'))
        }
      } else if (arg === 'presets') {
        const lines = [theme.heading('Config Presets')]
        for (const [name, p] of Object.entries(PRESETS)) {
          lines.push(`  ${theme.secondary}${name} ${theme.accent}— ${theme.highlight}${p.label}`)
        }
        sendMessage(player, lines.join('\n'))
      } else if (arg === 'reset') {
        reset(player)
        sendMessage(player, theme.line('Config', 'deleted'))
      } else if (arg === 'list') {
        const l = listSaved(player)
        if (!l) sendMessage(player, theme.error('No saved config'))
        else sendMessage(player, theme.heading('Saved Config') + '\n' + l)
      } else {
        sendMessage(player, theme.line('Config', '.config save/load [preset]/reset/list/presets'))
      }
    }, usageConfig())
  }
}
