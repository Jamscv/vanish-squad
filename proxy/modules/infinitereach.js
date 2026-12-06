'use strict'

const { registerCommand, sendMessage } = require('./chat-commands')
const theme = require('../core/theme')
const { bindKaEntityTracking, isValidTarget, kaEq } = require('../core/infreach/ka-entities')
const { runLbreachBurst } = require('../core/infreach/lbreach-burst')

const BURST_GUARD_MS = 250

module.exports = {
  name: 'infinitereach',
  description: '100 block killaura',

  onPlayer (player, relay) {
    if (player._infinitereachEnabled === undefined) player._infinitereachEnabled = false
    player._infinitereachDebug = false
    player._infinitereachHitlogs = false
    player._infinitereachReach = 100.0
    player._infinitereachDelay = 250
    player._infinitereachLastAttack = 0
    player._infinitereachGuardUntil = 0

    if (!player._kaEntities) player._kaEntities = new Map()
    bindKaEntityTracking(player)

    player.on('serverbound', (data, des) => {
      if (!player._infinitereachEnabled) return
      
      if (data.name === 'player_action' && data.params && data.params.action === 'start_sprint') {
        des.canceled = true
        return
      }
      
      if (data.name === 'player_auth_input' && data.params) {
        if (data.params.input_data && data.params.input_data.sprinting) {
          data.params.input_data.sprinting = false
        }
        if (Date.now() < player._infinitereachGuardUntil && data.params.delta) {
          data.params.delta.x = 0
          data.params.delta.y = 0
          data.params.delta.z = 0
        }
      }
    })

    player.on('clientbound', (data, des) => {
      if (data.name === 'start_game' && data.params) {
        player._infinitereachRid = data.params.runtime_entity_id
        player._kaRuntimeId = player._infinitereachRid
        return
      }

      if (data.name === 'change_dimension' || data.name === 'transfer' || data.name === 'respawn' || (data.name === 'play_status' && data.params?.status === 'player_spawn')) {
        player._infinitereachGuardUntil = 0
      }

      const myRid = player._infinitereachRid || player._kaRid || player._kaRuntimeId

      if (player._infinitereachEnabled && Date.now() < player._infinitereachGuardUntil) {
        if (data.name === 'move_player' && data.params && kaEq(data.params.runtime_id, myRid)) {
          const live = player._kaPos
          if (live && data.params.position) {
            const pos = data.params.position
            const big = Math.abs(pos.x - live.x) > 200 || Math.abs(pos.y - live.y) > 200 || Math.abs(pos.z - live.z) > 200
            if (!big) {
              des.canceled = true
              return
            }
          }
        }
      }
    })

    player._infinitereachInterval = setInterval(() => {
      if (!player._infinitereachEnabled || !player.upstream) return
      const myRid = player._infinitereachRid || player._kaRid || player._kaRuntimeId
      if (myRid == null) return

      const now = Date.now()
      if (now - player._infinitereachLastAttack < player._infinitereachDelay) return

      let closest = null
      let minDist = player._infinitereachReach

      for (const [rid, ent] of player._kaEntities) {
        const hit = isValidTarget(player, rid, ent, myRid, player._infinitereachReach)
        if (!hit) continue

        if (hit.dist < minDist) {
          minDist = hit.dist
          closest = { rid: hit.rid, x: ent.x, y: ent.y, z: ent.z, name: ent.name || '' }
        }
      }

      if (!closest) return

      player._infinitereachLastAttack = now
      player._infinitereachGuardUntil = now + BURST_GUARD_MS

      const liveStart = player._kaPos
      if (!liveStart) return

      const end = { x: closest.x, y: closest.y, z: closest.z }

      const attacked = runLbreachBurst(player, closest.rid, end, {
        forceBurst: true,
        startPos: liveStart,
        entityMap: player._kaEntities
      })

      if (attacked) {
        if (player._infinitereachDebug) {
          sendMsg(player, theme.line('InfReach', `hit ${closest.name || closest.rid} @ ${minDist.toFixed(1)}m`))
        }
        if (player._infinitereachHitlogs) {
          sendMsg(player, theme.line('InfReach', `hit ${closest.rid}`))
        }
      }
    }, 1000 / 60)

    player.on('close', () => {
      if (player._infinitereachInterval) {
        clearInterval(player._infinitereachInterval)
        player._infinitereachInterval = null
      }
    })
  },

  onEnable (relay) {
    registerCommand('infinitereach', '100 block killaura', (player, args) => {
      const cmd = (args[0] || '').toLowerCase()
      if (cmd === 'range') {
        player._infinitereachReach = parseFloat(args[1]) || 100.0
        sendMsg(player, theme.line('InfReach', `range: §f${player._infinitereachReach}`))
      } else if (cmd === 'debug') {
        player._infinitereachDebug = !player._infinitereachDebug
        sendMsg(player, theme.line('InfReach', `debug: §f${player._infinitereachDebug}`))
      } else if (cmd === 'hitlogs') {
        player._infinitereachHitlogs = !player._infinitereachHitlogs
        sendMsg(player, theme.line('InfReach', `hitlogs: §f${player._infinitereachHitlogs}`))
      } else {

        player._infinitereachEnabled = !player._infinitereachEnabled
        if (!player._infinitereachEnabled) {
          player._infinitereachGuardUntil = 0
        }
        sendMsg(player, theme.toggle('InfReach', player._infinitereachEnabled))
      }
    }, {
      action: {
        type: 'enum',
        enumName: 'InfiniteReachAction',
        values: ['range', 'debug', 'hitlogs'],
        optional: true
      },
      value: {
        type: 'float',
        optional: true
      }
    })
  }
}

function sendMsg (p, t) { sendMessage(p, t) }