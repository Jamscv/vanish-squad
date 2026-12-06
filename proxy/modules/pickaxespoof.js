'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const InvUtil = require('../utils/invutil')

module.exports = {
  name: 'PickaxeSpoof',
  description: 'Spoof a designated hotbar slot server-side and client-side while mining',

  onPlayer(player) {
    if (player._psEnabled === undefined) player._psEnabled = false
    if (player._psSlot === undefined) player._psSlot = 0
    player._psOriginalSlot = null
    player._psSpoofing = false
    player._psTimeout = null

    InvUtil.setup(player)

    player.on('serverbound', (data) => {
      if (!player._psEnabled || !data || !data.params) return
      const p = data.params

      if (data.name === 'player_auth_input') {
        let shouldSpoof = false
        let shouldStop = false

        if (p.block_action) {
          for (const blockAction of p.block_action) {
            if (['start_break', 'crack_break', 'predict_destroy', 'continue_break'].includes(blockAction.action)) {
              shouldSpoof = true
            } else if (['stop_break', 'abort_break'].includes(blockAction.action)) {
              shouldStop = true
            }
          }
        }

        if (shouldSpoof && !player._psSpoofing) {
          player._psOriginalSlot = InvUtil.getSelectedSlot(player)
          player._psSpoofing = true
          switchSlot(player, player._psSlot)
        } else if (shouldStop && player._psSpoofing) {
          if (player._psTimeout) clearTimeout(player._psTimeout)
          player._psTimeout = setTimeout(() => {
            player._psSpoofing = false
            switchSlot(player, player._psOriginalSlot)
            player._psTimeout = null
          }, 100)
        }
      }

      if (data.name === 'mob_equipment' || data.name === 'player_hotbar') {
        const slot = data.name === 'mob_equipment' ? (p.selected_slot ?? p.slot) : p.selected_hotbar_slot
        if (typeof slot === 'number' && !player._psSpoofing) {
          player._psOriginalSlot = slot
        }
      }
    })
  },

  onEnable() {
    registerCommand('pickaxespoof', 'pickaxe spoofing', (player, args) => {
      if (args[0] !== undefined && !isNaN(parseInt(args[0], 10))) {
        const slot = parseInt(args[0], 10)
        if (slot >= 1 && slot <= 9) {
          player._psSlot = slot - 1
          player._psEnabled = true
        } else {
          player._psEnabled = false
        }
      } else {
        player._psEnabled = !player._psEnabled
      }

      if (!player._psEnabled) {
        if (player._psSpoofing) {
          player._psSpoofing = false
          switchSlot(player, player._psOriginalSlot || 0)
        }
      }

      sendMessage(player, theme.toggle('PickaxeSpoof', player._psEnabled))
    }, {
      slot: {
        type: 'enum',
        enumName: 'SlotEnum',
        values: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
        optional: true
      }
    })
  }
}

function switchSlot(player, slot) {
  const hb = InvUtil.getHotbar(player)
  const item = hb[slot] || null
  const equipItem = InvUtil.buildEquipItem(item)
  const rid = player._invUtilState?.rid || player._runtimeId || 1

  const packets = [
    {
      name: 'player_hotbar',
      params: { selected_hotbar_slot: slot, window_id: 'inventory', select_hotbar_slot: true }
    }
  ]

  if (equipItem) {
    packets.push({
      name: 'mob_equipment',
      params: { runtime_entity_id: BigInt(rid), item: equipItem, slot, selected_slot: slot, window_id: 'inventory' }
    })
  }

  for (const packet of packets) {
    try {
      player.upstream.queue(packet.name, packet.params)
      player.queue(packet.name, packet.params)
    } catch (e) {}
  }
}
