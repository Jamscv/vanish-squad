'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const CACHE_SUFFIXES = ['msal', 'live', 'sisu', 'xbl', 'bed', 'mca', 'mcs', 'pfb']

function getAuthDir (config) {
  const rel = config?.get?.('profilesFolder') || './auth_tokens'
  return path.resolve(path.join(__dirname, '..'), rel)
}

function authHash (name) {
  return crypto.createHash('sha1')
    .update(name ?? '', 'binary')
    .digest('hex')
    .substr(0, 6)
}

function keyVariants (key) {
  const k = String(key || '').trim()
  if (!k) return []
  const out = [k]
  const lower = k.toLowerCase()
  if (lower !== k) out.push(lower)
  return out
}

function readLiveToken (key, dir) {
  for (const variant of keyVariants(key)) {
    try {
      const raw = JSON.parse(fs.readFileSync(
        path.join(dir, `${authHash(variant)}_live-cache.json`),
        'utf8'
      ))
      const t = raw?.token || raw
      if (t && typeof t === 'object' && t.refresh_token) return t
    } catch (e) { /* try next */ }
  }
  return null
}

function hasLiveToken (key, dir) {
  return !!readLiveToken(key, dir)
}

/** Match bedrock-protocol Relay upstream auth username. */
function upstreamAuthKey (player, offline) {
  const name = String(player?.profile?.name || '').trim()
  const xuid = String(player?.profile?.xuid || '').trim()
  if (offline) return name || 'player'
  if (xuid && xuid !== '0') return xuid
  return name || 'player'
}

function hasAuthCache (player, profilesFolder, offline = false) {
  const dir = path.resolve(profilesFolder || path.join(__dirname, '..', 'auth_tokens'))
  const key = upstreamAuthKey(player, offline)
  if (hasLiveToken(key, dir)) return true
  const name = String(player?.profile?.name || '').trim()
  if (name && name !== key) return hasLiveToken(name, dir)
  return false
}

function mirrorAuthCache (fromKey, toKey, dir) {
  const from = String(fromKey || '').trim()
  const to = String(toKey || '').trim()
  if (!from || !to || from === to) return
  const fromHash = authHash(from)
  const toHash = authHash(to)
  if (fromHash === toHash) return
  for (const suffix of CACHE_SUFFIXES) {
    const src = path.join(dir, `${fromHash}_${suffix}-cache.json`)
    const dst = path.join(dir, `${toHash}_${suffix}-cache.json`)
    try {
      if (fs.existsSync(src)) fs.copyFileSync(src, dst)
    } catch (e) {}
  }
}

module.exports = {
  getAuthDir,
  authHash,
  hasLiveToken,
  hasAuthCache,
  upstreamAuthKey,
  mirrorAuthCache,
  readLiveToken
}