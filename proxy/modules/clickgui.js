'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { setFlyState, sendFlyAbilities } = require('./fly')

const ORE_PRESETS = ['all', 'diamond', 'ancient_debris', 'iron', 'gold', 'emerald', 'coal', 'lapis', 'redstone', 'copper']
const DISABLER_MODES = ['lifeboat', 'sml', 'sm']

function nextFormId (player) {
  player._clickGuiNextId = (player._clickGuiNextId || 881000) + 1
  return player._clickGuiNextId
}

function sendForm (player, payload, onResponse) {
  if (!player || typeof player.queue !== 'function') return false
  const id = nextFormId(player)
  if (!player._clickGuiForms) player._clickGuiForms = new Map()
  player._clickGuiForms.set(id, { ts: Date.now(), onResponse })
  if (player._clickGuiForms.size > 30) {
    const oldest = player._clickGuiForms.keys().next().value
    player._clickGuiForms.delete(oldest)
  }
  try {
    player.queue('modal_form_request', {
      form_id: id,
      data: JSON.stringify(payload)
    })
    return true
  } catch (_) {
    return false
  }
}

function openCategoryForm (player, cat) {
  if (cat === 'combat') {
    sendForm(player, {
      type: 'custom_form',
      title: '§4§lClickGUI §8| §fCombat',
      content: [
        { type: 'toggle', text: 'KillAura', default: !!player._kaEnabled },
        { type: 'toggle', text: 'Modo Bestia (Crits + Blink)', default: !!player._kaBeastMode },
        { type: 'toggle', text: 'Órbita Bestia (Full Auto)', default: player._kaBeastOrbit !== false },
        { type: 'toggle', text: 'Auto-Crit (-0.0784)', default: player._kaAutoCrit !== false },
        { type: 'toggle', text: 'TPAura Blink', default: !!player._tpauraEnabled },
        { type: 'toggle', text: 'InfiniteReach', default: !!player._infinitereachEnabled },
        { type: 'toggle', text: 'Atacar Mobs Hostiles', default: !!player._kaTargetMobs },
        { type: 'slider', text: 'Rango KillAura', min: 3, max: 24, step: 1, default: Math.round(player._kaRange || 6) },
        { type: 'slider', text: 'Rango Modo Bestia', min: 4, max: 28, step: 1, default: Math.round(player._kaBeastRange || 12) },
        { type: 'slider', text: 'CPS', min: 1, max: 20, step: 1, default: Math.round(player._kaCps || 12) }
      ]
    }, (vals) => {
      if (!Array.isArray(vals)) return openMainMenu(player)
      player._kaEnabled = !!vals[0]
      player._kaBeastMode = !!vals[1]
      if (player._kaBeastMode) player._kaEnabled = true
      player._kaBeastOrbit = !!vals[2]
      player._kaAutoCrit = !!vals[3]
      player._tpauraEnabled = !!vals[4]
      if (player._tpauraEnabled) player._kaEnabled = true
      player._infinitereachEnabled = !!vals[5]
      player._kaTargetMobs = !!vals[6]
      player._kaRange = Number(vals[7]) || 6
      player._kaBeastRange = Number(vals[8]) || 12
      player._kaCps = Number(vals[9]) || 12
      sendMessage(player, theme.line('ClickGUI', 'Combat actualizado'))
    })
    return
  }

  if (cat === 'world') {
    const curOre = Array.isArray(player._tpmineOres) && player._tpmineOres[0] ? player._tpmineOres[0] : 'all'
    const oreIdx = Math.max(0, ORE_PRESETS.indexOf(curOre))
    sendForm(player, {
      type: 'custom_form',
      title: '§4§lClickGUI §8| §fWorld & TP-Mine',
      content: [
        { type: 'toggle', text: 'TP-Mine Autónomo', default: !!player._tpmineEnabled },
        { type: 'toggle', text: 'TP-Hop hacia menas', default: player._tpmineTpEnabled !== false },
        { type: 'slider', text: 'Distancia Hop (bloques)', min: 2, max: 6, step: 1, default: Math.round(player._tpmineTpHop || 4) },
        { type: 'slider', text: 'Radio de Escaneo', min: 16, max: 96, step: 8, default: Math.round(player._tpmineRadius || 48) },
        { type: 'dropdown', text: 'Mineral Objetivo', options: ORE_PRESETS, default: oreIdx }
      ]
    }, (vals) => {
      if (!Array.isArray(vals)) return openMainMenu(player)
      player._tpmineEnabled = !!vals[0]
      player._amEnabled = !!vals[0]
      player._tpmineTpEnabled = !!vals[1]
      player._tpmineTpHop = Number(vals[2]) || 4
      player._tpmineRadius = Number(vals[3]) || 48
      const picked = ORE_PRESETS[Number(vals[4]) || 0] || 'all'
      player._tpmineOres = [picked]
      player._tpmineTarget = null
      sendMessage(player, theme.line('ClickGUI', `TP-Mine ${player._tpmineEnabled ? 'ON' : 'OFF'} (${picked})`))
    })
    return
  }

  if (cat === 'movement') {
    sendForm(player, {
      type: 'custom_form',
      title: '§4§lClickGUI §8| §fMovement',
      content: [
        { type: 'toggle', text: 'Fly (Server-Auth)', default: !!player._flyEnabled },
        { type: 'toggle', text: 'CreativeFly (Doble Salto)', default: !!player._cflyEnabled },
        { type: 'toggle', text: 'Anti-Borde (0..1200)', default: !!player._flyAntiborder },
        { type: 'toggle', text: 'NoClip', default: !!player._noclipEnabled },
        { type: 'slider', text: 'Fly Velocidad Horizontal', min: 1, max: 10, step: 1, default: Math.round(player._flyHSpeed || 2) },
        { type: 'slider', text: 'Fly Velocidad Vertical', min: 1, max: 10, step: 1, default: Math.round(player._flyVSpeed || 2) }
      ]
    }, (vals) => {
      if (!Array.isArray(vals)) return openMainMenu(player)
      setFlyState(player, !!vals[0])
      player._cflyEnabled = !!vals[1]
      player._flyAntiborder = !!vals[2]
      player._noclipEnabled = !!vals[3]
      player._flyHSpeed = Number(vals[4]) || 2
      player._flyVSpeed = Number(vals[5]) || 2
      if (player._flyEnabled) sendFlyAbilities(player, true)
      sendMessage(player, theme.line('ClickGUI', 'Movement actualizado'))
    })
    return
  }

  if (cat === 'exploits') {
    const modeIdx = Math.max(0, DISABLER_MODES.indexOf(player._disablerMode || 'lifeboat'))
    sendForm(player, {
      type: 'custom_form',
      title: '§4§lClickGUI §8| §fExploits & Disabler',
      content: [
        { type: 'toggle', text: 'Disabler Anti-Cheat', default: !!(player._disablerEnabled || player._lifeboatModeEnabled) },
        { type: 'dropdown', text: 'Modo Disabler', options: ['lifeboat', 'sml', 'sm (tick 0)'], default: modeIdx },
        { type: 'toggle', text: 'NoFall (Anti-Caída)', default: !!player._nofallEnabled }
      ]
    }, (vals) => {
      if (!Array.isArray(vals)) return openMainMenu(player)
      const on = !!vals[0]
      player._disablerEnabled = on
      player._lifeboatModeEnabled = on
      player._disablerMode = DISABLER_MODES[Number(vals[1]) || 0] || 'lifeboat'
      player._nofallEnabled = !!vals[2]
      sendMessage(player, theme.line('ClickGUI', `Disabler ${on ? 'ON' : 'OFF'} (${player._disablerMode})`))
    })
    return
  }

  if (cat === 'render') {
    sendForm(player, {
      type: 'custom_form',
      title: '§4§lClickGUI §8| §fRender & HUD',
      content: [
        { type: 'toggle', text: 'Arraylist HUD', default: player._arraylistEnabled !== false },
        { type: 'toggle', text: 'Fullbright', default: !!player._fbEnabled },
        { type: 'toggle', text: 'OreESP', default: !!player._oeEnabled },
        { type: 'toggle', text: 'StorageESP', default: !!player._seEnabled },
        { type: 'toggle', text: 'Tracers', default: !!player._tracersEnabled },
        { type: 'toggle', text: 'Radar', default: !!player._radarEnabled },
        { type: 'toggle', text: 'Abrir ClickGUI con Doble-Agache', default: !!player._clickGuiSneakTrigger }
      ]
    }, (vals) => {
      if (!Array.isArray(vals)) return openMainMenu(player)
      player._arraylistEnabled = !!vals[0]
      player._fbEnabled = !!vals[1]
      player._oeEnabled = !!vals[2]
      player._seEnabled = !!vals[3]
      player._tracersEnabled = !!vals[4]
      player._radarEnabled = !!vals[5]
      player._clickGuiSneakTrigger = !!vals[6]
      sendMessage(player, theme.line('ClickGUI', 'Render & HUD actualizado'))
    })
  }
}

function openMainMenu (player) {
  const kaStatus = player._kaBeastMode ? '§cBESTIA' : (player._kaEnabled ? '§aON' : '§7OFF')
  const mineStatus = player._tpmineEnabled ? '§aON' : '§7OFF'
  const flyStatus = player._flyEnabled ? '§aON' : '§7OFF'
  const disStatus = (player._disablerEnabled || player._lifeboatModeEnabled) ? `§a${(player._disablerMode || 'lifeboat').toUpperCase()}` : '§7OFF'

  sendForm(player, {
    type: 'form',
    title: '§4§lVANISH PROXY §8| §fClickGUI',
    content: `§7Selecciona una categoría para alternar o configurar módulos en tiempo real:`,
    buttons: [
      { text: `§l§cCombat §r§8(${kaStatus}§8)\n§7KillAura · Modo Bestia · TPAura · Crits` },
      { text: `§l§6World §r§8(TP-Mine ${mineStatus}§8)\n§7TP-Mine · TP-Hop · Minerales · Radio` },
      { text: `§l§bMovement §r§8(Fly ${flyStatus}§8)\n§7Fly · CreativeFly · Anti-Borde · NoClip` },
      { text: `§l§dExploits §r§8(Disabler ${disStatus}§8)\n§7Disabler Lifeboat/SML/SM · NoFall` },
      { text: `§l§eRender & HUD\n§7Arraylist · OreESP · StorageESP · Tracers` }
    ]
  }, (idx) => {
    const map = ['combat', 'world', 'movement', 'exploits', 'render']
    if (typeof idx === 'number' && map[idx]) {
      openCategoryForm(player, map[idx])
    }
  })
}

module.exports = {
  name: 'ClickGUI',
  description: 'In-game Bedrock ClickGUI menu via modal_form_request (.gui / .menu)',
  category: 'Other',
  openMainMenu,
  onPlayer (player) {
    if (player._clickGuiBound) return
    player._clickGuiBound = true
    player._clickGuiForms = new Map()
    if (player._clickGuiSneakTrigger === undefined) player._clickGuiSneakTrigger = false
    player._clickGuiLastSneak = 0
    player._clickGuiWasSneak = false

    player.on('serverbound', (data, des) => {
      if (data.name === 'modal_form_response' && data.params) {
        const fid = Number(data.params.form_id)
        const pending = player._clickGuiForms?.get(fid)
        if (!pending) return
        des.canceled = true
        player._clickGuiForms.delete(fid)
        let parsed = null
        if (data.params.has_response_data && data.params.data) {
          try { parsed = JSON.parse(data.params.data) } catch (_) { parsed = null }
        }
        try { pending.onResponse?.(parsed) } catch (_) {}
        return
      }

      if (data.name === 'player_auth_input' && data.params?.input_data && player._clickGuiSneakTrigger) {
        const sneaking = !!(data.params.input_data.sneaking || data.params.input_data.sneak_current_raw)
        if (sneaking && !player._clickGuiWasSneak) {
          const now = Date.now()
          if (now - player._clickGuiLastSneak < 350) {
            player._clickGuiLastSneak = 0
            openMainMenu(player)
          } else {
            player._clickGuiLastSneak = now
          }
        }
        player._clickGuiWasSneak = sneaking
      }
    })
  },
  onEnable () {
    const openCmd = (player, args) => {
      const cat = (args[0] || '').toLowerCase()
      if (cat === 'sneak') {
        player._clickGuiSneakTrigger = !player._clickGuiSneakTrigger
        return sendMessage(player, theme.line('ClickGUI', `Doble-Agache: ${player._clickGuiSneakTrigger ? 'ON' : 'OFF'}`))
      }
      if (['combat', 'world', 'movement', 'exploits', 'render'].includes(cat)) {
        openCategoryForm(player, cat)
        return
      }
      openMainMenu(player)
    }
    registerCommand('gui', 'Open in-game ClickGUI menu', openCmd)
    registerCommand('menu', 'Alias for .gui', openCmd)
    registerCommand('clickgui', 'Alias for .gui', openCmd)
  }
}
