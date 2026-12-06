'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { EYE_HEIGHT, bindAuthPipeline, sendClientMovePlayer } = require('../core/auth-pipeline.cjs')

const DEFAULT_HSPEED = 2.0
const DEFAULT_VSPEED = 1.5

function sendFlyAbilities (player, flying) {
  const rid = player?._runtimeId
  if (rid == null) return
  const hSpeed = Math.max(0.2, Math.min(10, Number(player._flyHSpeed) || DEFAULT_HSPEED))
  const vSpeed = Math.max(0.2, Math.min(10, Number(player._flyVSpeed) || DEFAULT_VSPEED))
  const flySpeed = flying ? Math.min(0.45, hSpeed * 0.05) : 0.05
  const verticalFlySpeed = flying ? Math.min(1.0, vSpeed * 0.14) : 0.05
  try {
    player.queue('update_abilities', {
      entity_unique_id: BigInt(rid),
      permission_level: 'member',
      command_permission: 'normal',
      abilities: [{
        type: 'base',
        allowed: {
          build: true, mine: true, doors_and_switches: true, open_containers: true,
          attack_players: true, attack_mobs: true, operator_commands: false,
          teleport: false, invulnerable: false, flying: true, may_fly: true,
          instant_build: false, lightning: false, fly_speed: true, walk_speed: true,
          muted: false, world_builder: false, no_clip: false, privileged_builder: false,
          vertical_fly_speed: true
        },
        enabled: {
          build: true, mine: true, doors_and_switches: true, open_containers: true,
          attack_players: true, attack_mobs: true, operator_commands: false,
          teleport: false, invulnerable: false, flying: !!flying, may_fly: !!flying,
          instant_build: false, lightning: false, fly_speed: true, walk_speed: true,
          vertical_fly_speed: !!flying,
          muted: false, world_builder: false, no_clip: false, privileged_builder: false
        },
        fly_speed: flySpeed,
        vertical_fly_speed: verticalFlySpeed,
        walk_speed: 0.10000000149011612
      }]
    })
  } catch (_) {}
}

function setFlyState (player, enabled) {
  player._flyEnabled = !!enabled
  player._flyFlying = !!enabled
  if (enabled) {
    player._proxyFlyPos = player._proxyServerPos
      ? { ...player._proxyServerPos }
      : (player._proxyClientPos ? { ...player._proxyClientPos } : null)
    player._flyHoverTicks = 0
  } else {
    player._proxyFlyPos = null
  }
  sendFlyAbilities(player, !!enabled)
}

module.exports = {
  name: 'Fly',
  description: 'Server-authoritative survival/creative flight with anti-kick hover bypass.',
  category: 'Movement',
  setFlyState,
  sendFlyAbilities,
  onPlayer (player) {
    bindAuthPipeline(player)
    if (player._flyBound) return
    player._flyBound = true
    if (player._flyEnabled === undefined) player._flyEnabled = false
    if (player._flyAntiborder === undefined) player._flyAntiborder = false
    if (player._flyHSpeed === undefined) player._flyHSpeed = DEFAULT_HSPEED
    if (player._flyVSpeed === undefined) player._flyVSpeed = DEFAULT_VSPEED
    player._flyFlying = !!player._flyEnabled
    player._flyHoverTicks = 0

    player.on('clientbound', (data) => {
      if (data.name === 'respawn' || data.name === 'change_dimension') {
        if (player._flyEnabled) {
          setTimeout(() => sendFlyAbilities(player, true), 350)
        }
      }
      // If server tries to revoke may_fly while Fly is enabled, re-assert client abilities
      if (data.name === 'update_abilities' && player._flyEnabled && player._flyFlying) {
        setTimeout(() => {
          if (player._flyEnabled) sendFlyAbilities(player, true)
        }, 50)
      }
    })

    player.on('serverbound', (data) => {
      if (data.name !== 'player_auth_input' || !data.params || player._runtimeId == null) return
      if (!player._flyEnabled || !player._flyFlying) return
      // Yield position control if TP-Mine currently owns movement
      if (player._tpmineEnabled && player._tpmineActiveHijack) return

      const params = data.params
      const flags = params.input_data || {}
      const hSpeed = Math.max(0.2, Math.min(10, Number(player._flyHSpeed) || DEFAULT_HSPEED))
      const vSpeed = Math.max(0.2, Math.min(10, Number(player._flyVSpeed) || DEFAULT_VSPEED))

      const curClientFeet = params.position
        ? { x: params.position.x, y: params.position.y - EYE_HEIGHT, z: params.position.z }
        : (player._proxyFlyPos || player._proxyServerPos || { x: 0, y: 64, z: 0 })

      if (!player._proxyFlyPos) player._proxyFlyPos = { ...curClientFeet }
      const prev = player._proxyFlyPos

      // Vertical velocity from jump / sneak / fly ascend-descend
      let vy = 0
      const up = !!(flags.ascend || flags.jumping || flags.want_up || flags.jump_current_raw)
      const down = !!(flags.descend || flags.sneaking || flags.want_down || flags.sneak_current_raw)
      if (up && !down) vy = vSpeed * 0.36
      else if (down && !up) vy = -vSpeed * 0.36

      // Anti-kick hover micro-pulse every 18 ticks to reset server idle-fly timer
      player._flyHoverTicks = (player._flyHoverTicks || 0) + 1
      if (vy === 0) {
        if (player._flyHoverTicks % 18 === 0) vy = -0.032
        else if (player._flyHoverTicks % 18 === 1) vy = 0.032
      }

      const yawRad = (Number(params.yaw) || 0) * Math.PI / 180
      const mv = params.move_vector || { x: 0, z: 0 }
      const fwd = Number(mv.z) || 0
      const strafe = Number(mv.x) || 0
      let vx = 0
      let vz = 0
      const mag = Math.hypot(fwd, strafe)
      if (mag > 0.05) {
        const nf = fwd / mag
        const ns = strafe / mag
        const stepH = hSpeed * 0.38
        vx = (-Math.sin(yawRad) * nf - Math.cos(yawRad) * ns) * stepH
        vz = (Math.cos(yawRad) * nf - Math.sin(yawRad) * ns) * stepH
      }

      let nx = prev.x + vx
      let ny = prev.y + vy
      let nz = prev.z + vz

      // Blend smoothly with client position if client already has native creative-fly velocity
      if (Math.hypot(curClientFeet.x - prev.x, curClientFeet.z - prev.z) < 2.2) {
        nx = curClientFeet.x
        nz = curClientFeet.z
      }
      if (Math.abs(curClientFeet.y - prev.y) < 1.8 && Math.abs(vy) < 0.05) {
        ny = curClientFeet.y + vy
      }

      if (player._flyAntiborder) {
        nx = Math.max(1, Math.min(1199, nx))
        nz = Math.max(1, Math.min(1199, nz))
      }

      const dx = nx - prev.x
      const dy = ny - prev.y
      const dz = nz - prev.z
      player._proxyFlyPos = { x: nx, y: ny, z: nz }
      player._proxyServerPos = { x: nx, y: ny, z: nz }

      params.position = { x: nx, y: ny + EYE_HEIGHT, z: nz }
      params.delta = { x: dx, y: dy, z: dz }

      // Strip spurious jump flags when stationary-hovering so AC doesn't flag fake jumps
      if (flags.jumping && !up) flags.jumping = false
      if (flags.start_jumping && !up) flags.start_jumping = false

      // Re-sync client only if client drifted visibly from proxy flight position
      const drift = Math.hypot(curClientFeet.x - nx, curClientFeet.y - ny, curClientFeet.z - nz)
      if (drift > 1.25) {
        sendClientMovePlayer(player, { x: nx, y: ny, z: nz }, { pitch: params.pitch, yaw: params.yaw }, 'normal', false)
      }
    })
  },
  onEnable () {
    registerCommand('fly', 'Toggle smooth server-authoritative flight', (player, args) => {
      const action = (args[0] || '').toLowerCase()
      const val = parseFloat(args[1])
      if (action === 'on' || action === 'off') {
        setFlyState(player, action === 'on')
        return sendMessage(player, theme.toggle('Fly', player._flyEnabled))
      }
      if (action === 'hspeed' || action === 'vspeed') {
        if (isNaN(val) || val <= 0 || val > 10) return sendMessage(player, theme.error('Speed must be 0.2 - 10'))
        if (action === 'hspeed') player._flyHSpeed = val
        else player._flyVSpeed = val
        if (player._flyEnabled) sendFlyAbilities(player, true)
        return sendMessage(player, theme.line('Fly', `${action} set to §f${val}`))
      }
      if (action === 'antiborder') {
        player._flyAntiborder = !player._flyAntiborder
        return sendMessage(player, theme.line('Fly', `Antiborder: ${player._flyAntiborder ? 'ON' : 'OFF'}`))
      }
      setFlyState(player, !player._flyEnabled)
      sendMessage(player, theme.toggle('Fly', player._flyEnabled))
    }, {
      action: { type: 'enum', enumName: 'FlyAction', values: ['on', 'off', 'hspeed', 'vspeed', 'antiborder'], optional: true },
      value: { type: 'float', optional: true }
    })
  }
}