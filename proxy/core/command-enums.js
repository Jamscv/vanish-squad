'use strict'

/**
 * Shared command autocomplete enums (Meteor-style soft_enum + Block icons).
 */

const fs = require('fs')
const path = require('path')

const TOGGLE = ['on', 'off']

const ORE_BLOCK_IDS = [
  'minecraft:coal_ore', 'minecraft:iron_ore', 'minecraft:gold_ore', 'minecraft:diamond_ore',
  'minecraft:emerald_ore', 'minecraft:lapis_ore', 'minecraft:redstone_ore', 'minecraft:lit_redstone_ore',
  'minecraft:copper_ore', 'minecraft:deepslate_coal_ore', 'minecraft:deepslate_iron_ore',
  'minecraft:deepslate_gold_ore', 'minecraft:deepslate_diamond_ore', 'minecraft:deepslate_emerald_ore',
  'minecraft:deepslate_lapis_ore', 'minecraft:deepslate_redstone_ore', 'minecraft:lit_deepslate_redstone_ore',
  'minecraft:deepslate_copper_ore', 'minecraft:nether_gold_ore', 'minecraft:quartz_ore', 'minecraft:ancient_debris'
]

const ORE_SHORT_NAMES = [
  'coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore', 'emerald_ore', 'lapis_ore',
  'redstone_ore', 'copper_ore', 'deepslate_coal_ore', 'deepslate_iron_ore',
  'deepslate_gold_ore', 'deepslate_diamond_ore', 'deepslate_emerald_ore',
  'deepslate_lapis_ore', 'deepslate_redstone_ore', 'deepslate_copper_ore',
  'nether_gold_ore', 'quartz_ore', 'ancient_debris',
  'diamond', 'iron', 'gold', 'coal', 'emerald', 'lapis', 'redstone', 'copper', 'quartz', 'debris'
]

const STORAGE_TYPE_IDS = [
  'chest', 'barrel', 'shulker', 'hopper', 'dropper', 'dispenser', 'furnace',
  'brewing', 'beacon', 'etable', 'bookshelf', 'netherwart', 'echest'
]

const TRACER_COLORS = ['purple', 'pink', 'red', 'white', 'green', 'blue', 'yellow', 'cyan']

let _allBlockIds = null

function allBlockIds () {
  if (_allBlockIds) return _allBlockIds
  try {
    const data = JSON.parse(fs.readFileSync(
      path.join(__dirname, '..', 'dragonfly-block-states.json'), 'utf8'
    ))
    const names = Array.isArray(data.names) ? data.names : []
    _allBlockIds = [...new Set(names.filter(n => typeof n === 'string' && n.startsWith('minecraft:')))].sort()
  } catch (_) {
    _allBlockIds = [...ORE_BLOCK_IDS]
  }
  return _allBlockIds
}

function usageToggle (paramName = 'action', extra = []) {
  return {
    [paramName]: {
      type: 'enum',
      enumName: 'ParadoxToggle',
      values: [...TOGGLE, ...extra],
      optional: true
    }
  }
}

function usageOreBlock (paramName = 'block') {
  return {
    [paramName]: {
      type: 'block',
      enumName: 'Block',
      values: ORE_BLOCK_IDS,
      optional: true
    }
  }
}

function usageAllBlocks (paramName = 'block') {
  return {
    [paramName]: {
      type: 'block',
      enumName: 'Block',
      values: allBlockIds(),
      optional: true
    }
  }
}

const ORE_ESP_TYPE_IDS = [
  'coal', 'iron', 'gold', 'diamond', 'emerald', 'lapis', 'redstone', 'copper', 'debris', 'quartz'
]

function usageOreEsp () {
  return {
    action: {
      type: 'enum',
      enumName: 'OreESPAction',
      values: ['on', 'off', 'filter', 'block', 'range', 'list', 'status', 'clear', ...ORE_ESP_TYPE_IDS],
      optional: true
    },
    sub: {
      type: 'enum',
      enumName: 'ParadoxToggle',
      values: TOGGLE,
      optional: true
    }
  }
}

function usageStorageEsp () {
  return {
    action: {
      type: 'enum',
      enumName: 'StorageESPAction',
      values: ['on', 'off', 'tracers', 'range', 'list', 'status', 'clear', ...STORAGE_TYPE_IDS],
      optional: true
    },
    sub: {
      type: 'enum',
      enumName: 'ParadoxToggle',
      values: TOGGLE,
      optional: true
    }
  }
}

function usageConfig () {
  return {
    action: {
      type: 'enum',
      enumName: 'ConfigAction',
      values: ['save', 'load', 'delete', 'del', 'list', 'reset', 'presets'],
      optional: true
    },
    name: {
      type: 'enum',
      enumName: 'ConfigName',
      values: ['paradox', 'default'],
      optional: true
    }
  }
}

function usageTracers () {
  return {
    action: {
      type: 'enum',
      enumName: 'TracersAction',
      values: ['on', 'off', 'range'],
      optional: true
    }
  }
}

function usageCreativeFly () {
  return {
    action: {
      type: 'enum',
      enumName: 'CreativeFlyAction',
      values: ['on', 'off', 'speed'],
      optional: true
    }
  }
}

function usageNoClip () {
  return {
    action: {
      type: 'enum',
      enumName: 'NoClipAction',
      values: ['on', 'off', 'speed', 'verticalspeed', 'vertical', 'vspeed', 'v'],
      optional: true
    }
  }
}

function usageSurfaceTp () {
  return {
    action: {
      type: 'enum',
      enumName: 'SurfaceTpAction',
      values: ['set'],
      optional: true
    }
  }
}

module.exports = {
  TOGGLE,
  ORE_BLOCK_IDS,
  ORE_SHORT_NAMES,
  STORAGE_TYPE_IDS,
  TRACER_COLORS,
  allBlockIds,
  usageToggle,
  usageOreBlock,
  usageAllBlocks,
  usageOreEsp,
  usageStorageEsp,
  usageConfig,
  usageTracers,
  usageCreativeFly,
  usageNoClip,
  usageSurfaceTp
}