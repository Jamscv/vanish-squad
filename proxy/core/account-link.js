'use strict'

const XUID_PATTERN = /^[1-9]\d{0,19}$/

function verifiedXuid (player) {
  if (player?.authentication?.authenticated !== true) return null
  const profileXuid = player?.profile?.xuid
  const identityXuid = player?.userData?.XUID
  const xuid = String(profileXuid || identityXuid || '')
  if (!XUID_PATTERN.test(xuid)) return null
  if (profileXuid && String(profileXuid) !== xuid) return null
  if (identityXuid && String(identityXuid) !== xuid) return null
  return xuid
}

function hasVerifiedAccount (player) {
  return verifiedXuid(player) !== null
}

function requireVerifiedAccount (player) {
  const xuid = verifiedXuid(player)
  if (!xuid) throw new Error('Se requiere una sesión Microsoft/Xbox autenticada con XUID verificado.')
  return xuid
}

module.exports = { XUID_PATTERN, verifiedXuid, hasVerifiedAccount, requireVerifiedAccount }
