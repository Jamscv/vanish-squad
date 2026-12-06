'use strict'

const { normalizeItemNew } = require('../core/packet-compat')

const STATE_KEY = '_invUtilState'

function invId (params) {
  if (!params) return null
  return params.window_id ?? params.container_id ?? null
}

function isPlayerInventory (id) {
  return id === 0 || id === 'inventory' || id === 'hotbar_and_inventory' || id === 120
}

function setup (player) {
  if (player[STATE_KEY]) return player[STATE_KEY]

  const state = {
    rid: null,
    hotbar: Array(8).fill(null),
    selectedSlot: 0
  }

  player[STATE_KEY] = state

  player.on('clientbound', (data) => {
    const p = data?.params
    if (!p) return

    if (data.name === 'start_game') {
      state.rid = Number(p.runtime_entity_id ?? p.runtime_entity_id?.low ?? p.runtime_entity_id)
      state.hotbar = Array(8).fill(null)
      return
    }

    if (data.name === 'respawn' || data.name === 'change_dimension' || data.name === 'player_death') {
      state.hotbar = Array(8).fill(null)
      return
    }

    if (data.name === 'inventory_content' && isPlayerInventory(invId(p)) && Array.isArray(p.input)) {
      state.hotbar = p.input.slice(0, 8)
      return
    }

    if (data.name === 'inventory_slot' && isPlayerInventory(invId(p))) {
      const s = p.slot
      if (typeof s === 'number' && s >= 0 && s < 8) state.hotbar[s] = p.item
      return
    }

    if (data.name === 'mob_equipment' && state.rid != null) {
      const rid = Number(p.runtime_entity_id ?? p.runtime_entity_id?.low ?? p.runtime_entity_id)
      if (rid === state.rid) {
        if (typeof p.hotbar_slot === 'number') state.selectedSlot = p.hotbar_slot
        else if (typeof p.selected_slot === 'number') state.selectedSlot = p.selected_slot
      }
      return
    }

    if (data.name === 'player_hotbar' && typeof p.selected_hotbar_slot === 'number') {
      state.selectedSlot = p.selected_hotbar_slot
    }
  })

  player.on('serverbound', (data) => {
    const p = data?.params
    if (!p) return

    if (data.name === 'mob_equipment') {
      if (typeof p.selected_slot === 'number') state.selectedSlot = p.selected_slot
      else if (typeof p.slot === 'number') state.selectedSlot = p.slot
    }

    if (data.name === 'player_hotbar' && typeof p.selected_hotbar_slot === 'number') {
      state.selectedSlot = p.selected_hotbar_slot
    }
  })

  return state
}

function getState (player) {
  return player[STATE_KEY] || setup(player)
}

function getHotbar (player) {
  return getState(player).hotbar
}

function getSelectedSlot (player) {
  return getState(player).selectedSlot
}

function getItem (player, slot) {
  const hb = getHotbar(player)
  if (slot < 0 || slot > 7) return null
  return hb[slot] || null
}

function buildEquipItem (item) {
  if (!item || !item.network_id) return null
  return normalizeItemNew(item)
}

function switchTo (player, slot) {
  if (slot < 0 || slot > 7) return -1

  const state = getState(player)
  if (state.rid == null) return -1

  const item = getItem(player, slot)
  const equipItem = buildEquipItem(item)

  state.selectedSlot = slot

  const rid = state.rid

  try {
    player.upstream.queue('player_hotbar', {
      selected_hotbar_slot: slot,
      window_id: 0,
      select_hotbar_slot: true
    })
  } catch {}

  if (equipItem) {
    try {
      player.upstream.queue('mob_equipment', {
        runtime_entity_id: rid,
        item: equipItem,
        slot,
        selected_slot: slot,
        window_id: 0
      })
    } catch {}
  }

  try {
    player.queue('player_hotbar', {
      selected_hotbar_slot: slot,
      window_id: 0,
      select_hotbar_slot: true
    })
  } catch {}

  if (equipItem) {
    try {
      player.queue('mob_equipment', {
        runtime_entity_id: rid,
        item: equipItem,
        slot,
        selected_slot: slot,
        window_id: 0
      })
    } catch {}
  }

  return slot
}

module.exports = {
  setup,
  switchTo,
  getHotbar,
  getSelectedSlot,
  getItem,
  buildEquipItem
}