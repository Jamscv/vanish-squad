'use strict'

// Invoke the modules' existing commands; never mutate protocol state here.
const number = (id, flag, min, max, step = 1) => ({ id, flag, type: 'number', min, max, step })
const typeMap = (source, flag) => ({ id: 'types', flag, type: 'typeMap', source })
const typeOptions = source => require(`../modules/${source}`).typeOptions
const controls = Object.freeze({
  aimbot: { kind: 'switch', flag: '_aimbotEnabled', command: 'aimbot', settings: [number('range', '_aimbotRange', 1, 32), number('smooth', '_aimbotSmooth', 1, 180)] },
  killaura: { kind: 'switch', flag: '_kaEnabled', command: 'killaura', settings: [number('range', '_kaRange', 3, 10, 0.5), number('cps', '_kaCps', 1, 20)] },
  fullbright: { kind: 'switch', flag: '_fbEnabled', command: 'fullbright', settings: [] },
  automine: { kind: 'switch', flag: '_amEnabled', command: 'automine', toggleArgs: true, settings: [
    typeMap('automine', '_amTypes'),
    number('radius', '_amRadius', 8, 128, 4),
    number('minVein', '_amMinVein', 1, 64),
    number('walkSpeed', '_amWalkSpeed', 0.12, 0.6, 0.04),
    number('distance', '_amMiningDistance', 2.5, 5, 0.1),
    number('minHealth', '_amMinHealth', 1, 20),
    { id: 'autoEat', flag: '_amAutoEat', type: 'boolean' },
    { id: 'autoCollect', flag: '_amAutoCollect', type: 'boolean' }
  ] },
  tpmine: { kind: 'switch', flag: '_tpmineEnabled', command: 'tpmine', toggleArgs: true, settings: [
    number('radius', '_tpmineRadius', 8, 128, 4),
    number('hop', '_tpmineTpHop', 1, 6, 0.5),
    number('minVein', '_tpmineMinVein', 1, 64),
    number('distance', '_tpmineMiningDistance', 2.5, 5, 0.1),
    number('minHealth', '_tpmineMinHealth', 1, 20),
    { id: 'autoCollect', flag: '_tpmineAutoCollect', type: 'boolean' }
  ] },
  lifeboatmode: { kind: 'service', command: 'lifeboatmode', actions: [{ id: 'diagnose', label: 'Diagnose relay', fields: [] }] },
  arraylist: { kind: 'switch', flag: '_arraylistEnabled', command: 'arraylist', toggleArgs: true, settings: [] },
  nofall: { kind: 'switch', flag: '_nofallEnabled', command: 'nofall', toggleArgs: true, settings: [] },
  radar: { kind: 'switch', flag: '_radarEnabled', command: 'radar', settings: [] },
  oreesp: { kind: 'switch', flag: '_oeEnabled', command: 'oreesp', toggleArgs: true, settings: [number('range', '_oeRange', 10, 256), { id: 'filter', flag: '_oeFilter', type: 'text', maxLength: 64, allowEmpty: true }, typeMap('oreesp', '_oeTypes')] },
  storageesp: { kind: 'switch', flag: '_seEnabled', command: 'storageesp', toggleArgs: true, settings: [number('range', '_seRange', 10, 256), { id: 'tracers', flag: '_seTracersEnabled', type: 'boolean' }, typeMap('storageesp', '_seTypes')] },
  tracers: { kind: 'switch', flag: '_tracersEnabled', command: 'tracers', toggleArgs: true, settings: [number('range', '_tracersRange', 10, 200)] },
  joinmessage: { kind: 'switch', flag: '_joinMessageEnabled', command: 'joinmessage', toggleArgs: true, settings: [] },
  tp: { kind: 'action', command: 'tp', actions: [{ id: 'execute', label: 'Teleport', fields: [number('x', null, -30000000, 30000000, null), number('y', null, -64, 320, null), number('z', null, -30000000, 30000000, null)] }] },
  surfacetp: { kind: 'action', command: 'surfacetp', actions: [{ id: 'execute', label: 'Go to Y', fields: [number('y', '_surfaceTpY', -64, 320)] }] },
  blocktp: { kind: 'action', command: 'blocktp', actions: [{ id: 'execute', label: 'Find block', fields: [{ id: 'block', type: 'text', maxLength: 64 }] }, { id: 'cancel', label: 'Cancel', fields: [] }] },
  config: { kind: 'service', command: 'config', actions: [{ id: 'save', label: 'Save', fields: [] }, { id: 'load', label: 'Load', fields: [] }] }
})

function stateFor (player) {
  const state = Object.fromEntries(Object.entries(controls).map(([id, control]) => [id, {
    enabled: control.kind === 'switch' ? player[control.flag] === true : undefined,
    settings: Object.fromEntries((control.settings || []).map(s => [s.id, s.type === 'text' ? player[s.flag] ?? '' : player[s.flag]])),
    ...(id === 'surfacetp' ? { defaultY: player._surfaceTpY ?? 90 } : {}),
    ...(id === 'blocktp' ? { target: player._blockTpTarget || null } : {})
  }]))
  const active = new Set(require('../modules/arraylist').activeModuleNames(player).map(name => name.toLowerCase()))
  for (const mod of require('../modules/loader').discoverModules()) {
    if (!state[mod.id]) state[mod.id] = { enabled: active.has(mod.name.toLowerCase()), settings: {} }
    else if (mod.kind === 'action') state[mod.id].enabled = active.has(mod.name.toLowerCase())
  }
  return state
}

function validField (definition, value) {
  if (definition.type === 'text') return typeof value === 'string' &&
    (value.length > 0 || definition.allowEmpty === true) && value.length <= definition.maxLength && /^[a-z0-9_:]*$/i.test(value)
  if (definition.type === 'boolean') return typeof value === 'boolean'
  if (definition.type === 'typeMap') return value && typeof value === 'object' &&
    typeof value.id === 'string' && typeof value.enabled === 'boolean' &&
    typeOptions(definition.source).some(option => option.id === value.id)
  if (definition.type !== 'number' || typeof value !== 'number' || !Number.isFinite(value) ||
      value < definition.min || value > definition.max) return false
  if (definition.step === null) return true
  const scaled = (value - definition.min) / definition.step
  return Math.abs(scaled - Math.round(scaled)) < 1e-7
}

function apply (player, id, setting, value, runCommand) {
  const control = Object.hasOwn(controls, id) ? controls[id] : null
  if (!control) throw new Error('Module is not connected to the live relay')
  if (setting === 'reset') {
    if (!player._moduleDefaults) throw new Error('Player settings are not ready')
    const defaults = player._moduleDefaults
    if (id === 'surfacetp') runCommand(control.command, ['set', String(defaults._surfaceTpY)])
    else if (control.kind === 'switch') {
      for (const definition of control.settings) {
        const original = defaults[definition.flag]
        if (definition.type === 'typeMap') {
          for (const [id, enabled] of Object.entries(original || {})) {
            apply(player, control.command, definition.id, { id, enabled }, runCommand)
          }
        } else {
          const value = definition.type === 'text' ? original ?? '' : original
          if (validField(definition, value)) apply(player, id, definition.id, value, runCommand)
        }
      }
      apply(player, id, 'enabled', defaults[control.flag] === true, runCommand)
    } else throw new Error('This module has no persistent settings to reset')
  } else if (setting === 'enabled') {
    if (control.kind !== 'switch' || typeof value !== 'boolean') throw new Error('Invalid module state')
    if ((player[control.flag] === true) !== value) runCommand(control.command, control.toggleArgs ? [value ? 'on' : 'off'] : [])
  } else if (setting === 'action') {
    const action = control.actions?.find(a => a.id === value?.id)
    if (!action || typeof value !== 'object' || value === null) throw new Error('Invalid module action')
    const fields = value.fields || {}
    if (Object.keys(fields).some(key => !action.fields.some(field => field.id === key))) throw new Error('Invalid module action')
    const args = action.fields.map(field => {
      if (!validField(field, fields[field.id])) throw new Error('Invalid module action')
      return String(fields[field.id])
    })
    if (id === 'tp' && action.id === 'execute') {
      const position = player._kaLastAuth?.position || player._kaPos
      if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z) ||
          Math.hypot(fields.x - position.x, fields.y - position.y, fields.z - position.z) > 256) {
        throw new Error('Teleport target must be within 256 blocks of the current position')
      }
    }
    runCommand(control.command, action.id === 'execute' ? args : [action.id === 'cancel' ? 'off' : action.id])
  } else {
    if (control.kind !== 'switch') throw new Error('Invalid module setting')
    const definition = control.settings.find(s => s.id === setting)
    if (!definition || !validField(definition, value)) throw new Error('Invalid module setting')
    const args = definition.type === 'boolean' ? [setting, value ? 'on' : 'off']
      : definition.type === 'typeMap' ? [value.id, value.enabled ? 'on' : 'off']
        : [setting, definition.type === 'text' && value === '' ? 'clear' : String(value)]
    const current = definition.type === 'typeMap' ? player[definition.flag]?.[value.id] : player[definition.flag]
    if (current !== (definition.type === 'typeMap' ? value.enabled : value)) runCommand(control.command, args)
  }
  return stateFor(player)[id]
}

module.exports = { controls, stateFor, apply, validField }
