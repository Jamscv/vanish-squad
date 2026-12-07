'use strict'

const { sendMessage } = require('./chat-commands')

function uuidKey (value) {
  if (value == null) return ''
  return String(value).replace(/[{}-]/g, '').toLowerCase()
}

function playerName (record) {
  return String(record?.username || record?.display_name || record?.name || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 32)
}

function playerRecords (params) {
  const records = params?.records?.records || params?.records
  return Array.isArray(records) ? records : []
}

function actionOf (record, params) {
  const action = record?.type ?? params?.type ?? params?.action
  if (action === 'add' || action === 1) return 'add'
  if (action === 'remove' || action === 0) return 'remove'
  return null
}

module.exports = {
  name: 'JoinMessage',
  description: 'Announce players joining and leaving the server',

  onPlayer (player) {
    const online = new Map()
    const selfUuid = uuidKey(player.profile?.uuid)
    let spawned = false

    player.on('clientbound', (data) => {
      if (data.name === 'play_status' && data.params?.status === 'player_spawn') {
        // The first player_list packets seed the roster. Announce only changes
        // after this player's initial world/spawn synchronization completes.
        spawned = true
        return
      }

      if (data.name !== 'player_list') return
      for (const record of playerRecords(data.params)) {
        const uuid = uuidKey(record?.uuid)
        if (!uuid || uuid === selfUuid) continue

        const action = actionOf(record, data.params)
        if (action === 'add') {
          const name = playerName(record)
          if (!name) continue
          const alreadyOnline = online.has(uuid)
          online.set(uuid, name)
          if (spawned && !alreadyOnline) sendMessage(player, `Entró al servidor: ${name}`)
        } else if (action === 'remove') {
          const name = online.get(uuid) || playerName(record)
          online.delete(uuid)
          if (spawned && name) sendMessage(player, `Salió del servidor: ${name}`)
        }
      }
    })
  }
}
