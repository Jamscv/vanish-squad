'use strict'

const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

// Asegura que el prebuild Linux de raknet-native funcione incluso si el kernel reporta 4.x en contenedores
function ensureRaknetBinary () {
  try {
    const buildPathHelper = require(path.join(process.cwd(), 'node_modules/raknet-native/helpers/buildPath.js'))
    const expected = buildPathHelper.getPath()
    const linux5 = path.join(process.cwd(), 'node_modules/raknet-native/prebuilds/linux-5-x64/node-raknet.node')
    if (process.platform === 'linux' && !fs.existsSync(expected) && fs.existsSync(linux5)) {
      fs.mkdirSync(path.dirname(expected), { recursive: true })
      fs.copyFileSync(linux5, expected)
    }
  } catch (e) { /* ignorar en otros OS o si ya existe */ }
}

ensureRaknetBinary()

const bedrock = require('bedrock-protocol')
const { Authflow, Titles } = require('prismarine-auth')
const prismarineRegistry = require('prismarine-registry')
const { createWorld } = require('./world.cjs')

const GAME_VERSION = process.env.BEDROCK_VERSION || '1.26.45'

let defaultItemRegistry = null
try { defaultItemRegistry = prismarineRegistry('bedrock_' + GAME_VERSION) } catch (e) {}

const EYE_HEIGHT = 1.62
const AIM_TORSO_DROP = 0.2

function rotToCameraOrientation (pitch, yaw) {
  const pitchRad = pitch * Math.PI / 180
  const yawRad = yaw * Math.PI / 180
  const cosPitch = Math.cos(pitchRad)
  return {
    x: -Math.sin(yawRad) * cosPitch,
    y: -Math.sin(pitchRad),
    z: Math.cos(yawRad) * cosPitch
  }
}

const DATA_DIR = path.join(process.cwd(), '.bot-data')
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })

const DEFAULT_SOURCE_HOST = process.env.BEDROCK_SOURCE_HOST || 'play.lbsg.net'
const DEFAULT_SOURCE_PORT = parseInt(process.env.BEDROCK_SOURCE_PORT || '19132', 10)
const DEFAULT_TRANSFER_TARGET = process.env.BEDROCK_TRANSFER_TARGET || 'sm39'
const DEFAULT_MASTER = process.env.BEDROCK_MASTER || 'SpicyOpticmpc'
const DEFAULT_TELEPORT_COMMAND = process.env.BEDROCK_TELEPORT_COMMAND || '/tpa {player}'

// Registro global compartido entre todos los bots
const botRegistry = new Map()      // account -> gamertag real
const botOnline = new Set()        // accounts activas
const liveBotPositions = new Map() // account -> { x, y, z } en coordenadas de PIES
const squadBots = new Map()        // account -> control api
const squadClaimedOres = new Map() // "x,y,z" -> { account, until }
const squadProtectedBlocks = new Map() // "x,y,z" -> until
const squadHuntIntel = new Map() // nameLower -> { name, pos, byAccount, updatedAt }
const squadCombatIntel = new Map() // byAccount -> { rid, name, pos, updatedAt }
const squadTpaState = { lastWaveAt: 0 }

const STASH_FINDINGS_FILE = path.join(DATA_DIR, 'stashes.json')
const squadStashFindings = new Map() // id -> finding object
let lastStashSaveAt = 0

function loadStashFindingsFromDisk () {
  try {
    if (!fs.existsSync(STASH_FINDINGS_FILE)) return
    const raw = JSON.parse(fs.readFileSync(STASH_FINDINGS_FILE, 'utf8'))
    if (!Array.isArray(raw)) return
    for (const item of raw) {
      if (item && item.id && typeof item.x === 'number' && typeof item.z === 'number') {
        squadStashFindings.set(String(item.id), item)
      }
    }
  } catch (e) { /* ignorar archivo corrupto */ }
}

function saveStashFindingsToDisk (force = false) {
  const now = Date.now()
  if (!force && now - lastStashSaveAt < 1200) return
  lastStashSaveAt = now
  try {
    const arr = Array.from(squadStashFindings.values())
      .sort((a, b) => (b.score || 0) - (a.score || 0) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, 600)
    fs.writeFileSync(STASH_FINDINGS_FILE, JSON.stringify(arr, null, 2))
  } catch (e) { /* ignorar */ }
}

function formatStashTitle (category, counts) {
  const LABELS = {
    chest: 'Cofre',
    trapped_chest: 'Cofre Trampa',
    barrel: 'Barril',
    ender_chest: 'Ender Chest',
    shulker_box: 'Shulker',
    undyed_shulker_box: 'Shulker',
    hopper: 'Tolva',
    dispenser: 'Dispensador',
    dropper: 'Soltador',
    mob_spawner: 'Spawner',
    beacon: 'Beacon',
    enchanting_table: 'Mesa Encant.',
    anvil: 'Yunque',
    chipped_anvil: 'Yunque',
    damaged_anvil: 'Yunque',
    brewing_stand: 'Alambique',
    blast_furnace: 'Alto Horno',
    respawn_anchor: 'Ancla',
    diamond_block: 'Bloque Diamante',
    emerald_block: 'Bloque Esmeralda',
    netherite_block: 'Bloque Netherita',
    gold_block: 'Bloque Oro',
    ancient_debris: 'Ancient Debris',
    diamond_ore: 'Mena Diamante',
    deepslate_diamond_ore: 'Diamante Prof.',
    emerald_ore: 'Mena Esmeralda',
    deepslate_emerald_ore: 'Esmeralda Prof.'
  }
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]).slice(0, 4)
  if (!entries.length) {
    if (category === 'spawner') return 'Spawner detectado'
    if (category === 'valuable') return 'Bloques valiosos'
    if (category === 'base') return 'Base / Utilidades'
    return 'Stash detectado'
  }
  const summary = entries.map(([k, v]) => {
    const clean = String(k).replace(/^.*:/, '')
    const lbl = LABELS[clean] || (clean.includes('shulker') ? 'Shulker' : (clean.includes('bed') ? 'Cama' : clean))
    return `${lbl} x${v}`
  }).join(' · ')
  const prefix = category === 'spawner'
    ? 'Spawner: '
    : (category === 'valuable' ? 'Tesoro: ' : (category === 'ore' ? 'Veta: ' : (category === 'base' ? 'Base: ' : 'Stash: ')))
  return prefix + summary
}

function upsertStashFinding (entry) {
  if (!entry || !entry.id) return { isNew: false, item: null }
  const id = String(entry.id)
  const existing = squadStashFindings.get(id)
  const nowIso = new Date().toISOString()
  if (existing) {
    const mergedCounts = { ...(existing.counts || {}), ...(entry.counts || {}) }
    const totalBlocks = Math.max(existing.totalBlocks || 0, entry.totalBlocks || 0, Object.values(mergedCounts).reduce((s, n) => s + (Number(n) || 0), 0))
    const score = Math.max(existing.score || 0, entry.score || 0)
    const updated = {
      ...existing,
      ...entry,
      counts: mergedCounts,
      totalBlocks,
      score,
      title: entry.title || formatStashTitle(entry.category || existing.category, mergedCounts),
      foundAt: existing.foundAt || nowIso,
      updatedAt: nowIso
    }
    squadStashFindings.set(id, updated)
    saveStashFindingsToDisk(false)
    return { isNew: false, item: updated }
  }
  const created = {
    ...entry,
    id,
    title: entry.title || formatStashTitle(entry.category, entry.counts),
    foundAt: entry.foundAt || nowIso,
    updatedAt: nowIso
  }
  squadStashFindings.set(id, created)
  if (squadStashFindings.size > 600) {
    const oldestKey = squadStashFindings.keys().next().value
    if (oldestKey) squadStashFindings.delete(oldestKey)
  }
  saveStashFindingsToDisk(true)
  return { isNew: true, item: created }
}

function getStashFindings () {
  return Array.from(squadStashFindings.values()).sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.foundAt || 0) || 0
    const tB = Date.parse(b.updatedAt || b.foundAt || 0) || 0
    return tB - tA
  })
}

function clearStashFindings () {
  squadStashFindings.clear()
  saveStashFindingsToDisk(true)
  return []
}

function deleteStashFinding (id) {
  if (!id) return getStashFindings()
  squadStashFindings.delete(String(id))
  saveStashFindingsToDisk(true)
  return getStashFindings()
}

loadStashFindingsFromDisk()

const authRateState = {
  queue: Promise.resolve(),
  nextAllowedAt: 0,
  lastFinishedAt: 0,
  lastBot: null
}

function noteAuthRateLimit (ms = 25000) {
  const target = Date.now() + Math.max(5000, ms)
  if (target > authRateState.nextAllowedAt) {
    authRateState.nextAllowedAt = target
  }
}

function sanitizeAuthErrorMsg (err) {
  const raw = String(err && err.message ? err.message : err || '')
  if (/<(!doctype|html|head|body|style|div)\b/i.test(raw) || /#errorref\s*\{/i.test(raw)) {
    if (/429|too many requests/i.test(raw)) {
      return '429 Too Many Requests (limite temporal de Xbox/Minecraft)'
    }
    const statusMatch = raw.match(/\b(400|401|403|404|429|500|502|503|504)\b[^\r\n<]{0,40}/)
    if (statusMatch) {
      return statusMatch[0].trim() + ' (respuesta HTML del servidor Xbox/Minecraft)'
    }
    return 'Error HTTP temporal del servidor Xbox/Minecraft'
  }
  return raw.replace(/\s*\r?\n\s*/g, ' ').trim()
}

function runInAuthSlot (botKey, fn, abortCheck) {
  const task = async () => {
    if (abortCheck && abortCheck()) throw new Error('AUTH_ABORTED')
    const staggerMs = 4200 + Math.floor(Math.random() * 1400)
    const gapMs = (authRateState.lastBot && authRateState.lastBot !== botKey) ? staggerMs : 450
    const gapTarget = authRateState.lastFinishedAt ? (authRateState.lastFinishedAt + gapMs) : 0
    const waitUntil = Math.max(authRateState.nextAllowedAt, gapTarget)
    while (Date.now() < waitUntil) {
      if (abortCheck && abortCheck()) throw new Error('AUTH_ABORTED')
      await new Promise(r => setTimeout(r, Math.min(1000, Math.max(50, waitUntil - Date.now()))))
    }
    if (abortCheck && abortCheck()) throw new Error('AUTH_ABORTED')
    try {
      return await fn()
    } catch (e) {
      const clean = sanitizeAuthErrorMsg(e)
      if (/429|too many requests|rate.?limit/i.test(clean)) {
        noteAuthRateLimit(25000)
      }
      if (clean !== (e && e.message)) {
        throw new Error(clean)
      }
      throw e
    } finally {
      authRateState.lastBot = botKey
      authRateState.lastFinishedAt = Date.now()
      authRateState.nextAllowedAt = Math.max(authRateState.nextAllowedAt, authRateState.lastFinishedAt + 450)
    }
  }
  const chained = authRateState.queue.then(task, task)
  authRateState.queue = chained.catch(() => {})
  return chained
}

const U_SLOTS = [
  { b: 2.0, s: 0.0 },   // #1 Centro atras
  { b: 2.3, s: -1.7 },  // #2 Atras izquierda
  { b: 2.3, s: 1.7 },   // #3 Atras derecha
  { b: 1.5, s: -3.0 },  // #4 Flanco izquierdo
  { b: 1.5, s: 3.0 },   // #5 Flanco derecho
  { b: 3.6, s: -1.0 },  // #6 Segunda linea izq
  { b: 3.6, s: 1.0 },   // #7 Segunda linea der
  { b: 3.2, s: -2.8 },  // #8 Segunda linea flanco izq
  { b: 3.2, s: 2.8 },   // #9 Segunda linea flanco der
  { b: 2.2, s: -4.2 },  // #10 Ala izq exterior
  { b: 2.2, s: 4.2 },   // #11 Ala der exterior
  { b: 4.6, s: 0.0 }    // #12 Retaguardia centro
]
const COMBAT_HIT_REACH = 8.0
const COMBAT_STRAFE_ANGULAR_SPEED = 0.00024

const NON_LIVING_TYPES = [
  'item', 'xp_orb', 'arrow', 'thrown_trident', 'snowball', 'egg', 'ender_pearl',
  'fireball', 'small_fireball', 'wither_skull', 'tnt', 'falling_block',
  'armor_stand', 'boat', 'chest_boat', 'minecart', 'area_effect_cloud',
  'lightning_bolt', 'fishing_hook', 'eye_of_ender_signal', 'painting', 'leash_knot'
]
const PASSIVE_MOBS = [
  'sheep', 'chicken', 'cow', 'pig', 'rabbit', 'horse', 'donkey', 'mule', 'llama',
  'goat', 'cat', 'wolf', 'parrot', 'villager', 'wandering_trader', 'bat', 'fish',
  'cod', 'salmon', 'pufferfish', 'tropicalfish', 'squid', 'glow_squid', 'dolphin',
  'turtle', 'bee', 'axolotl', 'fox', 'panda', 'ocelot', 'camel', 'sniffer', 'armadillo', 'allay', 'frog', 'tadpole'
]
const HOSTILE_MOBS = [
  'zombie', 'creeper', 'skeleton', 'spider', 'witch', 'enderman', 'drowned',
  'husk', 'stray', 'phantom', 'pillager', 'vindicator', 'ravager', 'evoker',
  'vex', 'slime', 'magma_cube', 'blaze', 'cave_spider', 'zombie_villager',
  'piglin', 'piglin_brute', 'hoglin', 'zoglin', 'warden', 'bogged', 'breeze',
  'silverfish', 'endermite', 'guardian', 'elder_guardian', 'shulker', 'ghast', 'wither_skeleton'
]

const DEVICE_PROFILES = {
  auto: {
    key: 'auto',
    label: 'Automático (Rotación por bot)',
    deviceOS: 1,
    deviceModel: 'Samsung SM-S928B',
    inputMode: 2,
    interactionModel: 0,
    uiProfile: 1,
    icon: 'smartphone'
  },
  android: {
    key: 'android',
    label: 'Android (Galaxy S24 Ultra)',
    deviceOS: 1,
    deviceModel: 'Samsung SM-S928B',
    inputMode: 2,
    interactionModel: 0,
    uiProfile: 1,
    icon: 'smartphone'
  },
  ios: {
    key: 'ios',
    label: 'iOS (iPhone 15 Pro Max)',
    deviceOS: 2,
    deviceModel: 'iPhone16,2',
    inputMode: 2,
    interactionModel: 0,
    uiProfile: 1,
    icon: 'apple'
  },
  laptop: {
    key: 'laptop',
    label: 'Laptop / PC (Windows 11)',
    deviceOS: 7,
    deviceModel: 'ASUS ROG Strix G16 G614',
    inputMode: 1,
    interactionModel: 2,
    uiProfile: 0,
    icon: 'laptop'
  },
  switch: {
    key: 'switch',
    label: 'Nintendo Switch (OLED)',
    deviceOS: 12,
    deviceModel: 'Nintendo Switch',
    inputMode: 3,
    interactionModel: 1,
    uiProfile: 0,
    icon: 'gamepad-2'
  },
  ps5: {
    key: 'ps5',
    label: 'PlayStation 5',
    deviceOS: 11,
    deviceModel: 'PlayStation 5 CFI-1200',
    inputMode: 3,
    interactionModel: 1,
    uiProfile: 0,
    icon: 'tv'
  }
}

const DEFAULT_SLOT_DEVICES = ['android', 'laptop', 'ios', 'switch', 'ps5']

function getAccountDeviceConfigPath (account) {
  return path.join(DATA_DIR, 'device-' + account + '.json')
}

function loadAccountDevice (account) {
  try {
    const file = getAccountDeviceConfigPath(account)
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && parsed.profile) return parsed
    }
  } catch {}
  return null
}

function saveAccountDevice (account, data) {
  try {
    const file = getAccountDeviceConfigPath(account)
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
  } catch {}
}

function resolveDeviceProfile (account, chosenKey = 'auto') {
  const slotIdx = slotIndexForAccount(account)
  let effectiveKey = chosenKey
  if (!effectiveKey || effectiveKey === 'auto') {
    effectiveKey = DEFAULT_SLOT_DEVICES[slotIdx % DEFAULT_SLOT_DEVICES.length] || 'android'
  }
  const base = DEVICE_PROFILES[effectiveKey] || DEVICE_PROFILES.android
  const saved = loadAccountDevice(account)
  const sameEffective = saved && saved.effectiveKey === effectiveKey
  const deviceId = (saved && saved.deviceId) || crypto.randomUUID()
  const deviceModel = (sameEffective && saved.deviceModel) || base.deviceModel

  if (!saved || saved.profile !== chosenKey || saved.effectiveKey !== effectiveKey || saved.deviceOS !== base.deviceOS) {
    saveAccountDevice(account, {
      profile: chosenKey || 'auto',
      effectiveKey,
      deviceId,
      deviceModel,
      deviceOS: base.deviceOS,
      inputMode: base.inputMode,
      updatedAt: Date.now()
    })
  }

  return {
    profile: chosenKey || 'auto',
    effectiveKey,
    label: base.label,
    deviceOS: base.deviceOS,
    deviceModel,
    deviceId,
    inputMode: base.inputMode,
    interactionModel: base.interactionModel,
    uiProfile: base.uiProfile,
    icon: base.icon
  }
}

function getActiveSquadInfo (account) {
  const pool = botOnline.has(account)
    ? Array.from(botOnline)
    : Array.from(squadBots.keys())
  const sorted = pool.slice().sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const idx = sorted.indexOf(account)
  if (idx >= 0) return { idx, total: Math.max(1, sorted.length) }
  const m = String(account).match(/(\d+)$/)
  const fallback = m ? Math.max(0, parseInt(m[1], 10) - 1) : 0
  return { idx: fallback, total: Math.max(1, sorted.length || 1) }
}

function slotIndexForAccount (account) {
  return getActiveSquadInfo(account).idx
}

function getSquadCombatAngle (account, now = Date.now()) {
  const { idx, total } = getActiveSquadInfo(account)
  const sharedOrbitPhase = now * COMBAT_STRAFE_ANGULAR_SPEED
  return sharedOrbitPhase + ((2 * Math.PI * idx) / Math.max(1, total))
}

function createBot (opts = {}) {
  const account = String(opts.account || 'bot1')
  const botName = String(opts.name || ('Vanish-' + account))
  const CONFIG_FILE = path.join(DATA_DIR, 'config-' + account + '.json')

  let authflow = null
  let authCacheDir = null
  let authHandshakeInProgress = false
  let authSessionId = 0
  let authRetries = 0
  const MAX_AUTH_RETRIES = 4
  let client = null
  let world = createWorld(GAME_VERSION)
  let connectRetries = 0
  let destRetries = 0
  let autoRejoins = 0
  let autoRejoinTimer = null
  let transferRetryTimer = null
  let errorRetryTimer = null
  let connWatchdogTimer = null
  let stableJoinTimer = null
  let lastServerPacketAt = 0
  let lastChatSentAt = 0
  let pixelBuildTimer = null
  let pixelBuildQueue = null
  let manuallyStopped = false
  let transferRetries = 0

  const logs = []
  function addLog (level, text) {
    const rawStr = String(text)
    const cleanText = (/<(!doctype|html|head|body|style|div)\b/i.test(rawStr) || /#errorref\s*\{/i.test(rawStr))
      ? sanitizeAuthErrorMsg(rawStr)
      : rawStr
    const entry = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      ts: new Date().toISOString(),
      level,
      text: cleanText
    }
    logs.push(entry)
    if (logs.length > 90) logs.shift()
    console.log('[' + account + '][' + level + '] ' + cleanText)
  }

  const state = {
    status: 'offline', // offline | connecting | joined | transferring | teleporting | done | error
    phase: 'idle',
    server: null,
    transferSent: false,
    transferTarget: DEFAULT_TRANSFER_TARGET,
    teleportPlayer: DEFAULT_MASTER,
    transferDestination: null,
    lastSource: { host: DEFAULT_SOURCE_HOST, port: DEFAULT_SOURCE_PORT },
    lastAction: 'Listo para conectar',
    profile: null,
    authCode: null // { url, code, createdAt }
  }

  const COMBAT_KEEP_DISTANCE = 5.0
  const companion = {
    master: DEFAULT_MASTER,
    teleportCommand: DEFAULT_TELEPORT_COMMAND,
    follow: true,
    wander: false,
    attack: true,
    attackMobs: false,
    followFormation: true,
    constructorFormation: false,
    autoArmor: true,
    autoP4: false,
    autoEff5: false,
    useSword: true,
    autoEat: true,
    tpAura: true,
    tpAuraFly: false,
    tpAuraRange: 24,
    flyHorizontalSpeed: 1.0,
    flyVerticalSpeed: 0.5,
    flyGlide: -0.02,
    killauraReach: false,
    killauraReachMode: 0,
    killauraReachSpeed: 1.6,
    killauraReachRange: 10.5,
    beastMode: false,
    beastSpeedBoost: 1.55,
    beastSafeHorizCap: 2.8,
    beastSafeVertCap: 1.35,
    beastOrbitAngle: 0,
    beastOrbitDir: (slotIndexForAccount(account) % 2 === 0 ? 1 : -1),
    beastLastFlipAt: 0,
    beastSawPhase: 0,
    beastTargetRid: null,
    beastTargetName: null,
    beastTargetLastPos: null,
    beastTargetLastAt: 0,
    beastReturning: false,
    beastReturnUntil: 0,
    beastLastKillAt: 0,
    masterLastPos: null,
    masterLastAt: 0,
    valuePaipy: 0.0,
    canMove: 1,
    reverseTrick: 0,
    lastReachEyePos: null,
    lastReachEyeAt: 0,
    noFall: true,
    noFallMode: 'lifeboat',
    disabler: false,
    disablerMode: 'lifeboat',
    smStashFinder: false,
    smStashFinderPatrol: false,
    manualGoto: null,
    lastStashScanAt: 0,
    aggression: 4,
    keepDistance: 2.5,
    attackRadius: 6,
    exclude: [],
    autoEscape: false,
    escapeHp: 3,
    escapeCommand: '/hub',
    autoTpa: true,
    autoCaveRescue: true,

    tpMine: false,
    tpMineTp: true,
    tpMineLifeboatSafeWalk: true,
    tpMineLifeboatTest: true,
    tpMineOres: ['all'],
    tpMineRadius: 48,
    tpMineDeliverThreshold: 16,
    tpMineState: 'idle',
    tpMineMinedCount: 0,
    tpMineTarget: null,
    tpMineStandTarget: null,
    tpMineLastSafePos: null,
    tpMineBreakJob: null,
    tpMinePendingBlocks: [],
    tpMineSkipUntil: new Map(),
    tpMinePickupQueue: [],
    tpMinePickupUntil: 0,
    tpMinePickupArrivedAt: 0,
    tpMineLastPickupPos: null,
    tpMineDeliverRequested: false,
    tpMineLastDropAt: 0,
    dropAllRequested: false,
    dropAllLastAt: 0,
    dropAllSkipSlots: new Set(),
    dropSlotAttempts: new Map(),
    tpMineMoveStartedAt: 0,
    tpMineLastSubchunkAt: 0,
    tpMineExploreTarget: null,
    tpMineExploreUntil: 0,
    tpMineLastJunkAt: 0,
    tpMineProtectedHits: 0,
    tpMineSpawnPos: null,
    tpMineBestDist: 9999,
    tpMineEscapingProtectionUntil: 0,
    tpMineTpCooldownUntil: 0,
    tpMineCooldownUntil: 0,
    tpMineVeinQueue: [],
    tpGuardUntil: 0,
    tpGuardOrigin: null,
    tpGuardDest: null,
    tpFlyStrippedForBurst: false,
    tpMineTpHop: 4.5,
    tpMineCorrectionTimes: [],
    tpMineSolidSince: 0,
    tpMinePathBlockedAt: 0,
    tpMineBreakAttempts: new Map(),
    isSuffocatingNow: false,
    tpMineLastSetbackAt: 0,
    tpMineForceDigUntil: 0,
    tpMineEscapeRetryCooldownUntil: 0,
    tpMineLastEscapeAt: 0,
    lastCorrectionAt: 0,
    deviceProfile: 'auto',
    deviceInfo: null,
    lastTokenRefreshAt: 0,
    huntPlayer: '',
    huntFly: false,
    huntMapSize: 1100,
    huntWaypoints: [],
    huntWaypointIdx: 0,
    huntBoundsKey: '',
    huntCompletedLoops: 0,
    huntLastSubchunkAt: 0,
    huntAirTicks: 0,
    huntWpStartedAt: 0,
    confirmedDestWorld: false,

    feetPos: null,
    spawned: false,
    velY: 0,
    groundBaselineY: null,
    onGround: true,
    wasAirDescending: false,
    wasSprinting: false,
    fallDistance: 0,
    skipMoveTicks: 0,
    botYaw: 0,
    botPitch: 0,
    botRuntimeId: null,
    authTick: 0n,
    lastAuthInputPacket: null,
    authInputOn: true,
    authTeleports: 0,
    spawnGraceUntil: 0,

    walkTarget: null,
    lookTarget: null,
    attackTarget: null,
    manualControl: false,
    manualInput: {
      forward: 0,
      strafe: 0,
      jump: false,
      sprint: false,
      sneak: false,
      yaw: 0,
      pitch: 0,
      fly: false,
      updatedAt: 0
    },
    lastAttackAt: 0,
    tpAuraPhase: 0,
    tpAuraPhaseAt: 0,
    tpAuraDir: (slotIndexForAccount(account) % 2 === 0 ? 1 : -1),
    tpAuraStepCount: 0,
    tpAuraDampenUntil: 0,
    flyCooldownUntil: 0,
    flyCorrectionTimes: [],
    lastHurtAt: 0,
    detourDir: 1,
    detourUntil: 0,
    stallMs: 0,
    lastDistToTarget: null,
    lastWtPos: null,
    jumpCooldownUntil: 0,
    requestedSubchunks: new Set(),
    predictedBlocks: new Map(),
    lastPixelBuildSummary: null,

    inventory: new Map(),
    armorInventory: new Map(),
    invContainer: null,
    armorContainer: null,
    inventoryOpen: false,
    itemNamesById: new Map(),
    serverAuthInventory: true,
    serverAuthBlockBreaking: true,
    useSplitContainers: false,
    armorStrategy: 0,
    armorFailCount: 0,
    armorCooldownUntil: 0,
    nextItemRequestId: -1,
    armorAttemptAt: {},
    armorClickTriedAt: {},
    pendingStackRequests: new Map(),
    swapCooldownUntil: 0,
    selectedSlot: 0,
    weaponSlot: null,
    pickaxeSlot: null,
    equippedArmor: {},
    botHealth: 20,
    botHunger: 20,
    eatingUntil: 0,
    eatCooldownUntil: 0,
    eatingSlot: null,
    eatingItem: null,
    eatingStartedAt: 0,
    eatingInitialHunger: 20,
    eatingInitialHealth: 20,
    eatingInitialCount: 0,
    eatingCompletedByServer: false,
    startUsingItemTicks: 0,
    attackPausedUntil: 0,
    escaped: false,
    missingTicks: 0,
    lastAutoTpa: 0,
    lastTpa: 0,
    lastRescueTpaAt: 0,
    rescueFlyUntil: 0,
    masterOfflineUntil: 0,
    correctionsCount: 0,
    ownMoveCount: 0,
    lastOwnMoveAt: null,
    masterStableYaw: null,

    players: new Map(),
    entities: new Map(),
    positions: new Map(),
    posAt: new Map(),
    velocities: new Map(),
    rotations: new Map(),
    uniqueIdToRuntimeId: new Map(),
    playerUuids: new Map(),
    serverPlayers: new Map()
  }

  function cleanEmptyAuthFiles (dir) {
    try {
      if (!fs.existsSync(dir)) return
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue
        try {
          const fp = path.join(dir, f)
          const st = fs.statSync(fp)
          if (st.size <= 4) fs.unlinkSync(fp)
        } catch {}
      }
    } catch {}
  }

  function resolveAuthDir () {
    const localDir = path.join(DATA_DIR, 'auth', account)
    const legacyVanish = path.join(os.homedir(), '.minecraft-bot', 'Vanish', account)
    const legacyBot1 = path.join(os.homedir(), '.minecraft-bot', 'VanishBot')
    try {
      if (fs.existsSync(localDir) && fs.readdirSync(localDir).some(f => f.endsWith('.json'))) {
        cleanEmptyAuthFiles(localDir)
        return { dir: localDir, identifier: botName }
      }
      if (account === 'bot1' && fs.existsSync(legacyBot1) && fs.readdirSync(legacyBot1).some(f => f.endsWith('.json'))) {
        return { dir: legacyBot1, identifier: 'VanishBot' }
      }
      if (fs.existsSync(legacyVanish) && fs.readdirSync(legacyVanish).some(f => f.endsWith('.json'))) {
        fs.mkdirSync(localDir, { recursive: true })
        for (const f of fs.readdirSync(legacyVanish)) {
          fs.copyFileSync(path.join(legacyVanish, f), path.join(localDir, f))
        }
        cleanEmptyAuthFiles(localDir)
        return { dir: localDir, identifier: botName }
      }
    } catch (e) {}
    fs.mkdirSync(localDir, { recursive: true })
    return { dir: localDir, identifier: botName }
  }

  function hasLiveCache () {
    const { dir } = resolveAuthDir()
    try {
      if (!fs.existsSync(dir)) return false
      return fs.readdirSync(dir).some((f) => {
        if (!/_live-cache\.json$/i.test(f)) return false
        try {
          const content = fs.readFileSync(path.join(dir, f), 'utf8')
          if (content.length < 24) return false
          const parsed = JSON.parse(content)
          return !!(parsed && (parsed.token || parsed.access_token || parsed.data))
        } catch { return false }
      })
    } catch { return false }
  }

  function hasXboxCache () {
    const { dir } = resolveAuthDir()
    try {
      if (!fs.existsSync(dir)) return false
      return fs.readdirSync(dir).some((f) => {
        if (!/_(xbl|bed|mcs)-cache\.json$/i.test(f)) return false
        try {
          const content = fs.readFileSync(path.join(dir, f), 'utf8')
          if (content.length < 24) return false
          const parsed = JSON.parse(content)
          return !!(parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0)
        } catch { return false }
      })
    } catch { return false }
  }

  function hasCachedAuth () {
    return hasLiveCache() && hasXboxCache()
  }

  function hasValidBedrockCache () {
    const { dir } = resolveAuthDir()
    try {
      if (!fs.existsSync(dir)) return false
      const bedFile = fs.readdirSync(dir).find(f => /_bed-cache\.json$/i.test(f))
      if (!bedFile) return false
      const j = JSON.parse(fs.readFileSync(path.join(dir, bedFile), 'utf8'))
      const chain = j && j.mca && Array.isArray(j.mca.chain) ? j.mca.chain : []
      if (!chain.length) return false
      const parts = String(chain[0] || '').split('.')
      if (parts.length < 2) return false
      const body = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'))
      if (!body || !body.exp) return false
      return (Number(body.exp) * 1000) > (Date.now() + 180000)
    } catch { return false }
  }

  function loadCachedProfileFromDisk () {
    const { dir } = resolveAuthDir()
    try {
      if (!fs.existsSync(dir)) return
      const files = fs.readdirSync(dir)
      let name = state.profile && state.profile.name ? state.profile.name : null
      let xuid = state.profile && state.profile.xuid ? state.profile.xuid : null
      let hash = state.profile && state.profile.hash ? state.profile.hash : null
      let expiresOn = state.profile && state.profile.expiresOn ? state.profile.expiresOn : null

      const bedFile = files.find(f => /_bed-cache\.json$/i.test(f))
      if (bedFile) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(dir, bedFile), 'utf8'))
          const chain = j && j.mca && Array.isArray(j.mca.chain) ? j.mca.chain : []
          for (const token of chain) {
            const parts = String(token || '').split('.')
            if (parts.length < 2) continue
            const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'))
            if (payload && payload.extraData) {
              if (payload.extraData.displayName) name = String(payload.extraData.displayName)
              if (payload.extraData.XUID) xuid = String(payload.extraData.XUID)
            }
          }
        } catch {}
      }

      const xblFile = files.find(f => /_xbl-cache\.json$/i.test(f))
      if (xblFile) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(dir, xblFile), 'utf8'))
          if (j && j.userToken && j.userToken.DisplayClaims && Array.isArray(j.userToken.DisplayClaims.xui) && j.userToken.DisplayClaims.xui[0]) {
            hash = j.userToken.DisplayClaims.xui[0].uhs || hash
          }
          for (const k of Object.keys(j || {})) {
            const v = j[k]
            if (v && v.userXUID) {
              xuid = v.userXUID || xuid
              hash = v.userHash || hash
              expiresOn = v.expiresOn || expiresOn
            }
          }
        } catch {}
      }

      if (name || xuid) {
        state.profile = { name: name || null, xuid: xuid || null, hash: hash || null, expiresOn: expiresOn || null }
        if (name) botRegistry.set(account, String(name))
      }
    } catch {}
  }

  let onDeviceCodeHook = null

  function patchMsaTokenManager (flow) {
    if (!flow || !flow.msa || flow.msa._vanishPatched) return
    const msa = flow.msa
    msa._vanishPatched = true
    const calcUntil = (token) => {
      if (!token || !token.obtainedOn || !token.expires_in) return -1
      const expMs = Number(token.expires_in) < 10000000 ? Number(token.expires_in) * 1000 : Number(token.expires_in)
      return (Number(token.obtainedOn) + expMs) - Date.now()
    }
    msa.getAccessToken = async function () {
      const { token } = await this.cache.getCached()
      if (!token) return
      const until = calcUntil(token)
      return { valid: until > 1000, until, token: token.access_token }
    }
    msa.getRefreshToken = async function () {
      const { token } = await this.cache.getCached()
      if (!token) return
      const until = calcUntil(token)
      return { valid: until > 1000, until, token: token.refresh_token }
    }
    const origRefresh = msa.refreshTokens.bind(msa)
    msa.verifyTokens = async function () {
      const atBefore = await this.getAccessToken()
      const recentRateLimit = !!(flow._lastRateLimitAt && Date.now() - flow._lastRateLimitAt < 30000)
      if (this.forceRefresh) {
        this.forceRefresh = false
        if (!recentRateLimit || !atBefore || !atBefore.valid) {
          try { await origRefresh() } catch {}
        }
      }
      const at = await this.getAccessToken()
      const rt = await this.getRefreshToken()
      if (!at || !rt) return false
      if (at.valid && rt) return true
      try {
        await origRefresh()
        return true
      } catch (e) {
        const em = sanitizeAuthErrorMsg(e)
        if (/invalid_grant|service abuse|400 Bad Request|expired|revoked/i.test(em)) {
          const { dir } = resolveAuthDir()
          try {
            if (fs.existsSync(dir)) {
              for (const f of fs.readdirSync(dir)) {
                if (/\.json$/i.test(f)) try { fs.unlinkSync(path.join(dir, f)) } catch {}
              }
            }
          } catch {}
          addLog('auth', '[' + account + '] Sesion Microsoft expirada o bloqueada; requiere volver a vincular en microsoft.com/link.')
        }
        return false
      }
    }

    const wrapRateLimitedMethod = (obj, methodName) => {
      if (!obj || typeof obj[methodName] !== 'function' || obj['_vanishWrapped_' + methodName]) return
      const orig = obj[methodName].bind(obj)
      obj['_vanishWrapped_' + methodName] = true
      obj[methodName] = async (...args) => {
        return runInAuthSlot(account, async () => {
          try {
            return await orig(...args)
          } catch (err) {
            const clean = sanitizeAuthErrorMsg(err)
            if (/429|too many requests|rate.?limit/i.test(clean)) {
              flow._lastRateLimitAt = Date.now()
              noteAuthRateLimit(25000)
            }
            if (clean !== (err && err.message)) {
              throw new Error(clean)
            }
            throw err
          }
        }, () => manuallyStopped)
      }
    }

    if (flow.xbl) {
      wrapRateLimitedMethod(flow.xbl, 'getUserToken')
      wrapRateLimitedMethod(flow.xbl, 'getDeviceToken')
      wrapRateLimitedMethod(flow.xbl, 'getTitleToken')
      wrapRateLimitedMethod(flow.xbl, 'getXSTSToken')
    }
    if (flow.mba) {
      wrapRateLimitedMethod(flow.mba, 'getAccessToken')
    }
    if (flow.pfb) {
      wrapRateLimitedMethod(flow.pfb, 'getAccessToken')
    }
    if (flow.mcs) {
      wrapRateLimitedMethod(flow.mcs, 'getAccessToken')
      wrapRateLimitedMethod(flow.mcs, 'getMultiplayerToken')
    }
  }

  function getAuthflow () {
    if (!authflow) {
      const { dir, identifier } = resolveAuthDir()
      authCacheDir = dir
      try {
        authflow = new Authflow(identifier, authCacheDir, {
          flow: 'live',
          authTitle: Titles.MinecraftNintendoSwitch,
          deviceType: 'Nintendo'
        }, (data) => {
          if (!authHandshakeInProgress && !client) {
            try { if (authflow && authflow.msa) authflow.msa.polling = false } catch {}
            return
          }
          if (onDeviceCodeHook && onDeviceCodeHook(data) === false) {
            try { if (authflow && authflow.msa) authflow.msa.polling = false } catch {}
            return
          }
          const url = (data && (data.verification_uri || data.verificationUri)) || 'https://www.microsoft.com/link'
          const code = data && (data.user_code || data.userCode)
          state.authCode = { url, code, createdAt: Date.now() }
          state.lastAction = 'Esperando autenticacion Xbox: ' + code
          addLog('auth', 'Codigo Xbox: ' + code + ' -> ' + url)
        })
        patchMsaTokenManager(authflow)
      } catch (e) {
        addLog('error', 'Error Authflow: ' + e.message)
        authflow = null
      }
    }
    return authflow
  }

  function saveConfig () {
    try {
      const data = {
        transferTarget: state.transferTarget,
        teleportPlayer: state.teleportPlayer,
        lastSource: state.lastSource,
        master: companion.master,
        teleportCommand: companion.teleportCommand,
        follow: companion.follow,
        wander: companion.wander,
        attack: companion.attack,
        attackMobs: companion.attackMobs,
        followFormation: companion.followFormation,
        constructorFormation: companion.constructorFormation,
        autoArmor: companion.autoArmor,
        autoP4: companion.autoP4,
        autoEff5: companion.autoEff5,
        useSword: companion.useSword,
        autoEat: companion.autoEat,
        tpAura: companion.tpAura,
        tpAuraFly: companion.tpAuraFly,
        tpAuraRange: companion.tpAuraRange,
        flyHorizontalSpeed: companion.flyHorizontalSpeed,
        flyVerticalSpeed: companion.flyVerticalSpeed,
        flyGlide: companion.flyGlide,
        disabler: companion.disabler,
        disablerMode: companion.disablerMode,
        smStashFinder: companion.smStashFinder,
        smStashFinderPatrol: companion.smStashFinderPatrol,
        killauraReach: companion.killauraReach,
        killauraReachMode: companion.killauraReachMode,
        killauraReachSpeed: companion.killauraReachSpeed,
        killauraReachRange: companion.killauraReachRange,
        beastMode: companion.beastMode,
        noFall: companion.noFall,
        noFallMode: companion.noFallMode,
        aggression: companion.aggression,
        keepDistance: companion.keepDistance,
        attackRadius: companion.attackRadius,
        exclude: companion.exclude,
        autoEscape: companion.autoEscape,
        escapeHp: companion.escapeHp,
        escapeCommand: companion.escapeCommand,
        autoTpa: companion.autoTpa,
        autoCaveRescue: companion.autoCaveRescue,
        tpMine: companion.tpMine,
        tpMineTp: companion.tpMineTp,
        tpMineLifeboatSafeWalk: companion.tpMineLifeboatSafeWalk,
        tpMineLifeboatTest: companion.tpMineLifeboatTest,
        tpMineTpHop: companion.tpMineTpHop,
        tpMineOres: companion.tpMineOres,
        tpMineRadius: companion.tpMineRadius,
        tpMineDeliverThreshold: companion.tpMineDeliverThreshold,
        huntFly: companion.huntFly,
        huntMapSize: companion.huntMapSize,
        deviceProfile: companion.deviceProfile || 'auto',
        profile: state.profile
      }
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2))
    } catch (e) { /* ignorar */ }
  }

  function loadConfig () {
    try {
      if (!fs.existsSync(CONFIG_FILE)) return
      const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
      if (cfg.transferTarget) state.transferTarget = cfg.transferTarget
      if (cfg.teleportPlayer) state.teleportPlayer = cfg.teleportPlayer
      if (cfg.lastSource) state.lastSource = cfg.lastSource
      if (cfg.profile && typeof cfg.profile === 'object' && (cfg.profile.name || cfg.profile.xuid)) {
        state.profile = {
          name: cfg.profile.name || null,
          xuid: cfg.profile.xuid || null,
          hash: cfg.profile.hash || null,
          expiresOn: cfg.profile.expiresOn || null
        }
        if (state.profile.name) botRegistry.set(account, String(state.profile.name))
      }
      if (cfg.master != null) companion.master = cfg.master
      if (cfg.teleportCommand) companion.teleportCommand = String(cfg.teleportCommand)
      for (const key of ['follow', 'wander', 'attack', 'attackMobs', 'autoEscape', 'autoTpa', 'autoCaveRescue', 'followFormation', 'constructorFormation', 'autoArmor', 'autoP4', 'autoEff5', 'useSword', 'autoEat', 'tpAura', 'tpAuraFly', 'noFall', 'disabler', 'smStashFinder', 'smStashFinderPatrol', 'killauraReach', 'beastMode', 'tpMine', 'tpMineTp', 'huntFly']) {
        if (cfg[key] != null) companion[key] = !!cfg[key]
      }
      if (cfg.lifeboatMode != null && cfg.disabler == null) companion.disabler = !!cfg.lifeboatMode
      if (cfg.tpMineLifeboatSafeWalk != null) companion.tpMineLifeboatSafeWalk = !!cfg.tpMineLifeboatSafeWalk
      else if (cfg.tpMinePauseRestricted != null) companion.tpMineLifeboatSafeWalk = !cfg.tpMinePauseRestricted
      if (cfg.tpMineLifeboatTest != null) companion.tpMineLifeboatTest = !!cfg.tpMineLifeboatTest
      if (cfg.disablerMode && ['lifeboat', 'sml', 'sm'].includes(String(cfg.disablerMode).toLowerCase())) {
        companion.disablerMode = String(cfg.disablerMode).toLowerCase()
      }
      if (cfg.killauraReachMode != null) companion.killauraReachMode = Math.max(0, Math.min(2, parseInt(cfg.killauraReachMode, 10) || 0))
      if (cfg.killauraReachSpeed != null) companion.killauraReachSpeed = Math.max(1.0, Math.min(3.5, parseFloat(cfg.killauraReachSpeed) || 1.6))
      if (cfg.killauraReachRange != null) companion.killauraReachRange = Math.max(5.0, Math.min(14.0, parseFloat(cfg.killauraReachRange) || 10.5))
      if (cfg.tpMineTpHop != null) companion.tpMineTpHop = Math.max(2, Math.min(6, Number(cfg.tpMineTpHop) || 4.5))
      if (cfg.flyHorizontalSpeed != null) companion.flyHorizontalSpeed = Math.max(0.2, Math.min(11, Number(cfg.flyHorizontalSpeed) || 1))
      if (cfg.flyVerticalSpeed != null) companion.flyVerticalSpeed = Math.max(0.2, Math.min(5, Number(cfg.flyVerticalSpeed) || 0.5))
      if (cfg.flyGlide != null) companion.flyGlide = Math.max(-0.75, Math.min(0, Number(cfg.flyGlide) || -0.02))
      if (cfg.noFallMode && ['lifeboat', 'vanilla', 'noground', 'nukkit'].includes(String(cfg.noFallMode).toLowerCase())) {
        companion.noFallMode = String(cfg.noFallMode).toLowerCase()
      }
      for (const key of ['keepDistance', 'attackRadius', 'escapeHp', 'tpAuraRange', 'tpMineRadius', 'tpMineDeliverThreshold', 'huntMapSize', 'aggression']) {
        if (cfg[key] != null) companion[key] = Number(cfg[key])
      }
      if (companion.aggression != null) {
        companion.aggression = Math.max(1, Math.min(5, Math.round(Number(companion.aggression) || 4)))
      }
      if (Array.isArray(cfg.tpMineOres) && cfg.tpMineOres.length) {
        companion.tpMineOres = cfg.tpMineOres.map(String)
      }
      if (Array.isArray(cfg.exclude)) companion.exclude = sanitizeExcludeList(cfg.exclude)
      if (cfg.escapeCommand != null) companion.escapeCommand = String(cfg.escapeCommand)
      if (cfg.deviceProfile) companion.deviceProfile = String(cfg.deviceProfile)
    } catch (e) { /* ignorar */ }
  }

  loadConfig()
  companion.deviceInfo = resolveDeviceProfile(account, companion.deviceProfile)
  loadCachedProfileFromDisk()

  function buildTeleportCommand (player) {
    const template = companion.teleportCommand || DEFAULT_TELEPORT_COMMAND
    return template.replace(/\{player\}/g, String(player || ''))
  }

  function setStatus (status, lastAction) {
    state.status = status
    if (lastAction) state.lastAction = lastAction
  }

  function sendCommand (c, command) {
    if (!c || c._closed) return
    const uuid = crypto.randomUUID()
    addLog('cmd', command)
    try {
      c.queue('command_request', {
        command: command,
        origin: { type: 'player', uuid: uuid, request_id: '', player_entity_id: 0n },
        internal: false,
        version: 'latest'
      })
    } catch (e) {
      addLog('error', 'Error enviando comando: ' + e.message)
    }
  }

  function requestNearbySubchunks (c, deep = false) {
    if (!c || c._closed || !companion.feetPos) return 0
    const cx = Math.floor(companion.feetPos.x) >> 4
    const cy = Math.floor(companion.feetPos.y) >> 4
    const cz = Math.floor(companion.feetPos.z) >> 4
    const wantDeep = !!(deep || companion.tpMine || companion.smStashFinder || !world.isReady)
    const xzRange = (deep || companion.tpMine)
      ? Math.min(3, Math.max(2, Math.ceil((Number(companion.tpMineRadius) || 48) / 16)))
      : (companion.smStashFinder ? 2 : 1)
    const absMinCy = wantDeep ? -4 : Math.min(3, Math.max(-4, cy - 1))
    const absMaxCy = wantDeep ? Math.min(16, Math.max(cy + 2, 10)) : Math.min(19, cy + 1)

    const cols = []
    for (let dx = -xzRange; dx <= xzRange; dx++) {
      for (let dz = -xzRange; dz <= xzRange; dz++) {
        if (!world.hasColumnCoords(cx + dx, cz + dz)) continue
        cols.push({ dx, dz, d2: dx * dx + dz * dz })
      }
    }
    cols.sort((a, b) => a.d2 - b.d2)

    const yOrder = []
    const midCy = Math.max(absMinCy, Math.min(absMaxCy, Math.max(cy + 1, 4)))
    for (let absCy = absMinCy; absCy <= midCy; absCy++) yOrder.push(absCy)
    for (let absCy = midCy + 1; absCy <= absMaxCy; absCy++) yOrder.push(absCy)

    const allReqs = []
    for (const absCy of yOrder) {
      const dy = absCy - cy
      if (dy < -127 || dy > 127) continue
      for (const col of cols) {
        const k = (cx + col.dx) + ',' + absCy + ',' + (cz + col.dz)
        if (companion.requestedSubchunks.has(k)) continue
        companion.requestedSubchunks.add(k)
        allReqs.push({ dx: col.dx, dy, dz: col.dz })
        if (allReqs.length >= 480) break
      }
      if (allReqs.length >= 480) break
    }
    if (!allReqs.length) return 0

    let sent = 0
    for (let i = 0; i < allReqs.length; i += 120) {
      const batch = allReqs.slice(i, i + 120)
      try {
        c.queue('subchunk_request', {
          dimension: 0,
          origin: { x: cx, y: cy, z: cz },
          requests: batch
        })
        sent += batch.length
      } catch (e) { /* servidor no usa subchunk_request */ break }
    }
    return sent
  }

  function resetWorldState () {
    companion.feetPos = null
    companion.spawned = false
    companion.velY = 0
    companion.onGround = true
    companion.walkTarget = null
    companion.lookTarget = null
    companion.attackTarget = null
    companion.manualControl = false
    companion.manualInput = { forward: 0, strafe: 0, jump: false, sprint: false, sneak: false, yaw: 0, pitch: 0, fly: false, updatedAt: 0 }
    squadCombatIntel.delete(account)
    companion.entities.clear()
    companion.positions.clear()
    companion.posAt.clear()
    companion.velocities.clear()
    companion.players.clear()
    companion.rotations.clear()
    companion.uniqueIdToRuntimeId.clear()
    companion.playerUuids.clear()
    companion.serverPlayers.clear()
    companion.requestedSubchunks.clear()
    companion.pendingStackRequests.clear()
    companion.flyCorrectionTimes = []
    companion.flyCooldownUntil = 0
    companion.tpAuraDampenUntil = 0
    companion.stallMs = 0
    companion.detourUntil = 0
    companion.lastDistToTarget = null
    companion.lastWtPos = null
    companion.lastAuthInputPacket = null
    companion.wasAirDescending = false
    companion.wasSprinting = false
    companion.fallDistance = 0
    companion.skipMoveTicks = 0
    companion.authInputOn = true
    companion.correctionsCount = 0
    companion.ownMoveCount = 0
    companion.lastOwnMoveAt = null
    companion.inventory.clear()
    companion.armorInventory.clear()
    companion.invContainer = null
    companion.armorContainer = null
    companion.inventoryOpen = false
    companion.armorStrategy = 0
    companion.armorFailCount = 0
    companion.armorCooldownUntil = 0
    companion.armorAttemptAt = {}
    companion.armorClickTriedAt = {}
    companion.swapCooldownUntil = 0
    companion.equippedArmor = {}
    companion.weaponSlot = null
    companion.pickaxeSlot = null
    companion.nextItemRequestId = -1
    companion.botHealth = 20
    companion.botHunger = 20
    companion.eatingUntil = 0
    companion.eatCooldownUntil = 0
    companion.eatingSlot = null
    companion.eatingItem = null
    companion.eatingStartedAt = 0
    companion.eatingCompletedByServer = false
    companion.startUsingItemTicks = 0
    companion.spawnGraceUntil = 0
    companion.masterOfflineUntil = 0
    companion.tpAuraPhase = 0
    companion.tpAuraPhaseAt = 0
    companion.tpAuraDampenUntil = 0
    companion.lastHurtAt = 0
    companion.tpMineState = 'idle'
    companion.tpMineTarget = null
    companion.tpMineStandTarget = null
    companion.tpMineLastSafePos = null
    companion.tpMineBreakJob = null
    companion.tpMinePendingBlocks = []
    companion.tpMineSkipUntil.clear()
    companion.tpMinePickupQueue = []
    companion.tpMinePickupUntil = 0
    companion.tpMinePickupArrivedAt = 0
    companion.tpMineTpCooldownUntil = 0
    companion.tpMineCooldownUntil = 0
    companion.tpMineVeinQueue = []
    companion.tpGuardUntil = 0
    companion.tpGuardOrigin = null
    companion.tpGuardDest = null
    companion.tpFlyStrippedForBurst = false
    companion.tpMineCorrectionTimes = []
    companion.tpMineSolidSince = 0
    companion.tpMineBreakAttempts.clear()
    companion.isSuffocatingNow = false
    companion.tpMineLastSetbackAt = 0
    companion.tpMineForceDigUntil = 0
    companion.tpMineEscapeRetryCooldownUntil = 0
    companion.tpMineLastEscapeAt = 0
    companion.lastCorrectionAt = 0
    companion.beastSpeedBoost = 1.75
    companion.beastSafeHorizCap = 2.8
    companion.beastSafeVertCap = 1.35
    companion.beastTargetRid = null
    companion.beastTargetName = null
    companion.beastTargetLastPos = null
    companion.beastTargetLastAt = 0
    companion.beastReturning = false
    companion.beastReturnUntil = 0
    companion.masterLastPos = null
    companion.masterLastAt = 0
    companion.tpMineLastPickupPos = null
    companion.tpMineDeliverRequested = false
    companion.tpMineLastDropAt = 0
    companion.dropAllRequested = false
    companion.dropAllLastAt = 0
    companion.dropAllSkipSlots.clear()
    companion.dropSlotAttempts.clear()
    companion.tpMineMoveStartedAt = 0
    companion.tpMineLastSubchunkAt = 0
    companion.tpMineExploreTarget = null
    companion.tpMineExploreUntil = 0
    companion.tpMineLastJunkAt = 0
    companion.tpMineProtectedHits = 0
    companion.tpMineSpawnPos = null
    companion.tpMineBestDist = 9999
    companion.tpMineEscapingProtectionUntil = 0
    companion.huntWaypoints = []
    companion.huntWaypointIdx = 0
    companion.huntBoundsKey = ''
    companion.huntCompletedLoops = 0
    companion.huntLastSubchunkAt = 0
    companion.huntAirTicks = 0
    companion.huntWpStartedAt = 0
    companion.confirmedDestWorld = false
    if (transferRetryTimer) { clearTimeout(transferRetryTimer); transferRetryTimer = null }
    transferRetries = 0
    releaseMyOreClaims()
    liveBotPositions.delete(account)
    world.clear()
  }

  function releaseMyOreClaims () {
    for (const [k, info] of squadClaimedOres) {
      if (info && info.account === account) squadClaimedOres.delete(k)
    }
  }

  function claimOreKey (key) {
    releaseMyOreClaims()
    if (key) squadClaimedOres.set(key, { account, until: Date.now() + 28000 })
  }

  function buildMergedSkipKeys () {
    const now = Date.now()
    const merged = new Map(companion.tpMineSkipUntil)
    for (const [k, exp] of squadProtectedBlocks) {
      if (now >= exp) { squadProtectedBlocks.delete(k); continue }
      if (!merged.has(k) || exp > merged.get(k)) merged.set(k, exp)
    }
    for (const [k, info] of squadClaimedOres) {
      if (!info || now >= info.until) { squadClaimedOres.delete(k); continue }
      if (info.account !== account) merged.set(k, info.until)
    }
    return merged
  }

  function registerItemStates (states) {
    if (!Array.isArray(states)) return
    for (const st of states) {
      if (!st || st.runtime_id == null || !st.name) continue
      companion.itemNamesById.set(Number(st.runtime_id), String(st.name).replace(/^minecraft:/, ''))
    }
    for (const [slot, it] of companion.inventory) {
      if (it && it.network_id) companion.inventory.set(slot, { ...it, name: resolveItemName(it) })
    }
    for (const [slot, it] of companion.armorInventory) {
      if (it && it.network_id) companion.armorInventory.set(slot, { ...it, name: resolveItemName(it) })
    }
  }

  function resolveItemName (item) {
    if (!item || !item.network_id) return ''
    if (item.name) return String(item.name).replace(/^minecraft:/, '')
    const nid = Number(item.network_id)
    const fromServer = companion.itemNamesById.get(nid)
    if (fromServer) return fromServer
    if (defaultItemRegistry && defaultItemRegistry.items && defaultItemRegistry.items[nid]) {
      return String(defaultItemRegistry.items[nid].name || '').replace(/^minecraft:/, '')
    }
    return ''
  }

  function normalizeItem (item) {
    if (!item || !item.network_id) return null
    return { ...item, name: resolveItemName(item) }
  }

  function openClient (host, port) {
    resetWorldState()
    world = createWorld(GAME_VERSION)
    lastServerPacketAt = Date.now()
    if (connWatchdogTimer) { clearInterval(connWatchdogTimer); connWatchdogTimer = null }
    if (stableJoinTimer) { clearTimeout(stableJoinTimer); stableJoinTimer = null }

    const devProf = resolveDeviceProfile(account, companion.deviceProfile)
    companion.deviceInfo = devProf
    const isParadoxHost = String(host || '').toLowerCase().includes('paradoxnetwork')
    const clientOpts = {
      host: host,
      port: port,
      username: botName,
      version: isParadoxHost ? '1.26.60' : GAME_VERSION,
      authflow: getAuthflow(),
      profilesFolder: authCacheDir,
      deviceOS: devProf.deviceOS,
      skinData: {
        DeviceModel: devProf.deviceModel,
        DeviceId: devProf.deviceId,
        CurrentInputMode: devProf.inputMode,
        DefaultInputMode: devProf.inputMode,
        UIProfile: devProf.uiProfile
      },
      transport: 'raknet',
      raknetBackend: 'raknet-native',
      pingTimeout: 4000,
      connectTimeout: 35000,
      conLog: (m) => addLog('conn', m)
    }
    if (isParadoxHost) clientOpts.skipPing = true
    addLog('auth', '[' + account + '] Dispositivo emulado: ' + devProf.label + ' (' + devProf.deviceModel + ')')
    const c = bedrock.createClient(clientOpts)
    client = c
    c.setMaxListeners(0)

    connWatchdogTimer = setInterval(() => {
      if (manuallyStopped || c._closed || client !== c) {
        clearInterval(connWatchdogTimer)
        connWatchdogTimer = null
        return
      }
      const silentMs = Date.now() - lastServerPacketAt
      if (state.status === 'connecting' && silentMs > 38000) {
        addLog('error', 'Timeout conectando a ' + host + ':' + port + '; reconectando...')
        try { c.close() } catch {}
      } else if (['joined', 'transferring', 'teleporting'].includes(state.status) && silentMs > 38000) {
        addLog('error', 'Conexion congelada (sin paquetes en 38s); reconectando...')
        try { c.close() } catch {}
      }
    }, 5000)

    const markPacketAlive = () => { lastServerPacketAt = Date.now() }
    for (const ev of ['start_game', 'move_player', 'move_entity', 'move_entity_delta', 'update_attributes', 'level_chunk', 'subchunk', 'text', 'player_list', 'set_time', 'tick_sync', 'network_stack_latency', 'resource_packs_info']) {
      c.on(ev, markPacketAlive)
    }

    const authTimer = setInterval(() => {
      if (c._closed || !companion.feetPos || !companion.spawned || !companion.authInputOn) return

      const prev = { ...companion.feetPos }
      let nx = prev.x
      let ny = prev.y
      let nz = prev.z
      let yaw = companion.botYaw || 0
      let pitch = companion.botPitch || 0
      const flags = []

      let isTeleportAckTick = false
      if (companion.authTeleports > 0) {
        companion.authTeleports -= 1
        flags.push('handled_teleport')
        isTeleportAckTick = true
      }
      if (companion.skipMoveTicks > 0) {
        companion.skipMoveTicks -= 1
        isTeleportAckTick = true
      }

      world.verifyAt(prev)
      const hasBlocks = world.isReady

      let moveForward = false
      let sprinting = false
      let wantJump = false
      const isEating = !!(companion.eatingUntil && Date.now() < companion.eatingUntil)
      const wt = companion.walkTarget
      const nowTick = Date.now()
      const inWaterAtPrev = !!(hasBlocks && world.isWaterAt(prev.x, prev.y + 0.15, prev.z))
      const tpMineHopLimit = Math.max(2.5, Math.min(companion.disabler ? 6.0 : 4.5, Number(companion.tpMineTpHop) || (companion.disabler ? 5.0 : 3.5)))
      const prevInSolid = !!(hasBlocks && findSuffocatingBlock(prev, null, true))
      if (prevInSolid && companion.tpMineState !== 'suffocating' && wt) {
        wt.tpMineDirect = false
      }
      if (wt && wt.tpMine && !canUseTpMineDirect(nowTick)) wt.tpMineDirect = false
      const routeInForcedDig = !!(
        !companion.disabler &&
        wt && wt.tpMine && !wt.tpMineCentering && !wt.tpMinePickup &&
        nowTick < (companion.tpMineForceDigUntil || 0) &&
        hasBlocks && !world.isPassableColumn(prev.x, prev.y, prev.z)
      )
      if (wt && wt.tpMine && routeInForcedDig) wt.tpMineDirect = false
      let isDirectTpMine = !!(wt && wt.tpMineDirect && hasBlocks && canUseTpMineDirect(nowTick) && !(prevInSolid && companion.tpMineState !== 'suffocating'))
      if (!isDirectTpMine) companion.tpFlyStrippedForBurst = false
      let tpMineSafeStep = null
      let tpMineBurstTrail = null
      if (isDirectTpMine && wt) {
        const routeDx = wt.x - prev.x
        const routeDy = (wt.y != null ? wt.y : prev.y) - prev.y
        const routeDz = wt.z - prev.z
        const routeDistance = Math.hypot(routeDx, routeDy, routeDz)
        const hopLimit = tpMineHopLimit
        const burstStepsCap = companion.disabler ? 12 : (wt.tpMineCentering ? 1 : 3)
        const desiredBurstSpan = Math.min(routeDistance, hopLimit * burstStepsCap)

        // Estilo Paradox instantFlight: solo bloquear por LAVA o peligros reales, nunca por piedra/bloques solidos
        const checkSegmentClear = (fromPt, toPt) => {
          const segDist = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y, toPt.z - fromPt.z)
          const samples = Math.max(1, Math.ceil(segDist / 0.5))
          for (let i = 1; i <= samples; i++) {
            const frac = i / samples
            const sx = fromPt.x + (toPt.x - fromPt.x) * frac
            const sy = fromPt.y + (toPt.y - fromPt.y) * frac
            const sz = fromPt.z + (toPt.z - fromPt.z) * frac
            if (world.isHazardAt(sx, sy, sz) || world.isHazardAt(sx, sy + 1, sz)) {
              return { ok: false, reason: 'lava/peligro en ruta' }
            }
          }
          if (world.isHazardAround(Math.floor(toPt.x), Math.floor(toPt.y), Math.floor(toPt.z))) {
            return { ok: false, reason: 'peligro cerca del aterrizaje' }
          }
          return { ok: true, reason: '' }
        }

        const tSingle = Math.min(routeDistance, hopLimit) / Math.max(0.001, routeDistance)
        const singleEnd = routeDistance <= hopLimit
          ? { x: wt.x, y: wt.y != null ? wt.y : prev.y, z: wt.z }
          : {
              x: prev.x + routeDx * tSingle,
              y: prev.y + routeDy * tSingle,
              z: prev.z + routeDz * tSingle
            }

        let safeRoute = false
        let routeRejectReason = ''

        // Paradox instantFlight burst directo hasta el mineral/stand en 1 tick (o varios sub-pasos sin trabarse en roca)
        if (routeDistance > hopLimit + 0.15) {
          const tBurst = desiredBurstSpan / Math.max(0.001, routeDistance)
          const burstEnd = routeDistance <= desiredBurstSpan
            ? { x: wt.x, y: wt.y != null ? wt.y : prev.y, z: wt.z }
            : {
                x: prev.x + routeDx * tBurst,
                y: prev.y + routeDy * tBurst,
                z: prev.z + routeDz * tBurst
              }
          const burstCheck = checkSegmentClear(prev, burstEnd)
          if (burstCheck.ok) {
            safeRoute = true
            tpMineSafeStep = burstEnd
            tpMineBurstTrail = { origin: prev, dest: burstEnd, stepSize: hopLimit }
            companion.tpMinePathBlockedAt = 0
          } else {
            routeRejectReason = burstCheck.reason
          }
        }

        if (!safeRoute) {
          const singleCheck = checkSegmentClear(prev, singleEnd)
          if (singleCheck.ok) {
            safeRoute = true
            tpMineSafeStep = singleEnd
            companion.tpMinePathBlockedAt = 0
          } else if (!routeRejectReason) {
            routeRejectReason = singleCheck.reason
          }
        }

        if (!safeRoute) {
          const hopLength = Math.min(routeDistance, hopLimit)
          const horizontalDistance = Math.hypot(routeDx, routeDz)
          const baseAngle = horizontalDistance > 0.01 ? Math.atan2(routeDz, routeDx) : 0
          const offsets = [0, Math.PI / 6, -Math.PI / 6, Math.PI / 3, -Math.PI / 3, Math.PI / 2, -Math.PI / 2, Math.PI * 2 / 3, -Math.PI * 2 / 3]
          const yOffsets = routeDy > 0.5 ? [1, 0, -1, 2] : (routeDy < -0.5 ? [-1, 0, 1, -2] : [0, 1, -1, 2])
          const candidateLengths = [hopLength, Math.max(1.1, hopLength * 0.6), 0.95]
          let bestDistance = routeDistance - 0.12
          for (const candidateLength of candidateLengths) {
            for (const dyOff of yOffsets) {
              for (const offset of offsets) {
                const angle = baseAngle + offset
                const candidate = {
                  x: prev.x + Math.cos(angle) * candidateLength,
                  y: prev.y + dyOff,
                  z: prev.z + Math.sin(angle) * candidateLength
                }
                const remain = Math.hypot(wt.x - candidate.x, (wt.y ?? prev.y) - candidate.y, wt.z - candidate.z)
                if (remain >= bestDistance) continue
                const candCheck = checkSegmentClear(prev, candidate)
                if (candCheck.ok) {
                  bestDistance = remain
                  tpMineSafeStep = candidate
                }
              }
            }
          }
          if (tpMineSafeStep) {
            safeRoute = true
            isDirectTpMine = true
            companion.tpMinePathBlockedAt = 0
          } else {
            tpMineSafeStep = { x: prev.x, y: prev.y, z: prev.z }
            if (wt.tpMineOreX != null && wt.tpMineOreY != null && wt.tpMineOreZ != null) {
              companion.tpMineSkipUntil.set(wt.tpMineOreX + ',' + wt.tpMineOreY + ',' + wt.tpMineOreZ, nowTick + 20000)
            }
            if (nowTick - (companion.tpMineLastUnsafeLogAt || 0) > 2500) {
              companion.tpMineLastUnsafeLogAt = nowTick
              addLog('info', 'TP-Mine: Saltando ruta por ' + (routeRejectReason || 'lava/peligro'))
            }
          }
        }
      }
      const isHoldTpMine = !!(wt && wt.tpMineHold && hasBlocks && !(wt.tpMineCentering && !isDirectTpMine)) || (companion.tpMine && companion.tpMineState === 'suffocating')
      const canBeastFly = !!(companion.beastMode && wt && (wt.fly || wt.tpAura || wt.beastOrbit || wt.beastReturn || wt.hunt) && hasBlocks && nowTick >= companion.flyCooldownUntil)
      const canHuntFly = !!(wt && wt.hunt && wt.fly && hasBlocks && (companion.huntFly || companion.beastMode) && nowTick >= companion.flyCooldownUntil)
      const canGotoFly = !!(wt && wt.manualGoto && wt.fly && hasBlocks && nowTick >= companion.flyCooldownUntil)
      const canCombatFly = !!(wt && !wt.hunt && wt.fly && hasBlocks && (companion.tpAuraFly || companion.beastMode) && nowTick >= companion.flyCooldownUntil)
      const canRescueFly = !!(wt && wt.rescueFly && hasBlocks && nowTick >= companion.flyCooldownUntil)
      const isManualActive = !!(companion.manualControl && (nowTick - (companion.manualInput?.updatedAt || 0) < 20000))
      const canManualFly = !!(isManualActive && companion.manualInput.fly && hasBlocks && nowTick >= companion.flyCooldownUntil)
      const isFly = !isDirectTpMine && (canBeastFly || canHuntFly || canGotoFly || canCombatFly || canRescueFly || canManualFly)

      if (!isTeleportAckTick && isManualActive) {
        const mi = companion.manualInput
        yaw = Number.isFinite(mi.yaw) ? Number(mi.yaw) : yaw
        pitch = Math.max(-89, Math.min(89, Number.isFinite(mi.pitch) ? Number(mi.pitch) : pitch))
        const fwd = Math.max(-1, Math.min(1, Number(mi.forward) || 0))
        const str = Math.max(-1, Math.min(1, Number(mi.strafe) || 0))
        const yRad = yaw * Math.PI / 180
        const fx = -Math.sin(yRad)
        const fz = Math.cos(yRad)
        const rx = -fz
        const rz = fx
        // Bedrock strafe: D (+1) -> derecha (rx, rz), A (-1) -> izquierda
        const vx = fx * fwd + rx * str
        const vz = fz * fwd + rz * str
        const vLen = Math.hypot(vx, vz)

        if (mi.sneak) flags.push('sneaking')
        if (mi.jump && !isFly && companion.onGround && !inWaterAtPrev && Date.now() >= companion.jumpCooldownUntil) {
          wantJump = true
        }
        if (vLen > 0.05) {
          moveForward = true
          const nxDir = vx / vLen
          const nzDir = vz / vLen
          const manualSprint = !!(mi.sprint && !isEating && !mi.sneak && !inWaterAtPrev && companion.botHunger > 6 && fwd > 0.2)
          sprinting = manualSprint
          const mSpeed = isFly
            ? (manualSprint ? 0.62 : 0.42)
            : (mi.sneak ? 0.08 : (manualSprint ? (companion.onGround ? 0.268 : 0.272) : (inWaterAtPrev ? 0.11 : 0.21)))
          if (hasBlocks) {
            const subSteps = Math.max(1, Math.ceil(mSpeed / 0.22))
            const sx = (nxDir * mSpeed) / subSteps
            const sz = (nzDir * mSpeed) / subSteps
            for (let s = 0; s < subSteps; s++) {
              if (world.isPassableColumn(nx + sx, ny, nz)) nx += sx
              if (world.isPassableColumn(nx, ny, nz + sz)) nz += sz
            }
          } else {
            nx += nxDir * mSpeed
            nz += nzDir * mSpeed
          }
          if (isFly) {
            if (mi.jump && (!hasBlocks || world.isPassableColumn(nx, ny + 0.34, nz))) ny += 0.34
            else if (mi.sneak && (!hasBlocks || world.isPassableColumn(nx, ny - 0.34, nz))) ny -= 0.34
          }
        } else if (isFly) {
          if (mi.jump && (!hasBlocks || world.isPassableColumn(nx, ny + 0.34, nz))) ny += 0.34
          else if (mi.sneak && (!hasBlocks || world.isPassableColumn(nx, ny - 0.34, nz))) ny -= 0.34
        }
      } else if (!isTeleportAckTick && wt && wt.x != null && !(prevInSolid && companion.tpMineState !== 'suffocating')) {
        let tx = wt.x
        let ty = wt.y != null ? wt.y : prev.y
        let tz = wt.z

        // Separacion suave entre bots del mismo escuadron (evita amontonarse en combate o formacion)
        if (!isDirectTpMine && !isHoldTpMine && !wt.scaffoldHold) {
          const minBotGap = wt.tpAura ? 1.55 : 1.15
          for (const [otherAcc, op] of liveBotPositions) {
            if (otherAcc === account || !op) continue
            if (Math.abs(op.y - prev.y) > 2.5) continue
            const sx = prev.x - op.x
            const sz = prev.z - op.z
            const sd = Math.hypot(sx, sz)
            if (sd > 0.01 && sd < minBotGap) {
              const push = (minBotGap - sd) * 0.75
              tx += (sx / sd) * push
              tz += (sz / sd) * push
            }
          }
        }

        const dx = tx - prev.x
        const dy = ty - prev.y
        const dz = tz - prev.z
        const dist = Math.hypot(dx, dz)
        const dist3D = Math.hypot(dx, dy, dz)
        const moveDist = (isFly || isDirectTpMine) ? dist3D : dist
        const minMoveThreshold = isFly ? 0.16 : ((wt.scaffoldHold || wt.tpMineCentering || wt.tpMinePickup) ? 0.04 : 0.25)
        if (wt.sneak) flags.push('sneaking')

      const directMinDist = (wt.tpMineCentering || wt.tpMinePickup) ? 0.05 : 0.14
      if (isDirectTpMine && dist3D > directMinDist) {
        const hopLimit = tpMineHopLimit
        const hop = Math.min(hopLimit, dist3D)
        if (tpMineSafeStep) {
          nx = tpMineSafeStep.x
          ny = tpMineSafeStep.y
          nz = tpMineSafeStep.z
        } else {
          nx = prev.x + (dx / dist3D) * hop
          ny = prev.y + (dy / dist3D) * hop
          nz = prev.z + (dz / dist3D) * hop
        }
        if (dist > 0.05) yaw = Math.atan2(-dx, dz) * 180 / Math.PI
        const tpJumpDist = Math.hypot(nx - prev.x, ny - prev.y, nz - prev.z)
        if (tpMineBurstTrail && tpJumpDist > hopLimit + 0.15) {
          runInstantFlightBurst(c, prev, { x: nx, y: ny, z: nz }, yaw, pitch, {
            stepSize: tpMineBurstTrail.stepSize,
            onGround: true,
            includeFinal: false
          })
        }
        if (tpJumpDist > 1.2) {
          armTpGuard(prev, { x: nx, y: ny, z: nz }, 900)
        }
        const remainAfterTp = Math.hypot(tx - nx, ty - ny, tz - nz)
        if (remainAfterTp < 0.25) {
          companion.tpFlyStrippedForBurst = false
        }
        companion.velY = 0
        companion.onGround = true
        companion.stallMs = 0
        moveForward = true
        sprinting = false
      } else if (moveDist > minMoveThreshold) {
          const isTpStep = !!(wt.tpAura && hasBlocks)
          const isMineStep = !!(wt.tpMine && hasBlocks)
          moveForward = true

          const wtMoved = companion.lastWtPos ? Math.hypot(tx - companion.lastWtPos.x, tz - companion.lastWtPos.z) : 99
          companion.lastWtPos = { x: tx, z: tz }
          if (wtMoved < 0.35 && dist > 1.0) {
            if (companion.lastDistToTarget == null || dist < companion.lastDistToTarget - 0.08) {
              companion.lastDistToTarget = dist
              companion.stallMs = 0
            } else {
              companion.stallMs += 50
            }
          } else {
            companion.lastDistToTarget = dist
            companion.stallMs = 0
          }

          let dirAngle = Math.atan2(-dx, dz)
          const nowDet = Date.now()
          const huntDetourThreshold = wt.hunt ? 450 : 700
          if (!isTpStep && !isMineStep) {
            if (wt.hunt && nowDet < companion.detourUntil) {
              dirAngle += companion.detourDir * (Math.PI * 0.44)
            } else if (companion.stallMs > huntDetourThreshold) {
              if (wt.hunt) {
                companion.detourDir = -companion.detourDir
                companion.detourUntil = nowDet + 2600
                companion.stallMs = 0
                dirAngle += companion.detourDir * (Math.PI * 0.44)
              } else {
                dirAngle += companion.detourDir * (Math.PI * 0.36)
                if (companion.stallMs > 2600) {
                  companion.detourDir = -companion.detourDir
                  companion.stallMs = 0
                }
              }
            }
          }

          // Verifica alineacion entre la mirada y el vector de movimiento para evitar OmniSprint
          let lookYawDeg = dirAngle * 180 / Math.PI
          if (companion.lookTarget) {
            const ldx = companion.lookTarget.x - prev.x
            const ldz = companion.lookTarget.z - prev.z
            if (Math.hypot(ldx, ldz) > 0.05) lookYawDeg = Math.atan2(-ldx, ldz) * 180 / Math.PI
          }
          const lyRad = lookYawDeg * Math.PI / 180
          const fwdAlign = dist > 0.05
            ? ((-Math.sin(lyRad) * dx + Math.cos(lyRad) * dz) / dist)
            : 1

          const canSprint = !isEating && !wt.sneak && !wt.scaffoldHold && !inWaterAtPrev && companion.botHunger > 6 && fwdAlign >= 0.72 && !(companion.beastMode && wt.beastOrbit)
          sprinting = canSprint && (dist > 3.2 || isTpStep || isMineStep)

          const dampened = Date.now() < companion.tpAuraDampenUntil
          const isHuntCruise = !!(isFly && wt.hunt && !wt.tpAura && !wt.beastOrbit && !wt.beastReturn)
          const inWaterNow = inWaterAtPrev
          let speed
          if (isEating) {
            speed = inWaterNow ? 0.05 : 0.068
          } else if (wt.sneak) {
            speed = 0.085
          } else if (wt.scaffoldHold) {
            speed = 0.135
          } else if (isFly) {
            if (companion.beastMode && (wt.beastOrbit || wt.beastReturn || wt.tpAura || wt.hunt)) {
              const targetSpeed = Number(wt.beastTargetSpeed) || 0
              const targetDist = Number(wt.beastTargetDist) || dist3D
              const needHighPursuit = targetDist > 5.2 || targetSpeed > 0.14 || !!wt.beastReturn
              if (!dampened && (nowTick - (companion.lastCorrectionAt || 0)) > 450) {
                companion.beastSafeHorizCap = Math.min(3.4, Math.max(2.4, (companion.beastSafeHorizCap || 2.8) + 0.04))
                const capNow = Math.max(1.45, Number(companion.beastSafeHorizCap) || 3.2)
                if (needHighPursuit) {
                  const chaseFloor = Math.min(capNow, 2.35 + Math.min(1.05, targetSpeed * 1.5))
                  companion.beastSpeedBoost = Math.min(capNow, Math.max(chaseFloor, (companion.beastSpeedBoost || 2.1) + 0.14))
                } else {
                  const curBoost = Number(companion.beastSpeedBoost) || 2.0
                  companion.beastSpeedBoost = curBoost > 2.35 ? Math.max(1.85, curBoost - 0.05) : Math.min(capNow, Math.max(1.75, curBoost + 0.06))
                }
              }
              const cap = Math.max(1.45, Number(companion.beastSafeHorizCap) || 3.2)
              const boosted = Math.max(1.45, Math.min(cap, Number(companion.beastSpeedBoost) || 2.1))
              speed = dampened ? Math.max(1.15, boosted * 0.85) : boosted
            } else {
              const configuredFlySpeed = Math.max(0.2, Math.min(11, Number(companion.flyHorizontalSpeed) || 1.0))
              const flyBase = dampened ? Math.min(0.45, configuredFlySpeed) : configuredFlySpeed
              speed = isHuntCruise ? (dampened ? 0.34 : 0.48) : flyBase
            }
          } else if (inWaterNow) {
            speed = 0.105
          } else if (dampened) {
            speed = 0.21
          } else if (companion.beastMode && !isEating && (wt.tpAura || wt.beastReturn)) {
            if (!dampened && (nowTick - (companion.lastCorrectionAt || 0)) > 900) {
              companion.beastSpeedBoost = Math.min(1.15, Math.max(0.32, (companion.beastSpeedBoost || 0.38) + 0.015))
            }
            speed = sprinting ? 0.272 : Math.max(0.23, Math.min(0.34, (companion.beastSpeedBoost || 0.34) * 0.24))
          } else if (sprinting) {
            speed = companion.onGround ? 0.268 : 0.272
          } else {
            speed = 0.21
          }

          const step = Math.min(speed, moveDist)
          if (dist > 0.05) yaw = dirAngle * 180 / Math.PI

          if (isFly) {
            const subSteps = Math.max(1, Math.ceil(step / 0.28))
            const subLen = step / subSteps
            const subX = -Math.sin(dirAngle) * subLen
            const subZ = Math.cos(dirAngle) * subLen
            const verticalFlySpeed = companion.beastMode
              ? Math.max(0.45, Math.min(2.2, Number(companion.beastSafeVertCap) || 1.35))
              : Math.max(0.2, Math.min(5, Number(companion.flyVerticalSpeed) || 0.5))
            const maxClimb = (wt && wt.rescueFly) ? Math.min(verticalFlySpeed, 0.5) : verticalFlySpeed
            const requestedDy = Math.abs(dy) < 0.08 ? Number(companion.flyGlide) || -0.02 : dy
            const subY = Math.max(-verticalFlySpeed, Math.min(maxClimb, requestedDy)) / subSteps
            let horizBlocked = false
            for (let s = 0; s < subSteps; s++) {
              const beforeX = nx
              const beforeZ = nz
              if (wt && wt.rescueFly && dy > 0.6 && world.isPassableColumn(nx, ny + Math.max(0.18, subY), nz)) {
                ny += Math.max(0.18 / subSteps, subY)
              } else if (Math.abs(subY) > 0.0001 && world.isPassableColumn(nx, ny + subY, nz)) {
                ny += subY
              }
              if (Math.abs(subX) > 0.0001 && world.isPassableColumn(nx + subX, ny, nz)) nx += subX
              if (Math.abs(subZ) > 0.0001 && world.isPassableColumn(nx, ny, nz + subZ)) nz += subZ
              if (dist > 1.0 && Math.hypot(nx - beforeX, nz - beforeZ) < 0.01) horizBlocked = true
            }
            if (horizBlocked) {
              const maxHoverLift = (wt && wt.y != null) ? Math.max(wt.y + 4.5, prev.y + 1.5) : (prev.y + 4.0)
              if (ny < maxHoverLift && world.isPassableColumn(nx, ny + (companion.beastMode ? 0.55 : 0.35), nz)) {
                ny += (companion.beastMode ? 0.55 : 0.35)
              } else {
                companion.stallMs += 200
              }
            }
            companion.fallDistance = 0
          } else if (hasBlocks) {
            const isHuntWalk = !!wt.hunt
            const subSteps = (isTpStep || isMineStep) ? Math.max(1, Math.ceil(step / 0.22)) : 1
            const subLen = step / subSteps
            const subX = -Math.sin(dirAngle) * subLen
            const subZ = Math.cos(dirAngle) * subLen
            let blockedWallX = false
            let blockedWallZ = false
            let blockedDrop = false

            const dropSafeAt = (txp, tzp) => {
              if (!isTpStep && !isMineStep && !isHuntWalk) return true
              const maxD = isHuntWalk ? 5.5 : (isMineStep ? (companion.botHealth > 14 ? 4.0 : 3.0) : 2.5)
              if (world.hasSafeGroundWithin(txp, ny, tzp, maxD) !== false) return true
              return isHuntWalk && world.isWaterAt(txp, ny - 1.2, tzp)
            }

            for (let s = 0; s < subSteps; s++) {
              if (world.isPassableColumn(nx + subX, ny, nz) && (!isMineStep || !world.isHazardAt(nx + subX, ny, nz))) {
                if (dropSafeAt(nx + subX, nz)) {
                  nx += subX
                } else {
                  blockedDrop = true
                }
              } else {
                blockedWallX = true
              }
              if (world.isPassableColumn(nx, ny, nz + subZ) && (!isMineStep || !world.isHazardAt(nx, ny, nz + subZ))) {
                if (dropSafeAt(nx, nz + subZ)) {
                  nz += subZ
                } else {
                  blockedDrop = true
                }
              } else {
                blockedWallZ = true
              }
              if ((blockedWallX || blockedDrop) && (blockedWallZ || blockedDrop)) break
            }

            if ((blockedWallX || blockedWallZ) && !isEating && (companion.onGround || inWaterNow) && Date.now() >= companion.jumpCooldownUntil) {
              const testX = blockedWallX ? nx + subX : nx
              const testZ = blockedWallZ ? nz + subZ : nz
              if (world.isPassableColumn(testX, ny + 1.05, testZ) && (!isMineStep || !world.isHazardAt(testX, ny + 1.05, testZ))) {
                wantJump = true
              } else {
                companion.stallMs += 150
              }
            } else if (blockedDrop && !blockedWallX && !blockedWallZ) {
              companion.stallMs += 140
            } else if (!isEating && wt.wantCrit && companion.onGround && Date.now() >= companion.jumpCooldownUntil) {
              wantJump = true
            }
          } else if (wt.hunt || wt.tpMine) {
            // Caza/minado esperando verificacion de subchunks: NO caminar en el aire
            moveForward = false
            sprinting = false
            wantJump = false
            nx = prev.x
            nz = prev.z
            const nowSub = Date.now()
            if (nowSub - (companion.huntLastSubchunkAt || 0) > 450) {
              companion.huntLastSubchunkAt = nowSub
              const pcx = Math.floor(prev.x) >> 4
              const pcz = Math.floor(prev.z) >> 4
              for (let absCy = -4; absCy <= 19; absCy++) {
                companion.requestedSubchunks.delete(pcx + ',' + absCy + ',' + pcz)
              }
              requestNearbySubchunks(c, !!(wt.tpMine || companion.tpMine))
            }
          } else {
            const stepX = -Math.sin(dirAngle) * step
            const stepZ = Math.cos(dirAngle) * step
            nx += stepX
            nz += stepZ
            const dyt = (wt.y != null ? wt.y : ny) - ny
            if (!isEating && (wt.wantCrit || (dyt > 0.5 && dist < 2.4) || companion.stallMs > 600)) {
              if (companion.onGround && Date.now() >= companion.jumpCooldownUntil) wantJump = true
            }
          }
        }
        if (!isFly && !isEating && (wt.wantCrit || wt.wantJump) && companion.onGround && Date.now() >= companion.jumpCooldownUntil) {
          if (hasBlocks && (wt.scaffoldHold ? world.isSolid(nx, ny + 2.05, nz) !== true : world.isPassableColumn(nx, ny + 0.9, nz))) wantJump = true
          else if (!hasBlocks && !wt.hunt && !wt.tpMine) wantJump = true
        }
      }

      const checkEffectiveFloor = (fx, fy, fz) => {
        const wf = world.hasFloorBelow(fx, fy, fz)
        if (wf === true) return true
        const checkY = Math.floor(fy - 0.08)
        if (pixelBuildQueue && pixelBuildQueue.pillarTask && pixelBuildQueue.pillarTask.placedAtY != null) {
          const pt = pixelBuildQueue.pillarTask
          if (checkY === pt.placedAtY && Math.floor(fx) === pt.colX && Math.floor(fz) === pt.colZ) {
            return true
          }
        }
        if (companion.predictedBlocks && companion.predictedBlocks.size > 0) {
          const nowP = Date.now()
          const r = 0.26
          const pts = [[fx - r, fz - r], [fx + r, fz - r], [fx - r, fz + r], [fx + r, fz + r]]
          for (const [px, pz] of pts) {
            const k = Math.floor(px) + ',' + checkY + ',' + Math.floor(pz)
            const exp = companion.predictedBlocks.get(k)
            if (exp && nowP <= exp) return true
            if (exp && nowP > exp) companion.predictedBlocks.delete(k)
          }
        }
        return wf
      }

      if (!isManualActive && companion.lookTarget) {
        const ldx = companion.lookTarget.x - nx
        const ldz = companion.lookTarget.z - nz
        const targetEyeY = companion.lookTarget.eyeOffset != null ? (companion.lookTarget.y + companion.lookTarget.eyeOffset) : (companion.lookTarget.y + 1.1)
        const ldy = targetEyeY - (ny + EYE_HEIGHT)
        if (Math.hypot(ldx, ldz) > 0.05 || Math.abs(ldy) > 0.1) {
          if (Math.hypot(ldx, ldz) > 0.05) yaw = Math.atan2(-ldx, ldz) * 180 / Math.PI
          pitch = Math.atan2(-ldy, Math.max(0.05, Math.hypot(ldx, ldz))) * 180 / Math.PI
        }
      }

      if (isTeleportAckTick) {
        nx = prev.x
        ny = prev.y
        nz = prev.z
        companion.velY = 0
      } else if (!isFly && wantJump && companion.onGround && (!hasBlocks || checkEffectiveFloor(nx, ny, nz) === true) && !inWaterAtPrev && Date.now() >= companion.jumpCooldownUntil) {
        companion.velY = 0.42
        companion.onGround = false
        companion.jumpCooldownUntil = Date.now() + 300
        flags.push('jumping', 'start_jumping', 'jump_down')
      }

      if (isTeleportAckTick) {
        // Mantener posicion exacta en tick de ack de teletransporte/correccion
      } else if (isDirectTpMine || isHoldTpMine) {
        companion.velY = 0
        companion.onGround = true
      } else if (isFly) {
        const keepAirborneBeast = !!(companion.beastMode && wt && (wt.beastOrbit || wt.beastCritSaw))
        const flyFloor = !keepAirborneBeast && world.hasFloorBelow(nx, ny, nz) === true && Math.abs(ny - Math.floor(ny)) < 0.14
        if (flyFloor) ny = Math.floor(ny)
        companion.onGround = flyFloor
        companion.huntAirTicks = 0
        const dyActual = ny - prev.y
        companion.velY = flyFloor ? 0 : (Math.abs(dyActual) > 0.015 ? Math.max(-0.5, Math.min(0.5, dyActual)) : -0.05)
      } else {
        companion.huntAirTicks = 0
        const waterWaist = hasBlocks && world.isWaterAt(nx, ny + 0.55, nz)
        const waterFeet = hasBlocks && world.isWaterAt(nx, ny + 0.12, nz)
        if (waterWaist || waterFeet) {
          const wantSwimUp = wantJump || !!(wt && wt.y != null && wt.y > ny + 0.4)
          if (waterWaist && wantSwimUp) {
            companion.velY = Math.min(0.06, Math.max(0.02, (companion.velY || 0) + 0.04))
            flags.push('jumping')
          } else {
            companion.velY = Math.max(-0.14, ((companion.velY || 0) - 0.02) * 0.8)
          }
          const targetWaterY = ny + companion.velY
          const waterFloor = hasBlocks ? world.hasFloorBelow(nx, targetWaterY, nz) : true
          if (companion.velY <= 0 && waterFloor === true) {
            const hitBy = Math.floor(targetWaterY - 0.08)
            const surfY = hitBy + 1
            ny = surfY <= prev.y + 0.15 ? surfY : Math.max(targetWaterY, prev.y)
            companion.velY = 0
            companion.onGround = true
          } else if (waterFloor === null) {
            ny = prev.y
            companion.velY = 0
            companion.onGround = true
          } else {
            ny = targetWaterY
            companion.onGround = false
          }
          companion.fallDistance = 0
        } else {
          const floorState = hasBlocks ? checkEffectiveFloor(nx, ny, nz) : true
          const needGravity = !companion.onGround || (hasBlocks && floorState !== true)

          if (needGravity) {
            if (hasBlocks && floorState === null) {
              // Chunk no cargado todavia: esperar subchunk sin caminar en el aire
              nx = prev.x
              nz = prev.z
              ny = prev.y
              companion.velY = 0
              companion.onGround = true
              const nowSub = Date.now()
              if (nowSub - (companion.huntLastSubchunkAt || 0) > 450) {
                companion.huntLastSubchunkAt = nowSub
                companion.requestedSubchunks.clear()
                requestNearbySubchunks(c, false)
              }
            } else {
              const targetNy = ny + companion.velY
              companion.velY = (companion.velY - 0.08) * 0.98
              if (companion.velY < -2.5) companion.velY = -2.5

              if (hasBlocks) {
                let landedY = null
                let nullFloor = false
                if (companion.velY < 0 && targetNy < ny) {
                  const steps = Math.max(1, Math.ceil((ny - targetNy) / 0.45))
                  for (let si = 1; si <= steps; si++) {
                    const testY = ny + (targetNy - ny) * (si / steps)
                    const st = checkEffectiveFloor(nx, testY, nz)
                    if (st === null) { nullFloor = true; break }
                    if (st === true) { landedY = testY; break }
                  }
                } else {
                  const st = checkEffectiveFloor(nx, targetNy, nz)
                  if (st === null) nullFloor = true
                  else if (companion.velY <= 0 && st === true) landedY = targetNy
                }

                if (nullFloor) {
                  ny = prev.y
                  companion.velY = 0
                  companion.onGround = true
                } else if (landedY != null) {
                  const hitBy = Math.floor(landedY - 0.08)
                  const surfaceY = hitBy + 1
                  ny = (surfaceY <= prev.y + 0.15) ? surfaceY : Math.max(targetNy, prev.y)
                  companion.velY = 0
                  companion.onGround = true
                  companion.fallDistance = 0
                } else {
                  ny = targetNy
                  companion.onGround = false
                  if (ny < prev.y) companion.fallDistance += (prev.y - ny)
                }
              } else {
                ny = targetNy
                const floorY = companion.groundBaselineY != null ? companion.groundBaselineY : prev.y
                if (companion.velY <= 0 && ny <= floorY) {
                  ny = floorY
                  companion.velY = 0
                  companion.onGround = true
                  companion.groundBaselineY = floorY
                  companion.fallDistance = 0
                } else {
                  companion.onGround = false
                }
              }
            }
          } else {
            companion.velY = 0
            companion.onGround = true
            companion.groundBaselineY = ny
            companion.fallDistance = 0
          }
        }
        if (hasBlocks && !isDirectTpMine && !isHoldTpMine && !world.isPassableColumn(nx, ny, nz)) {
          if (world.isPassableColumn(prev.x, ny, nz)) {
            nx = prev.x
          } else if (world.isPassableColumn(nx, ny, prev.z)) {
            nz = prev.z
          } else if (world.isPassableColumn(prev.x, prev.y, prev.z)) {
            nx = prev.x
            ny = prev.y
            nz = prev.z
          } else if (world.isPassableColumn(prev.x, prev.y, nz)) {
            nx = prev.x
            ny = prev.y
          } else if (world.isPassableColumn(nx, prev.y, prev.z)) {
            ny = prev.y
            nz = prev.z
          } else if (wt && wt.scaffoldHold && world.isSolid(nx, ny + 0.1, nz) === true && world.isPassableColumn(nx, Math.floor(ny) + 1, nz)) {
            ny = Math.floor(ny) + 1
            companion.velY = 0
            companion.onGround = true
          }
        }
      }

      companion.feetPos = { x: nx, y: ny, z: nz }
      companion.botYaw = yaw
      companion.botPitch = pitch
      liveBotPositions.set(account, companion.feetPos)

      const moveDx = nx - prev.x
      const moveDz = nz - prev.z
      const moveLen = Math.hypot(moveDx, moveDz)
      let moveVec = { x: 0, z: 0 }
      let isSprintingNow = false
      if (!isTeleportAckTick && moveForward && moveLen > 0.01) {
        const yRad = yaw * Math.PI / 180
        const fx = -Math.sin(yRad)
        const fz = Math.cos(yRad)
        const rx = -fz
        const rz = fx
        const fwdDot = Math.max(-1, Math.min(1, (moveDx * fx + moveDz * fz) / moveLen))
        const rightDot = Math.max(-1, Math.min(1, (moveDx * rx + moveDz * rz) / moveLen))
        moveVec = { x: -rightDot, z: fwdDot }
        if (fwdDot > 0.35) flags.push('up')
        else if (fwdDot < -0.35) flags.push('down')
        if (rightDot < -0.35) flags.push('left')
        else if (rightDot > 0.35) flags.push('right')
        if (sprinting && fwdDot >= 0.72 && !isEating && !inWaterAtPrev && !(companion.beastMode && wt && (wt.beastOrbit || wt.wantCrit))) {
          isSprintingNow = true
        }
      }
      if (companion.beastMode && wt && wt.wantCrit) isSprintingNow = false
      if (isSprintingNow) {
        if (!companion.wasSprinting) flags.push('start_sprinting')
        flags.push('sprinting', 'sprint_down')
      } else if (companion.wasSprinting) {
        flags.push('stop_sprinting')
      }
      companion.wasSprinting = isSprintingNow

      if (companion.startUsingItemTicks > 0) {
        flags.push('start_using_item')
        companion.startUsingItemTicks -= 1
      }

      if (!isTeleportAckTick && companion.tpMinePendingBlocks.length > 8) {
        const important = companion.tpMinePendingBlocks.filter(a => a && a.action !== 'crack_break' && a.action !== 'continue_break')
        const tailCracks = companion.tpMinePendingBlocks.filter(a => a && (a.action === 'crack_break' || a.action === 'continue_break')).slice(-2)
        companion.tpMinePendingBlocks = [...important.slice(-4), ...tailCracks]
      }
      const pendingBlockActions = (!isTeleportAckTick && companion.tpMinePendingBlocks.length)
        ? companion.tpMinePendingBlocks.splice(0, 6)
        : undefined
      if (pendingBlockActions) {
        flags.push('block_action', 'block_breaking_delay_enabled')
      }

      let eyePos = { x: nx, y: ny + EYE_HEIGHT, z: nz }

      if (companion.killauraReach && companion.attack && !isEating && companion.killauraReachMode !== 1) {
        const attackTargetObj = pickAttackTarget()
        const maxLbReach = Math.max(5.0, Math.min(14.0, Number(companion.killauraReachRange) || 10.5))
        if (attackTargetObj && attackTargetObj.position && (companion.players.has(String(attackTargetObj.rid)) || companion.attackMobs)) {
          const tPos = attackTargetObj.position
          const dxT = tPos.x - nx
          const dyT = tPos.y - ny
          const dzT = tPos.z - nz
          const distToClosestTarget = Math.hypot(dxT, dzT)
          const maxExtend = Math.min(Math.max(0, distToClosestTarget - 0.8), maxLbReach)
          if (companion.valuePaipy >= maxExtend) {
            companion.reverseTrick = 1
          } else if (companion.valuePaipy <= 0) {
            companion.reverseTrick = 0
          }
          const speedVal = Math.max(1.0, Math.min(3.5, Number(companion.killauraReachSpeed) || 1.6))
          if (companion.reverseTrick === 1) {
            companion.valuePaipy = Math.max(0, companion.valuePaipy - speedVal)
            if (companion.valuePaipy <= 0) {
              companion.reverseTrick = 0
              companion.canMove = 0
            }
          } else {
            companion.valuePaipy = Math.min(maxExtend, companion.valuePaipy + speedVal)
            if (companion.valuePaipy >= maxExtend) {
              companion.reverseTrick = 1
            }
          }
          if (distToClosestTarget > 0.01 && distToClosestTarget <= maxLbReach && companion.canMove === 1) {
            const frac = Math.min(1, companion.valuePaipy / distToClosestTarget)
            eyePos.x += dxT * frac
            eyePos.y += dyT * frac
            eyePos.z += dzT * frac
          }
          if (distToClosestTarget <= maxLbReach) {
            companion.canMove = 1
          }
          companion.lastReachEyePos = { x: eyePos.x, y: eyePos.y, z: eyePos.z }
          companion.lastReachEyeAt = Date.now()
        } else {
          companion.valuePaipy = 0
          companion.reverseTrick = 0
          companion.canMove = 0
          companion.lastReachEyePos = null
        }
      } else {
        companion.valuePaipy = 0
        companion.reverseTrick = 0
        companion.canMove = 0
        companion.lastReachEyePos = null
      }

      const delta = isTeleportAckTick
        ? { x: 0, y: 0, z: 0 }
        : { x: nx - prev.x, y: ny - prev.y, z: nz - prev.z }

      try {
        companion.authTick += 1n
        const devP = companion.deviceInfo || resolveDeviceProfile(account, companion.deviceProfile)
        const authPkt = {
          pitch: pitch,
          yaw: yaw,
          position: eyePos,
          move_vector: moveVec,
          head_yaw: yaw,
          input_data: flags,
          input_mode: devP.inputMode || 1,
          play_mode: 0,
          interaction_model: devP.interactionModel != null ? devP.interactionModel : 2,
          interact_rotation: { x: pitch, z: yaw },
          tick: companion.authTick,
          delta: delta,
          block_action: pendingBlockActions,
          analogue_move_vector: moveVec,
          camera_orientation: rotToCameraOrientation(pitch, yaw),
          raw_move_vector: moveVec
        }

        // LifeboatMode / Disabler: 'lifeboat' y 'sml' aplican oscilación SML + jump flags;
        // 'sm' reinicia el tick a 0n.
        if (companion.disabler) {
          if (companion.disablerMode === 'sm') {
            authPkt.tick = 0n
          } else if (!isDirectTpMine && !isHoldTpMine) {
            const phase = Number(companion.authTick % 3n)
            const percent = phase / 3
            const targetY = percent < 0.5 ? 0.02 : -0.02
            authPkt.position.y += targetY * percent
            if (phase === 0) flags.push('start_jumping')
            flags.push('jumping')
          } else {
            const phase = Number(companion.authTick % 3n)
            const percent = phase / 3
            const targetY = percent < 0.5 ? 0.015 : -0.015
            authPkt.position.y += targetY * percent
          }
        }

        const skipNoFallOnScaffold = !!(wt && wt.scaffoldHold && companion.fallDistance < 2.5)
        const noFallActive = !isFly && !skipNoFallOnScaffold && companion.noFall && !isTeleportAckTick && !isDirectTpMine && !isHoldTpMine
        const isDescending = companion.velY < -0.06 || companion.fallDistance >= 1.15
        if (noFallActive && companion.noFallMode === 'noground' && !companion.onGround && isDescending) {
          authPkt.position = { ...authPkt.position, y: authPkt.position.y + 0.035 }
          authPkt.delta = { ...authPkt.delta, y: authPkt.delta.y + 0.035 }
          if (hasBlocks && world.hasSafeGroundWithin(nx, ny, nz, 1.45) === true) {
            companion.fallDistance = 0
          }
        }

        c.queue('player_auth_input', authPkt)
        companion.lastAuthInputPacket = authPkt
        const lastInputPacket = companion.lastAuthInputPacket

        if (noFallActive && !companion.onGround && lastInputPacket && lastInputPacket.position.y !== 0) {
          const stripEdgeFlags = (arr) => arr.filter(f =>
            f !== 'block_action' &&
            f !== 'start_jumping' &&
            f !== 'start_sprinting' &&
            f !== 'stop_sprinting' &&
            f !== 'start_using_item'
          )
          if (companion.noFallMode === 'lifeboat' && isDescending && companion.fallDistance >= 1.65) {
            companion.authTick += 1n
            const noFallPkt = {
              ...lastInputPacket,
              position: { ...lastInputPacket.position, y: lastInputPacket.position.y + 0.01 },
              delta: { x: 0, y: 0.01, z: 0 },
              tick: companion.authTick,
              block_action: undefined,
              input_data: stripEdgeFlags(lastInputPacket.input_data),
              move_vector: { ...lastInputPacket.move_vector },
              analogue_move_vector: { ...lastInputPacket.analogue_move_vector },
              raw_move_vector: { ...lastInputPacket.raw_move_vector }
            }
            c.queue('player_auth_input', noFallPkt)
            if (companion.fallDistance >= 2.2) {
              companion.fallDistance = 0
              companion.velY = Math.max(-0.08, companion.velY)
            }
          } else if (companion.noFallMode === 'vanilla' && companion.fallDistance >= 2.2) {
            companion.authTick += 1n
            const vanillaNoFallPkt = {
              ...lastInputPacket,
              position: { ...lastInputPacket.position, y: lastInputPacket.position.y + 0.002 },
              delta: { x: 0, y: 0, z: 0 },
              tick: companion.authTick,
              block_action: undefined,
              input_data: stripEdgeFlags(lastInputPacket.input_data).filter(f => f !== 'jumping' && f !== 'jump_down'),
              move_vector: { x: 0, z: 0 },
              analogue_move_vector: { x: 0, z: 0 },
              raw_move_vector: { x: 0, z: 0 }
            }
            c.queue('player_auth_input', vanillaNoFallPkt)
            companion.velY = 0
            companion.fallDistance = 0
          } else if (companion.noFallMode === 'nukkit' && companion.velY < -0.1 && companion.fallDistance >= 2.0) {
            companion.authTick += 1n
            const nukkitNoFallPkt = {
              ...lastInputPacket,
              position: { ...lastInputPacket.position, y: lastInputPacket.position.y - 0.01 },
              delta: { x: 0, y: 0, z: 0 },
              tick: companion.authTick,
              block_action: undefined,
              input_data: stripEdgeFlags(lastInputPacket.input_data),
              move_vector: { ...lastInputPacket.move_vector },
              analogue_move_vector: { ...lastInputPacket.analogue_move_vector },
              raw_move_vector: { ...lastInputPacket.raw_move_vector }
            }
            c.queue('player_auth_input', nukkitNoFallPkt)
            companion.velY = 0
            companion.fallDistance = 0
          }
        }
        companion.wasAirDescending = false
      } catch (e) { /* ignorar durante transicion */ }
    }, 50)
    c._authTimer = authTimer

    c.on('start_game', (p) => {
      if (!p) return
      if (p.runtime_entity_id != null) companion.botRuntimeId = p.runtime_entity_id
      if (p.current_tick != null) companion.authTick = BigInt(p.current_tick)
      if (p.server_authoritative_inventory != null) {
        companion.serverAuthInventory = !!p.server_authoritative_inventory
      }
      if (p.server_authoritative_block_breaking != null) {
        companion.serverAuthBlockBreaking = !!p.server_authoritative_block_breaking
      }
      if (Array.isArray(p.itemstates)) registerItemStates(p.itemstates)
      world.onStartGame(p)
      if (p.player_position && (p.player_position.x !== 0 || p.player_position.y !== 0 || p.player_position.z !== 0)) {
        companion.feetPos = {
          x: p.player_position.x,
          y: p.player_position.y - EYE_HEIGHT,
          z: p.player_position.z
        }
        companion.velY = 0
        companion.onGround = true
        liveBotPositions.set(account, companion.feetPos)
      }
    })

    c.on('item_registry', (p) => {
      if (p && Array.isArray(p.itemstates)) registerItemStates(p.itemstates)
      world.onItemRegistry(p)
      if (isParadoxHost) {
        setTimeout(() => {
          if (!c._closed && !companion.spawned && client === c) {
            try { c.write('request_chunk_radius', { chunk_radius: 10, max_radius: 32 }) } catch (e) {}
          }
        }, 350)
      }
    })
    c.on('creative_content', (p) => { world.onCreativeContent(p) })

    c.on('level_chunk', (p) => {
      const info = world.onLevelChunk(p)
      if (info && info.needsSubchunks) {
        for (let absCy = -4; absCy <= 19; absCy++) {
          companion.requestedSubchunks.delete(info.cx + ',' + absCy + ',' + info.cz)
        }
        requestNearbySubchunks(c, !!(companion.tpMine || companion.smStashFinder || !world.isReady))
      }
    })
    c.on('subchunk', (p) => {
      const res = world.onSubChunk(p)
      if (res && Array.isArray(res.retryKeys)) {
        for (const k of res.retryKeys) companion.requestedSubchunks.delete(k)
      }
    })
    c.on('update_block', (p) => world.onUpdateBlock(p))
    c.on('update_block_synced', (p) => world.onUpdateBlock(p))
    c.on('update_subchunk_blocks', (p) => world.onUpdateSubchunkBlocks(p))
    c.on('block_entity_data', (p) => { world.onBlockEntityData(p) })

    c.on('correct_player_move_prediction', (p) => {
      if (!p || !p.position || typeof p.position.x !== 'number') return
      if (p.runtime_entity_id != null && companion.botRuntimeId != null && String(p.runtime_entity_id) !== String(companion.botRuntimeId)) return
      const now = Date.now()
      const prevFeet = companion.feetPos
      const srvFeet = {
        x: p.position.x,
        y: p.position.y - EYE_HEIGHT,
        z: p.position.z
      }
      const corrDist = prevFeet ? Math.hypot(srvFeet.x - prevFeet.x, srvFeet.y - prevFeet.y, srvFeet.z - prevFeet.z) : 0
      const isMinorBeastCorr = !!(companion.beastMode && corrDist < 1.25)
      const isTpBurstSetback = isTpSetback(srvFeet)

      companion.feetPos = srvFeet
      companion.velY = (p.delta && typeof p.delta.y === 'number') ? p.delta.y : 0
      companion.onGround = p.on_ground != null ? !!p.on_ground : true
      if (!isMinorBeastCorr) {
        companion.lastAuthInputPacket = null
        companion.skipMoveTicks = 1
      }
      companion.wasAirDescending = false
      companion.wasSprinting = false
      companion.fallDistance = 0
      companion.correctionsCount += 1
      companion.lastCorrectionAt = now
      if (companion.walkTarget && (companion.walkTarget.tpAura || companion.walkTarget.hunt || companion.walkTarget.beastOrbit || companion.walkTarget.beastReturn)) {
        if (companion.beastMode) {
          if (!isMinorBeastCorr) {
            companion.beastSafeHorizCap = Math.max(1.55, Number(((companion.beastSafeHorizCap || 3.2) * 0.94).toFixed(2)))
            companion.beastSpeedBoost = Math.max(1.45, Number((companion.beastSafeHorizCap * 0.92).toFixed(2)))
            companion.beastSafeVertCap = Math.max(0.85, Number(((companion.beastSafeVertCap || 1.55) * 0.92).toFixed(2)))
            companion.tpAuraDampenUntil = now + 90
          }
        } else {
          companion.tpAuraDampenUntil = now + (companion.disabler ? 450 : 1800)
          if (companion.walkTarget.fly) {
            companion.flyCorrectionTimes.push(now)
            companion.flyCorrectionTimes = companion.flyCorrectionTimes.filter(t => now - t < 3500)
            const limit = companion.disabler ? 6 : 3
            if (companion.flyCorrectionTimes.length >= limit) {
              companion.flyCooldownUntil = now + (companion.disabler ? 2200 : 5000)
              companion.flyCorrectionTimes = []
              addLog('info', 'Ajustando vuelo ' + (companion.walkTarget.hunt ? 'de caza' : 'TP-Aura') + ' por anti-cheat')
            }
          }
        }
      }
      if (companion.walkTarget && (companion.walkTarget.tpMineDirect || companion.tpMineState === 'suffocating')) {
        companion.tpMineLastSetbackAt = now
        const landedInSolid = !!(world.isReady && findSuffocatingBlock(srvFeet, null, true))
        if (landedInSolid) {
          if (companion.tpMineState === 'suffocating') {
            companion.tpMineEscapeRetryCooldownUntil = now + 2200
            companion.walkTarget = { x: srvFeet.x, y: srvFeet.y, z: srvFeet.z, tpMine: true, tpMineHold: true }
          } else {
            companion.tpMineForceDigUntil = now + 2600
            companion.walkTarget = { x: srvFeet.x, y: srvFeet.y, z: srvFeet.z, tpMine: true, tpMineHold: true }
          }
        }
        if (companion.walkTarget && companion.walkTarget.tpMineDirect && !(isTpBurstSetback && corrDist < 6)) {
          companion.tpMineCorrectionTimes.push(now)
          companion.tpMineCorrectionTimes = companion.tpMineCorrectionTimes.filter(t => now - t < 3500)
          if (companion.tpMineCorrectionTimes.length >= 3) {
            companion.tpMineTpCooldownUntil = now + 250
            if (!companion.disabler) companion.tpMineForceDigUntil = now + 4000
            if ((companion.tpMineTpHop || 4.5) > 2.55) {
              companion.tpMineTpHop = Math.max(2.5, Number(((companion.tpMineTpHop || 4.5) - 0.5).toFixed(2)))
              addLog('info', 'TP-Mine: Ajustando paso TP a ' + companion.tpMineTpHop + 'b/tick')
            }
            companion.tpMineCorrectionTimes = []
          }
        }
      }
      liveBotPositions.set(account, companion.feetPos)
    })

    c.on('session', (p) => {
      state.profile = p
      state.authCode = null
      if (p && p.name) botRegistry.set(account, p.name)
      addLog('auth', 'Sesion Xbox lista: ' + (p && p.name ? p.name : botName))
    })

    c.on('player_list', (p) => {
      const list = Array.isArray(p && p.records) ? p.records : (p && p.records && Array.isArray(p.records.records) ? p.records.records : [])
      const fallbackType = p && p.records ? p.records.type : undefined
      for (const rec of list) {
        if (!rec) continue
        const rType = rec.type != null ? rec.type : fallbackType
        const uuid = rec.uuid != null ? String(rec.uuid) : null
        if (rType === 'remove' || rType === 0) {
          if (uuid) {
            const removedSp = companion.serverPlayers.get(uuid)
            const removedName = removedSp && removedSp.name ? String(removedSp.name).toLowerCase() : null
            companion.serverPlayers.delete(uuid)
            if (companion.beastMode && (
              (companion.beastTargetName && removedName && removedName === String(companion.beastTargetName).toLowerCase()) ||
              (companion.beastTargetRid && companion.playerUuids.get(String(companion.beastTargetRid)) === uuid)
            )) {
              triggerBeastReturn('enemigo salio del servidor')
            }
          }
          continue
        }
        const uname = String(rec.username || '')
          .replace(/\u00a7./g, '')
          .replace(/[\u200B-\u200D\uFEFF\r]/g, '')
          .split('\n')[0]
          .trim()
        if (!uname) continue
        const key = uuid || uname.toLowerCase()
        companion.serverPlayers.set(key, {
          uuid: key,
          name: uname,
          xuid: rec.xbox_user_id ? String(rec.xbox_user_id) : '',
          uniqueId: rec.entity_unique_id != null ? String(rec.entity_unique_id) : null,
          platform: rec.build_platform != null ? rec.build_platform : null,
          inServerList: true,
          seenAt: Date.now()
        })
        for (const [erid, euuid] of companion.playerUuids) {
          if (euuid === key) companion.players.set(erid, uname)
        }
      }
    })

    c.on('add_player', (p) => {
      if (!p || !p.username) return
      const rid = String(p.runtime_id)
      const uuidKey = p.uuid ? String(p.uuid) : null
      if (uuidKey) companion.playerUuids.set(rid, uuidKey)
      const rawClean = String(p.username)
        .replace(/\u00a7./g, '')
        .replace(/[\u200B-\u200D\uFEFF\r]/g, '')
        .split('\n')[0]
        .trim()
      const spByUuid = uuidKey ? companion.serverPlayers.get(uuidKey) : null
      const cleanName = (spByUuid && spByUuid.name) ? spByUuid.name : rawClean
      for (const [oldRid, oldName] of companion.players) {
        if (oldRid !== rid && String(oldName).toLowerCase() === cleanName.toLowerCase()) {
          companion.players.delete(oldRid)
          companion.playerUuids.delete(oldRid)
          companion.positions.delete(oldRid)
          companion.posAt.delete(oldRid)
        }
      }
      companion.players.set(rid, cleanName)
      if (p.unique_id != null) companion.uniqueIdToRuntimeId.set(String(p.unique_id), rid)
      if (p.position) {
        companion.positions.set(rid, { x: p.position.x, y: p.position.y, z: p.position.z })
        companion.posAt.set(rid, Date.now())
        if (isInDestWorld() && cleanName) {
          const spInfo = companion.serverPlayers.get(uuidKey || cleanName.toLowerCase()) || {}
          if (!isNpcLikeName(cleanName, !!spInfo.inServerList, spInfo.xuid || '')) {
            recordSquadHuntIntel(cleanName, p.position)
          }
        }
      }
      if (cleanName) {
        const key = uuidKey || cleanName.toLowerCase()
        const prevSp = companion.serverPlayers.get(key) || {}
        companion.serverPlayers.set(key, {
          ...prevSp,
          uuid: key,
          name: cleanName,
          uniqueId: p.unique_id != null ? String(p.unique_id) : prevSp.uniqueId || null,
          inServerList: !!prevSp.inServerList,
          seenAt: Date.now()
        })
      }
      if (isMaster(cleanName, rid)) {
        companion.masterOfflineUntil = 0
        addLog('info', 'Amo detectado en rango: ' + cleanName)
      }
    })

    function recordTargetPos (key, pt) {
      const now = Date.now()
      const prevP = companion.positions.get(key)
      const prevT = companion.posAt.get(key) || 0
      const dt = now - prevT
      if (prevP && dt > 12 && dt < 500) {
        const ticks = dt / 50
        companion.velocities.set(key, {
          vx: Math.max(-1.6, Math.min(1.6, (pt.x - prevP.x) / ticks)),
          vy: Math.max(-1.2, Math.min(1.2, (pt.y - prevP.y) / ticks)),
          vz: Math.max(-1.6, Math.min(1.6, (pt.z - prevP.z) / ticks)),
          at: now
        })
      }
      companion.positions.set(key, pt)
      companion.posAt.set(key, now)
    }

    c.on('move_player', (p) => {
      if (!p) return
      const rid = p.runtime_id ?? p.runtime_entity_id
      if (rid == null) return
      const pos = p.position || p
      if (!pos || typeof pos.x !== 'number') return
      const feet = { x: pos.x, y: pos.y - EYE_HEIGHT, z: pos.z }
      const key = String(rid)
      if (companion.botRuntimeId == null || key !== String(companion.botRuntimeId)) {
        recordTargetPos(key, feet)
        const pName = companion.players.get(key)
        if (isMaster(pName, key)) {
          companion.masterLastPos = { x: feet.x, y: feet.y, z: feet.z }
          companion.masterLastAt = Date.now()
        }
        if (isInDestWorld()) {
          if (pName && !isNpcLikeName(pName, true, '')) {
            recordSquadHuntIntel(pName, feet)
            if (companion.smStashFinder && !isMaster(pName, key) && !isFellowBot(pName)) {
              const rx = Math.round(feet.x)
              const ry = Math.round(feet.y)
              const rz = Math.round(feet.z)
              upsertStashFinding({
                id: 'player:' + pName.toLowerCase(),
                category: 'player',
                title: 'Jugador: ' + pName,
                x: rx,
                y: ry,
                z: rz,
                counts: { [pName]: 1 },
                totalBlocks: 1,
                score: 18,
                foundBy: account,
                foundByName: (state.profile && state.profile.name) || botName,
                server: state.server || state.transferTarget || DEFAULT_SOURCE_HOST
              })
            }
          }
        }
      } else {
        companion.positions.set(key, feet)
        companion.posAt.set(key, Date.now())
      }

      const rr = p.rotation || p.head_rotation || {}
      if (typeof rr.y === 'number') companion.rotations.set(key, rr.y)

      if (companion.botRuntimeId != null && key === String(companion.botRuntimeId)) {
        const prev = companion.feetPos
        companion.feetPos = feet
        companion.spawned = true
        companion.velY = 0
        companion.onGround = true
        companion.groundBaselineY = feet.y
        companion.ownMoveCount += 1
        companion.lastOwnMoveAt = Date.now()
        liveBotPositions.set(account, feet)

        const jumpDist = prev ? Math.hypot(feet.x - prev.x, feet.y - prev.y, feet.z - prev.z) : 0
        const isServerTp = !!(p.mode === 'teleport' || p.mode === 2 || p.mode === 'reset')
        const moveTarget = companion.walkTarget
        const hopLimit = Math.max(2.5, Math.min(6.0, Number(companion.tpMineTpHop) || 4.5))
        const remainBeforeHop = moveTarget && prev ? Math.hypot(moveTarget.x - prev.x, (moveTarget.y ?? prev.y) - prev.y, moveTarget.z - prev.z) : Infinity
        const remainAfterHop = moveTarget && prev ? Math.hypot(moveTarget.x - feet.x, (moveTarget.y ?? feet.y) - feet.y, moveTarget.z - feet.z) : Infinity
        const nowMp = Date.now()
        const isExpectedTpMineHop = !!(
          prev && moveTarget && moveTarget.tpMine && moveTarget.tpMineDirect &&
          companion.tpMineTp &&
          jumpDist > 0.2 && jumpDist <= ((nowMp < (companion.tpGuardUntil || 0)) ? 85 : (hopLimit + 1.25)) &&
          (remainAfterHop + 0.1 < remainBeforeHop || remainAfterHop <= 3.0)
        )
        if (prev && (jumpDist > 3 || isServerTp) && !isExpectedTpMineHop) {
          companion.authTeleports = 1
          companion.skipMoveTicks = 1
          companion.lastAuthInputPacket = null
          companion.wasAirDescending = false
          companion.wasSprinting = false
          companion.fallDistance = 0
          companion.entities.clear()
          companion.velocities.clear()
          companion.attackTarget = null
          companion.walkTarget = null
          companion.requestedSubchunks.clear()
          if (jumpDist > 24) {
            if (pixelBuildTimer) { clearTimeout(pixelBuildTimer); pixelBuildTimer = null }
            pixelBuildQueue = null
            companion.predictedBlocks.clear()
            abortBreakJob()
            releaseMyOreClaims()
            companion.tpMineTarget = null
            companion.tpMineStandTarget = null
            companion.tpMinePickupQueue = []
            companion.tpMineLastPickupPos = null
            companion.tpMinePickupUntil = 0
            companion.tpMineLastSafePos = null
            companion.tpMineBestDist = 9999
            companion.tpMineMoveStartedAt = 0
            companion.tpMineState = companion.tpMine ? 'scanning' : 'idle'
            companion.tpMineProtectedHits = 0
            companion.tpMineExploreTarget = null
            companion.huntWaypoints = []
            companion.huntBoundsKey = ''
            companion.huntWaypointIdx = 0
            companion.huntWpStartedAt = 0
            if (jumpDist > 128 || !isInDestWorld()) {
              // Cambio real de mundo/subservidor: limpiar cache de jugadores del lobby para evitar colision de runtime IDs
              companion.players.clear()
              companion.positions.clear()
              companion.posAt.clear()
              companion.rotations.clear()
              companion.uniqueIdToRuntimeId.clear()
              companion.playerUuids.clear()
              companion.serverPlayers.clear()
              companion.spawnGraceUntil = Date.now() + 3500
              companion.tpMineSpawnPos = { x: feet.x, y: feet.y, z: feet.z }
            }
            if (state.transferSent || state.phase === 'dest') {
              confirmDestWorld('move_player')
            }
          }
          if (!world.isReady || jumpDist > 64 || !isInDestWorld() || !world.hasColumnAt(feet.x, feet.z)) {
            world.resetVerification()
          } else {
            world.verifyAt(feet)
          }
          const now = Date.now()
          for (const [prid, t] of companion.posAt) {
            if (now - t > 3000) {
              companion.positions.delete(prid)
              companion.posAt.delete(prid)
            }
          }
          requestNearbySubchunks(c, !!companion.tpMine)
          addLog('info', 'Teletransporte completado; mundo actualizado')
        }
      }
    })

    c.on('add_entity', (p) => {
      if (!p || p.runtime_id == null) return
      const rid = String(p.runtime_id)
      if (p.unique_id != null) companion.uniqueIdToRuntimeId.set(String(p.unique_id), rid)
      const pos = p.position ? { x: p.position.x, y: p.position.y, z: p.position.z } : null
      const tipo = String(p.entity_type || '').toLowerCase().replace(/^minecraft:/, '')
      companion.entities.set(rid, { tipo: p.entity_type || '', position: pos })
      if (pos) recordTargetPos(rid, pos)
      if (pos && companion.smStashFinder && isInDestWorld() && (tipo.includes('chest_minecart') || tipo.includes('hopper_minecart'))) {
        const rx = Math.round(pos.x)
        const ry = Math.round(pos.y)
        const rz = Math.round(pos.z)
        upsertStashFinding({
          id: `ent:${Math.floor(rx / 12)},${Math.floor(ry / 16)},${Math.floor(rz / 12)}:${tipo}`,
          category: 'stash',
          x: rx,
          y: ry,
          z: rz,
          counts: { [tipo]: 1 },
          totalBlocks: 1,
          score: 22,
          foundBy: account,
          foundByName: (state.profile && state.profile.name) || botName,
          server: state.server || state.transferTarget || DEFAULT_SOURCE_HOST
        })
      }
    })

    c.on('move_entity', (p) => {
      if (!p || p.runtime_entity_id == null || !p.position) return
      const key = String(p.runtime_entity_id)
      const pt = { x: p.position.x, y: p.position.y, z: p.position.z }
      recordTargetPos(key, pt)
      const ent = companion.entities.get(key)
      if (ent) ent.position = pt
    })

    c.on('move_entity_delta', (p) => {
      if (!p || p.runtime_entity_id == null) return
      if (!['x', 'y', 'z'].some(a => typeof p[a] === 'number')) return
      const key = String(p.runtime_entity_id)
      const prev = companion.positions.get(key) || { x: 0, y: 0, z: 0 }
      const pt = {
        x: p.x != null ? p.x : prev.x,
        y: p.y != null ? p.y : prev.y,
        z: p.z != null ? p.z : prev.z
      }
      recordTargetPos(key, pt)
      const ent = companion.entities.get(key)
      if (ent) ent.position = pt
    })

    c.on('remove_entity', (p) => {
      const rawId = p && (p.entity_id_self ?? p.runtime_entity_id)
      if (rawId == null) return
      const rawStr = String(rawId)
      const key = companion.uniqueIdToRuntimeId.get(rawStr) || rawStr
      const wasBeastTarget = !!(companion.beastMode && ((companion.beastTargetRid && String(companion.beastTargetRid) === key) || (companion.attackTarget && String(companion.attackTarget) === key)))
      const deadName = companion.players.get(key) || companion.beastTargetName
      companion.uniqueIdToRuntimeId.delete(rawStr)
      companion.entities.delete(key)
      companion.positions.delete(key)
      companion.posAt.delete(key)
      companion.velocities.delete(key)
      companion.rotations.delete(key)
      if (companion.attackTarget === key) companion.attackTarget = null
      if (wasBeastTarget) {
        triggerBeastReturn(deadName ? (deadName + ' murio o salio') : 'objetivo desaparecio')
      }
    })

    c.on('player_hotbar', (p) => {
      if (p && p.selected_slot != null) companion.selectedSlot = p.selected_slot
    })
    c.on('inventory_content', (p) => {
      if (!p || !Array.isArray(p.input)) return
      const win = p.window_id
      if (win === 'inventory' || win === 0) {
        companion.invContainer = p.container || null
        companion.inventory.clear()
        p.input.forEach((it, i) => {
          const norm = normalizeItem(it)
          if (norm) companion.inventory.set(i, norm)
        })
        companion.weaponSlot = null
        companion.pickaxeSlot = null
      } else if (win === 'armor' || win === 120) {
        companion.armorContainer = p.container || null
        companion.armorInventory.clear()
        p.input.forEach((it, i) => {
          const norm = normalizeItem(it)
          if (norm) companion.armorInventory.set(i, norm)
        })
      }
    })
    c.on('inventory_slot', (p) => {
      if (!p) return
      const win = p.window_id
      const norm = normalizeItem(p.item)
      if (win === 'inventory' || win === 0) {
        if (companion.eatingUntil && companion.eatingSlot === p.slot) {
          const newCount = norm ? (norm.count || 1) : 0
          if (newCount < companion.eatingInitialCount) {
            companion.eatingCompletedByServer = true
          }
        }
        if (norm) companion.inventory.set(p.slot, norm)
        else companion.inventory.delete(p.slot)
        if (companion.weaponSlot === p.slot || (norm && weaponScore(norm) > 0)) {
          companion.weaponSlot = null
        }
        if (companion.pickaxeSlot === p.slot || (norm && pickaxeScore(norm) > 0)) {
          companion.pickaxeSlot = null
        }
      } else if (win === 'armor' || win === 120) {
        if (norm) {
          companion.armorInventory.set(p.slot, norm)
          companion.armorFailCount = 0
          companion.armorCooldownUntil = 0
        } else {
          companion.armorInventory.delete(p.slot)
        }
      }
    })
    c.on('entity_event', (p) => {
      if (!p || companion.botRuntimeId == null) return
      if (String(p.runtime_entity_id) !== String(companion.botRuntimeId)) return
      const ev = String(p.event_id || '').toLowerCase()
      if (ev.includes('hurt')) {
        companion.lastHurtAt = Date.now()
      }
      if (companion.eatingUntil && (ev.includes('use_item_complete') || ev.includes('eat_item'))) {
        if (ev.includes('use_item_complete') || (Date.now() - companion.eatingStartedAt > 1100)) {
          companion.eatingCompletedByServer = true
        }
      }
    })
    c.on('mob_armor_equipment', (p) => {
      if (!p || companion.botRuntimeId == null) return
      if (String(p.runtime_entity_id) !== String(companion.botRuntimeId)) return
      const pieces = [p.helmet, p.chestplate, p.leggings, p.boots]
      pieces.forEach((it, idx) => {
        const norm = normalizeItem(it)
        if (norm) {
          const prev = companion.armorInventory.get(idx)
          if (!norm.has_stack_id && prev && prev.network_id === norm.network_id && prev.has_stack_id) {
            norm.has_stack_id = true
            norm.stack_id = prev.stack_id
          }
          companion.armorInventory.set(idx, norm)
          companion.armorFailCount = 0
          companion.armorCooldownUntil = 0
        } else {
          companion.armorInventory.delete(idx)
        }
      })
    })
    c.on('container_open', (p) => {
      if (p && (p.window_id === 'inventory' || p.window_id === 0)) {
        companion.inventoryOpen = true
      }
    })
    c.on('container_close', (p) => {
      if (!p || p.window_id === 'inventory' || p.window_id === 0) {
        companion.inventoryOpen = false
      }
    })
    c.on('item_stack_response', (p) => {
      if (!p || !Array.isArray(p.responses)) return
      const nowResp = Date.now()
      for (const [kReq, meta] of companion.pendingStackRequests) {
        if (!meta || (nowResp - meta.ts) > 15000) companion.pendingStackRequests.delete(kReq)
      }
      for (const r of p.responses) {
        if (!r) continue
        const pending = r.request_id != null ? companion.pendingStackRequests.get(r.request_id) : null
        if (r.request_id != null) companion.pendingStackRequests.delete(r.request_id)

        if (r.status === 'ok' || r.status === 0) {
          if (pending) {
            if (pending.kind === 'move') {
              const curFrom = companion.inventory.get(pending.fromSlot)
              const curTo = companion.inventory.get(pending.toSlot)
              if (curFrom) companion.inventory.set(pending.toSlot, curFrom)
              else companion.inventory.delete(pending.toSlot)
              if (curTo) companion.inventory.set(pending.fromSlot, curTo)
              else companion.inventory.delete(pending.fromSlot)
              companion.weaponSlot = null
              companion.pickaxeSlot = null
            } else if (pending.kind === 'armor') {
              const curFrom = companion.inventory.get(pending.fromSlot) || pending.pickItem
              const curArmor = companion.armorInventory.get(pending.piece) || pending.curItem
              const returnSlot = pending.invFreeSlot != null ? pending.invFreeSlot : pending.fromSlot
              if (pending.invFreeSlot != null) companion.inventory.delete(pending.fromSlot)
              if (curArmor && curArmor.network_id) companion.inventory.set(returnSlot, curArmor)
              else companion.inventory.delete(pending.fromSlot)
              if (curFrom && curFrom.network_id) companion.armorInventory.set(pending.piece, curFrom)
              companion.weaponSlot = null
              companion.pickaxeSlot = null
              companion.armorFailCount = 0
              companion.armorCooldownUntil = 0
            } else if (pending.kind === 'drop') {
              companion.inventory.delete(pending.slot)
              companion.weaponSlot = null
              companion.pickaxeSlot = null
            }
          } else {
            companion.armorFailCount = 0
            companion.armorCooldownUntil = 0
          }

          if (Array.isArray(r.containers)) {
            for (const cInfo of r.containers) {
              if (!cInfo || !cInfo.slot_type || !Array.isArray(cInfo.slots)) continue
              const cid = String(cInfo.slot_type.container_id || '')
              for (const sInfo of cInfo.slots) {
                if (!sInfo || sInfo.slot == null) continue
                const sIdx = Number(sInfo.slot)
                const applyToMap = (targetMap, key) => {
                  if (sInfo.count === 0) {
                    targetMap.delete(key)
                    return
                  }
                  const existing = targetMap.get(key)
                  if (!existing) return
                  const updated = { ...existing, count: sInfo.count != null ? sInfo.count : existing.count }
                  if (sInfo.item_stack_id_presence && sInfo.item_stack_id != null) {
                    updated.has_stack_id = sInfo.item_stack_id !== 0
                    updated.stack_id = sInfo.item_stack_id
                  }
                  if (sInfo.durability_correction != null && sInfo.durability_correction > 0) {
                    updated.metadata = sInfo.durability_correction
                  }
                  targetMap.set(key, updated)
                }
                if (cid === 'hotbar') applyToMap(companion.inventory, sIdx)
                else if (cid === 'inventory') applyToMap(companion.inventory, sIdx < 27 ? (sIdx + 9) : sIdx)
                else if (cid === 'hotbar_and_inventory') applyToMap(companion.inventory, sIdx)
                else if (cid === 'armor') applyToMap(companion.armorInventory, sIdx)
              }
            }
          }
        } else {
          companion.armorStrategy = (companion.armorStrategy + 1) % 4
          if (!pending || pending.kind === 'armor') {
            companion.armorFailCount += 1
            if (companion.armorFailCount === 1) {
              addLog('info', 'Ajustando modo de inventario para armadura...')
            } else if (companion.armorFailCount >= 4) {
              companion.armorCooldownUntil = Date.now() + 30000
              companion.armorFailCount = 0
              addLog('info', 'Servidor rechazo cambio de armadura; pausa de 30s para evitar expulsion')
            }
          } else if (pending.kind === 'move') {
            companion.swapCooldownUntil = Date.now() + 2500
          }
        }

        if (companion.inventoryOpen) {
          try {
            c.queue('container_close', { window_id: 'inventory', window_type: 'inventory', server: false })
            companion.inventoryOpen = false
          } catch (e) {}
        }
      }
    })

    c.on('text', (p) => {
      if (!p || !p.message) return
      let rawMsg = String(p.message)
      if (rawMsg.startsWith('{')) {
        try {
          const parsed = JSON.parse(rawMsg)
          if (parsed && Array.isArray(parsed.rawtext)) {
            rawMsg = parsed.rawtext.map(r => {
              if (!r) return ''
              if (r.text) return r.text
              if (r.translate) {
                const args = r.with && Array.isArray(r.with.rawtext)
                  ? r.with.rawtext.map(w => w.text || w.translate || '').filter(Boolean)
                  : []
                return args.length ? (r.translate + ' (' + args.join(', ') + ')') : r.translate
              }
              return ''
            }).join('')
          }
        } catch (e) { /* mantener texto original */ }
      }
      const msg = rawMsg.replace(/\u00a7./g, '').trim()
      if (msg) addLog('chat', (p.source_name ? p.source_name + ': ' : '') + msg)
      if (/Lifeboat Survival Mode/i.test(msg)) {
        confirmDestWorld('chat')
      } else if (/Welcome to Lifeboat/i.test(msg) && state.phase === 'source' && !state.transferSent) {
        setTimeout(() => maybeSendTransfer(), 800)
      }
      const m = msg.match(/^(.+?) would like to teleport to you/i)
      if (m && companion.master && m[1].trim().toLowerCase() === companion.master.toLowerCase()) {
        sendCommand(c, '/tpaccept')
      }
      if (/cannot teleport while in combat/i.test(msg)) {
        companion.lastAutoTpa = Date.now()
      }
      if (/Unable to find|Player not found|no encontrado/i.test(msg)) {
        companion.masterOfflineUntil = Date.now() + 45000
      }
      if (companion.beastMode && companion.beastTargetName) {
        const tLow = String(companion.beastTargetName).trim().toLowerCase()
        if (tLow && msg.toLowerCase().includes(tLow) && /(?:was slain|was killed|died|fell from|burned|drowned|blew up|was shot|left the game|disconnected|eliminad|murio)/i.test(msg)) {
          if (!companion.beastTargetRid || !companion.positions.has(String(companion.beastTargetRid))) {
            triggerBeastReturn('enemigo eliminado/desconectado')
          }
        }
      }
      if (/^(You died|You were slain|You were shot)|death\.attack\./i.test(msg)) {
        companion.attackTarget = null
        companion.beastTargetRid = null
        companion.beastReturning = false
        companion.walkTarget = null
        companion.eatingUntil = 0
        companion.eatingSlot = null
        setTimeout(() => {
          if (c._closed) return
          try {
            c.queue('respawn', {
              position: { x: 0, y: 0, z: 0 },
              state: 'client_ready',
              runtime_entity_id: BigInt(companion.botRuntimeId || 0)
            })
          } catch (e) {}
        }, 800)
      }
    })

    c.on('respawn', (p) => {
      companion.entities.clear()
      companion.players.clear()
      companion.positions.clear()
      companion.posAt.clear()
      companion.velocities.clear()
      companion.rotations.clear()
      companion.uniqueIdToRuntimeId.clear()
      companion.playerUuids.clear()
      companion.attackTarget = null
      companion.walkTarget = null
      companion.velY = 0
      companion.onGround = true
      companion.lastAuthInputPacket = null
      companion.wasAirDescending = false
      companion.wasSprinting = false
      companion.fallDistance = 0
      companion.authTeleports = 1
      companion.skipMoveTicks = 1
      companion.spawnGraceUntil = Date.now() + 3500
      world.resetVerification()
      if (p && p.position && (p.position.x !== 0 || p.position.y !== 0 || p.position.z !== 0)) {
        companion.feetPos = { x: p.position.x, y: p.position.y - EYE_HEIGHT, z: p.position.z }
        liveBotPositions.set(account, companion.feetPos)
      }
      if (state.transferSent || state.phase === 'dest') {
        confirmDestWorld('respawn')
      }
    })

    c.on('update_attributes', (p) => {
      if (!p || !Array.isArray(p.attributes)) return
      const rid = String(p.runtime_entity_id)
      const hp = p.attributes.find(a => String(a && a.name || '').includes('health'))
      if (hp && typeof hp.current === 'number') {
        const ent = companion.entities.get(rid)
        if (ent) ent.hp = hp.current
        if (companion.botRuntimeId != null && rid === String(companion.botRuntimeId)) {
          if (hp.current < companion.botHealth) {
            companion.lastHurtAt = Date.now()
            if (hp.current <= 14.5) companion.eatCooldownUntil = 0
          }
          if (companion.eatingUntil && hp.current > companion.eatingInitialHealth + 0.5) {
            companion.eatingCompletedByServer = true
          }
          companion.botHealth = hp.current
          if (hp.current <= 0) {
            companion.attackTarget = null
            companion.walkTarget = null
          }
          if (companion.autoEscape && state.status === 'joined') {
            const threshold = companion.escapeHp * 2
            if (hp.current > threshold + 4) companion.escaped = false
            if (hp.current > 0 && hp.current <= threshold) triggerEscape()
          }
        } else if (hp.current <= 0) {
          const wasBeastTarget = !!(companion.beastMode && ((companion.beastTargetRid && String(companion.beastTargetRid) === rid) || (companion.attackTarget && String(companion.attackTarget) === rid)))
          const deadName = companion.players.get(rid) || companion.beastTargetName
          companion.entities.delete(rid)
          companion.positions.delete(rid)
          companion.posAt.delete(rid)
          companion.velocities.delete(rid)
          if (companion.attackTarget === rid) companion.attackTarget = null
          if (wasBeastTarget) {
            triggerBeastReturn(deadName ? (deadName + ' abatido') : 'enemigo abatido')
          }
        }
      }
      if (companion.botRuntimeId != null && rid === String(companion.botRuntimeId)) {
        const hunger = p.attributes.find(a => String(a && a.name || '').includes('hunger'))
        if (hunger && typeof hunger.current === 'number') {
          if (companion.eatingUntil && hunger.current > companion.eatingInitialHunger) {
            companion.eatingCompletedByServer = true
          }
          companion.botHunger = hunger.current
        }
      }
    })

    c.on('join', () => {
      try { companion.botRuntimeId = c.entityId } catch (e) { companion.botRuntimeId = null }
      lastServerPacketAt = Date.now()
      connectRetries = 0
      destRetries = 0
      state.status = 'joined'
      state.server = host + ':' + port
      companion.confirmedDestWorld = (!state.transferTarget || state.phase === 'dest')
      botOnline.add(account)
      addLog('info', 'Unido al servidor ' + host + ':' + port)

      if (stableJoinTimer) clearTimeout(stableJoinTimer)
      stableJoinTimer = setTimeout(() => {
        if (!manuallyStopped && client === c && !c._closed) autoRejoins = 0
      }, 20000)

      let didPostSpawn = false
      const postSpawn = () => {
        if (didPostSpawn || c._closed || manuallyStopped || c._manuallyClosed) return
        didPostSpawn = true
        companion.spawned = true
        companion.velY = 0
        companion.onGround = true
        setTimeout(() => {
          if (c._closed || manuallyStopped || c._manuallyClosed) return
          if (state.phase === 'dest' && state.teleportPlayer && !companion.tpMine) {
            const cmd = buildTeleportCommand(state.teleportPlayer)
            state.status = 'teleporting'
            state.lastAction = cmd
            sendCommand(c, cmd)
            state.phase = 'done'
            setTimeout(() => {
              if (client === c && !c._closed && state.status === 'teleporting') state.status = 'joined'
            }, 3000)
          }
          maybeSendTransfer()
        }, 2000)
      }
      c.once('spawn', postSpawn)
      setTimeout(postSpawn, 4500)
    })

    c.on('kick', (p) => {
      const reason = String(p && p.message ? p.message : 'Sin motivo')
      addLog('error', 'Expulsado: ' + reason)
      setStatus('error', 'Expulsado: ' + reason)
      if (!manuallyStopped && !c._manuallyClosed) {
        const alreadyIn = /already logged in|another location|already connected/i.test(reason)
        scheduleRejoin(alreadyIn ? 10000 : 6000)
      }
    })

    c.on('transfer', (p) => {
      if (!p || manuallyStopped || c._manuallyClosed) return
      if (transferRetryTimer) { clearTimeout(transferRetryTimer); transferRetryTimer = null }
      state.transferDestination = { host: String(p.server_address || ''), port: Number(p.port) || 19132 }
      addLog('info', 'Paquete transfer -> ' + state.transferDestination.host + ':' + state.transferDestination.port)
    })

    c.on('close', () => {
      addLog('info', 'Conexion cerrada')
      if (transferRetryTimer) { clearTimeout(transferRetryTimer); transferRetryTimer = null }
      if (connWatchdogTimer) { clearInterval(connWatchdogTimer); connWatchdogTimer = null }
      if (stableJoinTimer) { clearTimeout(stableJoinTimer); stableJoinTimer = null }
      botOnline.delete(account)
      liveBotPositions.delete(account)
      if (c._authTimer) clearInterval(c._authTimer)
      if (manuallyStopped || c._manuallyClosed) {
        if (client === c) client = null
        return
      }
      if (state.phase === 'source' && state.transferSent && state.transferDestination && state.transferDestination.host) {
        state.transferSent = false
        destRetries = 0
        const dest = state.transferDestination
        state.phase = 'dest'
        setStatus('connecting', 'Transfiriendo a ' + dest.host + ':' + dest.port)
        openClient(dest.host, dest.port)
      } else {
        const wasActive = ['joined', 'teleporting', 'transferring', 'connecting'].includes(state.status)
        if (state.status !== 'error') setStatus('offline', 'Desconectado')
        state.phase = 'idle'
        client = null
        if (wasActive) scheduleRejoin(4500)
      }
    })

    c.on('error', (e) => {
      const msg = sanitizeAuthErrorMsg(e)
      if (manuallyStopped || c._manuallyClosed) {
        addLog('auth', msg)
        return
      }
      const isFatalAccount = /does not have an Xbox profile|banned by Xbox|Terms of Service|proof of age|under 18|not given you permission|region that Xbox/i.test(msg)
      const fatalMsg = isFatalAccount ? formatXboxAccountError(msg) : null
      const isUnauthorized = /401 Unauthorized|"error"\s*:\s*"UNAUTHORIZED"/i.test(msg)
      const isRateLimit = /429|too many requests|rate.?limit/i.test(msg)
      const isAuth = !isFatalAccount && /auth|xbox|token|expired|device_code|user_code|auth_code|live|invalid_grant|400 Bad Request|UNAUTHORIZED|401/i.test(msg)
      const isTransientNet = /timed out|timeout|econnreset|etimedout|epipe|enotfound|eai_again|enetunreach|ehostunreach|raknet|socket|ping|network|fetch failed|client closed during discovery|429|502|503/i.test(msg)
      if (isRateLimit) {
        noteAuthRateLimit(25000)
      }
      if (isUnauthorized) {
        clearXboxTokenCaches()
      }
      if (isAuth || isFatalAccount) {
        authflow = null
        state.authCode = null
      }
      if (fatalMsg) {
        clearXboxTokenCaches()
        if (/does not have an Xbox profile|banned by Xbox/i.test(msg)) {
          const { dir } = resolveAuthDir()
          try {
            if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
          } catch {}
        }
        addLog('error', fatalMsg)
        setStatus('error', fatalMsg)
        try { c.close() } catch {}
        client = null
        return
      }
      if (state.phase === 'dest' && state.transferDestination && state.transferDestination.host && isTransientNet && destRetries < 2) {
        destRetries++
        const dest = state.transferDestination
        const destDelay = isRateLimit ? Math.max(20000, 12000 * destRetries) : 2500 * destRetries
        addLog(isRateLimit ? 'auth' : 'error', msg)
        setStatus('connecting', 'Reintentando destino ' + dest.host + ' (' + destRetries + '/2)...')
        try { c.close() } catch {}
        client = null
        const errSess = authSessionId
        if (errorRetryTimer) clearTimeout(errorRetryTimer)
        errorRetryTimer = setTimeout(() => {
          errorRetryTimer = null
          if (manuallyStopped || authSessionId !== errSess) return
          if (!client || client._closed) openClient(dest.host, dest.port)
        }, destDelay)
        return
      }
      if ((isTransientNet || isAuth) && connectRetries < 5) {
        connectRetries++
        const delay = isRateLimit ? Math.max(22000, 12000 * connectRetries) : (isAuth ? 4000 : Math.min(12000, 2500 * connectRetries))
        if (isRateLimit) {
          addLog('auth', 'Limite temporal Xbox/Minecraft (429); reintentando en ' + Math.round(delay / 1000) + 's (' + connectRetries + '/5)...')
        } else {
          addLog('error', msg)
        }
        setStatus('connecting', 'Reintentando conexion (' + connectRetries + '/5)...')
        try { c.close() } catch {}
        client = null
        const errSess = authSessionId
        if (errorRetryTimer) clearTimeout(errorRetryTimer)
        errorRetryTimer = setTimeout(() => {
          errorRetryTimer = null
          if (manuallyStopped || authSessionId !== errSess) return
          if (!client || client._closed) {
            start({ source: state.lastSource })
          }
        }, delay)
        return
      }
      addLog('error', msg)
      setStatus('error', 'Error: ' + msg)
      try { c.close() } catch {}
      client = null
      if (isTransientNet) scheduleRejoin(isRateLimit ? 25000 : 10000)
    })

    return c
  }

  function confirmDestWorld (reason) {
    if (transferRetryTimer) { clearTimeout(transferRetryTimer); transferRetryTimer = null }
    const wasConfirmed = companion.confirmedDestWorld
    companion.confirmedDestWorld = true
    state.phase = 'dest'
    if (state.status === 'transferring') {
      state.status = 'joined'
      state.lastAction = 'En mundo destino (' + (state.transferTarget || DEFAULT_TRANSFER_TARGET) + ')'
    }
    if (!wasConfirmed) {
      addLog('info', 'Confirmado ingreso a ' + (state.transferTarget || DEFAULT_TRANSFER_TARGET) + ' (' + reason + ')')
      if (companion.tpMine && client && !client._closed) {
        companion.requestedSubchunks.clear()
        requestNearbySubchunks(client, true)
      }
      const m = companion.master || state.teleportPlayer
      if (m && Date.now() >= companion.masterOfflineUntil && !companion.tpMine) {
        const delay = 400 + slotIndexForAccount(account) * 350
        setTimeout(() => {
          if (!client || client._closed || !companion.confirmedDestWorld || manuallyStopped) return
          tpa(m, false)
        }, delay)
      }
    }
  }

  function scheduleTransferRetry (target) {
    if (transferRetryTimer) clearTimeout(transferRetryTimer)
    transferRetryTimer = setTimeout(() => {
      transferRetryTimer = null
      if (!client || client._closed || companion.confirmedDestWorld || state.transferDestination || manuallyStopped) return
      if (transferRetries < 3) {
        transferRetries += 1
        addLog('info', 'Reintentando /transfer ' + target + ' (' + transferRetries + '/3)...')
        setStatus('transferring', '/transfer ' + target + ' (reintento ' + transferRetries + '/3)')
        sendCommand(client, '/transfer ' + target)
        scheduleTransferRetry(target)
      } else {
        addLog('error', 'No se confirmo transferencia a ' + target + '; reiniciando conexion...')
        const activeC = client
        client = null
        try { if (activeC) { activeC._manuallyClosed = true; activeC.close() } } catch {}
        scheduleRejoin(3500)
      }
    }, 5500)
  }

  function maybeSendTransfer () {
    if (state.phase !== 'source' || state.status !== 'joined' || state.transferSent || manuallyStopped) return
    const target = state.transferTarget || DEFAULT_TRANSFER_TARGET
    state.transferSent = true
    transferRetries = 0
    companion.confirmedDestWorld = false
    companion.spawnGraceUntil = Date.now() + 6500
    setStatus('transferring', '/transfer ' + target)
    sendCommand(client, '/transfer ' + target)
    scheduleTransferRetry(target)
  }

  function scheduleRejoin (delayMs) {
    if (manuallyStopped || autoRejoinTimer || autoRejoins >= 8) return
    const baseDelay = delayMs || Math.min(25000, 4500 * (autoRejoins + 1))
    autoRejoinTimer = setTimeout(() => {
      autoRejoinTimer = null
      if (manuallyStopped) return
      if (client && !client._closed) return
      autoRejoins++
      addLog('info', 'Reconectando automaticamente (' + autoRejoins + '/8)...')
      start({ source: state.lastSource })
    }, baseDelay)
  }

  function clearXboxTokenCaches () {
    const { dir } = resolveAuthDir()
    try {
      if (!fs.existsSync(dir)) return
      for (const f of fs.readdirSync(dir)) {
        if (/_(xbl|bed|pfb|mcs)-cache\.json$/i.test(f)) {
          try { fs.unlinkSync(path.join(dir, f)) } catch {}
        }
      }
    } catch {}
  }

  function formatXboxAccountError (msg) {
    if (/does not have an Xbox profile/i.test(msg)) {
      return 'Esta cuenta Microsoft no tiene perfil/Gamertag de Xbox. Inicia sesion una vez en https://www.xbox.com/play para crear el Gamertag y vuelve a conectar.'
    }
    if (/banned by Xbox/i.test(msg)) {
      return 'La cuenta fue suspendida por Xbox Live y no puede iniciar sesion.'
    }
    if (/Terms of Service/i.test(msg)) {
      return 'La cuenta debe aceptar los Terminos de Servicio de Xbox en https://www.xbox.com antes de conectar.'
    }
    if (/not given you permission|under 18|proof of age/i.test(msg)) {
      return 'La cuenta tiene restriccion familiar/edad en Microsoft Family y requiere aprobacion o verificacion de edad.'
    }
    if (/region that Xbox/i.test(msg)) {
      return 'Xbox Live bloqueo el inicio de sesion por restriccion regional.'
    }
    if (/limit for playtime/i.test(msg)) {
      return 'La cuenta alcanzo su limite de tiempo de juego configurado en Microsoft Family.'
    }
    return null
  }

  async function verifyXboxHandshake (currentSessionId, diagnosticOnly = false) {
    if (authSessionId !== currentSessionId) return false
    authHandshakeInProgress = true
    addLog('auth', '[' + account + '] Diagnosticando handshake con Xbox Live (' + (authRetries + 1) + '/' + MAX_AUTH_RETRIES + ')...')
    setStatus('connecting', 'Verificando handshake Xbox Live (' + (authRetries + 1) + '/' + MAX_AUTH_RETRIES + ')...')

    const flow = getAuthflow()
    if (!flow) {
      addLog('error', '[' + account + '] No se pudo inicializar Authflow')
      setStatus('error', 'Error al inicializar Authflow')
      authHandshakeInProgress = false
      return false
    }

    const hasCached = hasCachedAuth()
    const queuedCooldownMs = Math.max(0, authRateState.nextAllowedAt - Date.now())
    let timeoutMs = ((hasCached || hasLiveCache()) ? 45000 : 900000) + queuedCooldownMs

    let timer = null
    let rejectTimeout = null
    const timeoutPromise = new Promise((_, reject) => {
      rejectTimeout = reject
      timer = setTimeout(() => {
        try { if (flow && flow.msa) flow.msa.polling = false } catch {}
        reject(new Error('Timeout en handshake Xbox Live tras ' + Math.round(timeoutMs / 1000) + 's'))
      }, timeoutMs)
    })

    onDeviceCodeHook = () => {
      if (diagnosticOnly) {
        if (timer) { clearTimeout(timer); timer = null }
        state.authCode = null
        try { if (flow && flow.msa) flow.msa.polling = false } catch {}
        if (rejectTimeout) rejectTimeout(new Error('NEEDS_REAUTH'))
        return false
      }
      if (timeoutMs < 900000) {
        timeoutMs = 900000
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          try { if (flow && flow.msa) flow.msa.polling = false } catch {}
          if (rejectTimeout) rejectTimeout(new Error('Timeout en handshake Xbox Live tras 900s'))
        }, timeoutMs)
      }
      return true
    }

    try {
      const xsts = await Promise.race([
        flow.getXboxToken('https://multiplayer.minecraft.net/'),
        timeoutPromise
      ])
      if (authSessionId !== currentSessionId) {
        if (timer) clearTimeout(timer)
        try { if (flow && flow.msa) flow.msa.polling = false } catch {}
        return false
      }
      if (!xsts) throw new Error('Respuesta XSTS vacía de Xbox Live')

      loadCachedProfileFromDisk()
      let decodedProfile = null
      const needBedrockChain = diagnosticOnly && (!hasValidBedrockCache() || !(state.profile && state.profile.name))
      if (needBedrockChain) {
        const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
        const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
        const chain = await Promise.race([
          flow.getMinecraftBedrockChain(pub),
          timeoutPromise
        ])
        if (authSessionId !== currentSessionId) {
          if (timer) clearTimeout(timer)
          try { if (flow && flow.msa) flow.msa.polling = false } catch {}
          return false
        }
        if (Array.isArray(chain) && chain[1]) {
          try {
            const payload = JSON.parse(Buffer.from(chain[1].split('.')[1], 'base64').toString('utf8'))
            if (payload && payload.extraData) decodedProfile = payload.extraData
          } catch {}
        }
      }
      if (timer) clearTimeout(timer)

      authRetries = 0
      state.authCode = null
      state.profile = {
        name: (decodedProfile && decodedProfile.displayName) || (state.profile && state.profile.name) || null,
        xuid: (decodedProfile && decodedProfile.XUID) || xsts.userXUID || (state.profile && state.profile.xuid) || null,
        hash: xsts.userHash || (state.profile && state.profile.hash) || null,
        expiresOn: xsts.expiresOn || (state.profile && state.profile.expiresOn) || null
      }
      if (state.profile.name) {
        botRegistry.set(account, String(state.profile.name))
      }
      saveConfig()
      addLog('auth', '[' + account + '] Handshake Xbox Live verificado' + (state.profile.name ? ' (' + state.profile.name + ')' : '') + '.')
      if (diagnosticOnly && (!client || client._closed)) {
        setStatus('offline', 'Xbox Live verificado (listo para conectar)')
      }
      return true
    } catch (err) {
      if (timer) clearTimeout(timer)
      try { if (flow && flow.msa) flow.msa.polling = false } catch {}
      if (authSessionId !== currentSessionId) return false

      const msg = sanitizeAuthErrorMsg(err)
      if (msg === 'AUTH_ABORTED' || manuallyStopped) return false
      if (msg === 'NEEDS_REAUTH') {
        state.authCode = null
        authflow = null
        const reauthMsg = 'Sesion Microsoft/Xbox expirada o revocada; pulsa Conectar para vincular de nuevo.'
        addLog('auth', '[' + account + '] ' + reauthMsg)
        setStatus('error', reauthMsg)
        return false
      }
      const fatalMsg = formatXboxAccountError(msg)
      if (fatalMsg) {
        state.authCode = null
        authflow = null
        clearXboxTokenCaches()
        if (/does not have an Xbox profile|banned by Xbox/i.test(msg)) {
          const { dir } = resolveAuthDir()
          try {
            if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
          } catch {}
        }
        addLog('auth', '[' + account + '] ' + fatalMsg)
        setStatus('error', fatalMsg)
        return false
      }

      const isRateLimit = /429|too many requests|rate.?limit/i.test(msg)
      if (isRateLimit) {
        noteAuthRateLimit(25000)
      }

      if (/invalid_grant|refresh_token|assertion|malformed|400 Bad Request/i.test(msg)) {
        addLog('auth', '[' + account + '] Token corrupto detectado. Limpiando caché y reiniciando flujo...')
        const localDir = path.join(DATA_DIR, 'auth', account)
        try {
          if (fs.existsSync(localDir)) fs.rmSync(localDir, { recursive: true, force: true })
        } catch {}
        authflow = null
        state.authCode = null
      } else if (/401 Unauthorized|"error"\s*:\s*"UNAUTHORIZED"/i.test(msg)) {
        addLog('auth', '[' + account + '] Token XBL desactualizado (401). Renovando caché Xbox conservando sesión Microsoft...')
        clearXboxTokenCaches()
        authflow = null
        state.authCode = null
      } else if (/Timeout en handshake/i.test(msg)) {
        authflow = null
      }

      if (authRetries + 1 < MAX_AUTH_RETRIES) {
        authRetries++
        const retryDelay = isRateLimit ? Math.max(20000, 15000 * authRetries) : (3000 * authRetries)
        addLog('auth', '[' + account + '] ' + msg + ' -> Reintentando autenticación Xbox en ' + Math.round(retryDelay / 1000) + 's (' + (authRetries + 1) + '/' + MAX_AUTH_RETRIES + ')...')
        setStatus('connecting', 'Reintentando auth Xbox Live (' + (authRetries + 1) + '/' + MAX_AUTH_RETRIES + ')...')
        await new Promise(r => setTimeout(r, retryDelay))
        if (authSessionId !== currentSessionId || manuallyStopped) return false
        return verifyXboxHandshake(currentSessionId, diagnosticOnly)
      } else {
        const finalMsg = /401 Unauthorized|"error"\s*:\s*"UNAUTHORIZED"/i.test(msg)
          ? '401 Unauthorized: La cuenta aun no tiene autorizacion Bedrock/Xbox lista. Inicia sesion en https://www.xbox.com/play y vuelve a conectar.'
          : ('Timeout o fallo en autenticación Xbox Live: ' + msg)
        setStatus('error', finalMsg)
        addLog('error', '[' + account + '] Agotados reintentos (' + MAX_AUTH_RETRIES + ') de auth Xbox Live: ' + msg)
        return false
      }
    } finally {
      onDeviceCodeHook = null
      if (authSessionId === currentSessionId) {
        authHandshakeInProgress = false
      }
    }
  }

  async function proactiveTokenKeepAlive (force = false) {
    if (!hasLiveCache()) return { ok: false, reason: 'no_cache' }
    if (authHandshakeInProgress && !force) return { ok: false, reason: 'busy' }
    const flow = getAuthflow()
    if (!flow) return { ok: false, reason: 'no_flow' }
    const prevHook = onDeviceCodeHook
    onDeviceCodeHook = () => false
    try {
      const at = flow.msa ? await flow.msa.getAccessToken() : null
      const rt = flow.msa ? await flow.msa.getRefreshToken() : null
      if (!rt) return { ok: false, reason: 'no_refresh_token' }
      const needsMsaRefresh = !!(force || !at || !at.valid || at.until < 35 * 60 * 1000)
      if (needsMsaRefresh && flow.msa) {
        flow.msa.forceRefresh = true
        const okMsa = await flow.msa.verifyTokens()
        if (!okMsa) return { ok: false, reason: 'msa_verify_failed' }
      }
      const xsts = await flow.getXboxToken('https://multiplayer.minecraft.net/')
      companion.lastTokenRefreshAt = Date.now()
      loadCachedProfileFromDisk()
      if (xsts && xsts.userXUID) {
        state.profile = {
          name: (state.profile && state.profile.name) || null,
          xuid: xsts.userXUID || (state.profile && state.profile.xuid) || null,
          hash: xsts.userHash || (state.profile && state.profile.hash) || null,
          expiresOn: xsts.expiresOn || (state.profile && state.profile.expiresOn) || null
        }
        saveConfig()
      }
      addLog('auth', '[' + account + '] Cookies Microsoft/Xbox renovadas en segundo plano' + (state.profile?.name ? ' (' + state.profile.name + ')' : ''))
      return { ok: true, refreshed: true, lastTokenRefreshAt: companion.lastTokenRefreshAt, profile: state.profile }
    } catch (e) {
      const msg = sanitizeAuthErrorMsg(e)
      addLog('auth', '[' + account + '] Aviso renovando cookies: ' + msg)
      return { ok: false, reason: msg }
    } finally {
      onDeviceCodeHook = prevHook
    }
  }

  function rotateDeviceProfile (profileOverride = null) {
    if (profileOverride != null) {
      companion.deviceProfile = String(profileOverride).trim() || 'auto'
    }
    const devFp = getAccountDeviceConfigPath(account)
    try {
      if (fs.existsSync(devFp)) fs.unlinkSync(devFp)
    } catch {}
    const nextDev = resolveDeviceProfile(account, companion.deviceProfile)
    companion.deviceInfo = nextDev
    saveConfig()
    addLog('auth', '[' + account + '] Hardware ID rotado -> ' + nextDev.label + ' (' + nextDev.deviceModel + ')')
    return nextDev
  }

  async function start ({ source, target, player } = {}) {
    if (client && !client._closed && state.status !== 'error') return
    if (state.status === 'offline' || state.status === 'error') {
      connectRetries = 0
    }
    if (state.status === 'error') {
      if (client) {
        try { client.close() } catch {}
        client = null
      }
      authflow = null
      state.authCode = null
    }
    if ((state.status === 'connecting' && authHandshakeInProgress) || state.status === 'joined') return
    manuallyStopped = false
    if (errorRetryTimer) { clearTimeout(errorRetryTimer); errorRetryTimer = null }
    if (autoRejoinTimer) { clearTimeout(autoRejoinTimer); autoRejoinTimer = null }
    const src = (source && source.host) ? source : (state.lastSource || { host: DEFAULT_SOURCE_HOST, port: DEFAULT_SOURCE_PORT })
    state.lastSource = src
    state.transferDestination = null
    state.authCode = null
    if (target) state.transferTarget = target
    if (player) {
      state.teleportPlayer = String(player).trim()
      companion.master = state.teleportPlayer
      companion.follow = true
      companion.autoTpa = true
    }
    state.phase = 'source'
    state.transferSent = false
    saveConfig()

    const currentSessionId = ++authSessionId
    authRetries = 0

    const ok = await verifyXboxHandshake(currentSessionId)
    if (!ok || authSessionId !== currentSessionId) return

    setStatus('connecting', 'Conectando a ' + src.host + ':' + src.port)
    openClient(src.host, src.port)
  }

  function transfer (server) {
    if (!server) return false
    state.transferTarget = server
    saveConfig()
    if (client && ['joined', 'transferring', 'teleporting'].includes(state.status)) {
      state.transferSent = true
      transferRetries = 0
      companion.confirmedDestWorld = false
      companion.tpMineSpawnPos = null
      companion.players.clear()
      companion.playerUuids.clear()
      companion.serverPlayers.clear()
      setStatus('transferring', '/transfer ' + server)
      sendCommand(client, '/transfer ' + server)
      scheduleTransferRetry(server)
    }
    return true
  }

  function tpa (player, force = false) {
    const target = player || companion.master || state.teleportPlayer
    if (!target || !client || client._closed) return false
    state.teleportPlayer = target
    saveConfig()
    if (!force && Date.now() - companion.lastTpa < 9000) return { ok: true, skipped: true }
    companion.lastTpa = Date.now()
    companion.lastAutoTpa = Date.now()
    companion.missingTicks = 0
    const command = buildTeleportCommand(target)
    state.status = 'teleporting'
    state.lastAction = command
    sendCommand(client, command)
    setTimeout(() => {
      if (client && !client._closed && state.status === 'teleporting') {
        state.status = 'joined'
      }
    }, 3000)
    return true
  }

  function stop () {
    if (pixelBuildTimer) { clearTimeout(pixelBuildTimer); pixelBuildTimer = null }
    pixelBuildQueue = null
    companion.predictedBlocks.clear()
    manuallyStopped = true
    authSessionId++
    authHandshakeInProgress = false
    authRetries = 0
    try { if (authflow && authflow.msa) authflow.msa.polling = false } catch {}
    if (autoRejoinTimer) { clearTimeout(autoRejoinTimer); autoRejoinTimer = null }
    if (transferRetryTimer) { clearTimeout(transferRetryTimer); transferRetryTimer = null }
    if (errorRetryTimer) { clearTimeout(errorRetryTimer); errorRetryTimer = null }
    if (connWatchdogTimer) { clearInterval(connWatchdogTimer); connWatchdogTimer = null }
    if (stableJoinTimer) { clearTimeout(stableJoinTimer); stableJoinTimer = null }
    const activeClient = client
    client = null
    if (activeClient) {
      activeClient._manuallyClosed = true
      if (activeClient._authTimer) {
        clearInterval(activeClient._authTimer)
        activeClient._authTimer = null
      }
      try { activeClient.close() } catch (e) {}
    }
    abortBreakJob()
    releaseMyOreClaims()
    botOnline.delete(account)
    liveBotPositions.delete(account)
    companion.confirmedDestWorld = false
    companion.walkTarget = null
    companion.attackTarget = null
    companion.manualControl = false
    companion.tpMineDeliverRequested = false
    companion.dropAllRequested = false
    companion.tpMineState = 'idle'
    state.status = 'offline'
    state.server = null
    state.phase = 'idle'
    state.transferSent = false
    state.authCode = null
    state.lastAction = 'Detenido manualmente'
  }

  function triggerEscape () {
    if (!client || state.status !== 'joined' || companion.escaped) return
    companion.escaped = true
    if (companion.escapeCommand) sendCommand(client, companion.escapeCommand)
    state.lastAction = 'Escape: ' + (companion.escapeCommand || '/hub')
    setTimeout(() => { companion.escaped = false }, 15000)
  }

  function findMasterRuntimeId () {
    if (!companion.master) return null
    const want = String(companion.master).toLowerCase()
    let withPos = null
    let bestAt = -1
    let any = null
    for (const [rid, name] of companion.players) {
      if (!name || String(name).toLowerCase() !== want) continue
      any = rid
      if (!companion.positions.has(rid)) continue
      const at = companion.posAt.get(rid) || 0
      if (at >= bestAt) { bestAt = at; withPos = rid }
    }
    return withPos || any
  }

  function normalizePlayerHandle (raw) {
    return String(raw || '')
      .replace(/\u00a7./g, '')
      .replace(/[\u200B-\u200D\uFEFF\r]/g, '')
      .split('\n')[0]
      .replace(/^[@\s]+/, '')
      .replace(/[:;,\s]+$/g, '')
      .trim()
      .toLowerCase()
  }

  function sanitizeExcludeList (arr) {
    const out = []
    const seen = new Set()
    for (const raw of (arr || [])) {
      const cleaned = String(raw || '')
        .replace(/\u00a7./g, '')
        .replace(/[\u200B-\u200D\uFEFF\r]/g, '')
        .split('\n')[0]
        .replace(/^[@\s]+/, '')
        .replace(/[:;,\s]+$/g, '')
        .trim()
      if (!cleaned) continue
      const low = cleaned.toLowerCase()
      if (seen.has(low)) continue
      seen.add(low)
      out.push(cleaned)
    }
    return out
  }

  function extractPlayerCandidates (raw) {
    const set = new Set()
    const base = normalizePlayerHandle(raw)
    if (!base) return set
    set.add(base)
    const strippedPrefix = base
      .replace(/^(?:\[[^\]]*\]|\([^)]*\)|<[^>]*>)\s*/g, '')
      .replace(/^(?:[^\s]+[|»>])\s*/g, '')
      .trim()
    if (strippedPrefix) set.add(strippedPrefix)
    const parts = base.split(/\s+/).filter(Boolean)
    if (parts.length > 1) {
      const tail = parts[parts.length - 1].replace(/^[@]+|[:;,]+$/g, '')
      if (tail) set.add(tail)
    }
    return set
  }

  function collectNamesForRuntime (name, rid = null) {
    const cands = extractPlayerCandidates(name)
    if (rid != null) {
      const rKey = String(rid)
      const pName = companion.players.get(rKey)
      if (pName) {
        for (const k of extractPlayerCandidates(pName)) cands.add(k)
      }
      const uuid = companion.playerUuids.get(rKey)
      const sp = uuid ? companion.serverPlayers.get(uuid) : null
      if (sp && sp.name) {
        for (const k of extractPlayerCandidates(sp.name)) cands.add(k)
      }
    }
    return cands
  }

  function isExcluded (name, rid = null) {
    if (!name && rid == null) return false
    const excludeList = companion.exclude || []
    if (!excludeList.length) return false
    const cands = collectNamesForRuntime(name, rid)
    if (!cands.size) return false
    return excludeList.some((x) => {
      const nx = normalizePlayerHandle(x)
      return nx && cands.has(nx)
    })
  }

  function isMaster (name, rid = null) {
    if ((!name && rid == null) || !companion.master) return false
    const want = normalizePlayerHandle(companion.master)
    if (!want) return false
    return collectNamesForRuntime(name, rid).has(want)
  }

  function isFellowBot (name) {
    if (!name) return false
    const n = String(name).toLowerCase()
    for (const tag of botRegistry.values()) {
      if (String(tag).toLowerCase() === n) return true
    }
    return false
  }

  function findPlayerRuntimeByName (playerName) {
    if (!playerName) return null
    const want = String(playerName).trim().toLowerCase()
    let withPos = null
    let bestAt = -1
    let any = null
    for (const [rid, name] of companion.players) {
      if (!name || String(name).trim().toLowerCase() !== want) continue
      any = rid
      if (!companion.positions.has(rid)) continue
      const at = companion.posAt.get(rid) || 0
      if (at >= bestAt) { bestAt = at; withPos = rid }
    }
    return withPos || any
  }

  function isInDestWorld () {
    return !state.transferTarget || !!companion.confirmedDestWorld
  }

  function isStrictAntiCheatHost () {
    return false
  }

  function canUseTpMineDirect (nowMs = Date.now()) {
    return !!(companion.tpMineTp && nowMs >= (companion.tpMineTpCooldownUntil || 0))
  }

  function armTpGuard (originPos, destPos, durationMs = 700) {
    companion.tpGuardOrigin = originPos ? { x: originPos.x, y: originPos.y, z: originPos.z } : null
    companion.tpGuardDest = destPos ? { x: destPos.x, y: destPos.y, z: destPos.z } : null
    companion.tpGuardUntil = Date.now() + durationMs
  }

  function isTpSetback (serverFeetPos) {
    if (!serverFeetPos || Date.now() >= (companion.tpGuardUntil || 0)) return false
    if (!companion.tpGuardOrigin || !companion.tpGuardDest) return false
    const toDest = Math.hypot(
      serverFeetPos.x - companion.tpGuardDest.x,
      serverFeetPos.y - companion.tpGuardDest.y,
      serverFeetPos.z - companion.tpGuardDest.z
    )
    const toFrom = Math.hypot(
      serverFeetPos.x - companion.tpGuardOrigin.x,
      serverFeetPos.y - companion.tpGuardOrigin.y,
      serverFeetPos.z - companion.tpGuardOrigin.z
    )
    return toFrom + 1.5 < toDest
  }

  function zeroEntityMotion (_c) {
    // No enviar set_entity_motion al servidor (paquete server->client) para evitar flags/setbacks
  }

  function stripFlyForTp (_c) {
    // No enviar update_abilities al servidor (paquete server->client) para evitar flags/setbacks
  }

  function runInstantFlightBurst (c, fromFeet, toFeet, yawDeg, pitchDeg, opts = {}) {
    if (!c || c._closed || !companion.lastAuthInputPacket || !fromFeet || !toFeet) return false
    const stepSize = Math.max(2.0, Math.min(6.0, Number(opts.stepSize) || 5.0))
    const dx = toFeet.x - fromFeet.x
    const dy = toFeet.y - fromFeet.y
    const dz = toFeet.z - fromFeet.z
    const dist = Math.hypot(dx, dy, dz)
    if (dist < 0.1) return true
    const steps = Math.max(1, Math.min(24, Math.ceil(dist / stepSize)))
    const limitSteps = opts.includeFinal === false ? Math.max(0, steps - 1) : steps
    const base = companion.lastAuthInputPacket
    const tickZero = !!(companion.disabler && companion.disablerMode === 'sm')
    let lastPt = { x: fromFeet.x, y: fromFeet.y, z: fromFeet.z }

    for (let s = 1; s <= limitSteps; s++) {
      const frac = s / steps
      const pt = {
        x: fromFeet.x + dx * frac,
        y: fromFeet.y + dy * frac,
        z: fromFeet.z + dz * frac
      }
      companion.authTick += 1n
      const pkt = {
        ...base,
        pitch: pitchDeg,
        yaw: yawDeg,
        head_yaw: yawDeg,
        position: { x: pt.x, y: pt.y + EYE_HEIGHT, z: pt.z },
        move_vector: { x: 0, z: 0 },
        analogue_move_vector: { x: 0, z: 0 },
        raw_move_vector: { x: 0, z: 0 },
        input_data: [],
        interact_rotation: { x: pitchDeg, z: yawDeg },
        camera_orientation: rotToCameraOrientation(pitchDeg, yawDeg),
        tick: tickZero ? 0n : companion.authTick,
        delta: { x: pt.x - lastPt.x, y: pt.y - lastPt.y, z: pt.z - lastPt.z },
        block_action: undefined
      }
      c.queue('player_auth_input', pkt)
      lastPt = pt
    }
    return true
  }

  function isNpcLikeName (name, inServerList, xuid) {
    const s = String(name || '').trim()
    if (!s || s.includes('§') || s.includes('\n')) return true
    if (!inServerList && !xuid && (/\s/.test(s) || /^go to\b|\[npc\]|^npc\b/i.test(s))) return true
    return false
  }

  function recordSquadHuntIntel (name, pos) {
    if (!name || !pos || typeof pos.x !== 'number' || typeof pos.z !== 'number') return
    const clean = String(name).trim()
    if (!clean) return
    squadHuntIntel.set(clean.toLowerCase(), {
      name: clean,
      pos: { x: pos.x, y: pos.y, z: pos.z },
      byAccount: account,
      updatedAt: Date.now()
    })
  }

  function getFreshSquadHuntIntel (name, maxAgeMs = 25000) {
    if (!name) return null
    const low = String(name).trim().toLowerCase()
    const item = squadHuntIntel.get(low)
    if (!item) return null
    if (Date.now() - item.updatedAt > maxAgeMs) {
      squadHuntIntel.delete(low)
      return null
    }
    return item
  }

  function getHuntSquadInfo () {
    const online = Array.from(botOnline)
    if (!online.includes(account)) online.push(account)
    online.sort()
    const idx = Math.max(0, online.indexOf(account))
    return { idx, count: Math.max(1, online.length), key: online.join(',') }
  }

  function buildHuntWaypoints (originPos, mapSize, squadIdx, squadCount) {
    const size = Math.max(200, Math.min(4000, Number(mapSize) || 1100))
    const margin = Math.min(72, Math.max(32, Math.round(size * 0.045)))
    const inPositiveBox = !!(originPos && originPos.x >= -24 && originPos.x <= size + 24 && originPos.z >= -24 && originPos.z <= size + 24)
    const minX = inPositiveBox ? margin : (-Math.floor(size / 2) + margin)
    const maxX = inPositiveBox ? (size - margin) : (Math.floor(size / 2) - margin)
    const minZ = inPositiveBox ? margin : (-Math.floor(size / 2) + margin)
    const maxZ = inPositiveBox ? (size - margin) : (Math.floor(size / 2) - margin)

    const totalW = Math.max(80, maxX - minX)
    const stripW = totalW / squadCount
    const secMinX = minX + squadIdx * stripW
    const secMaxX = minX + (squadIdx + 1) * stripW

    const laneStep = 84
    const laneCount = Math.max(2, Math.round((secMaxX - secMinX) / laneStep) + 1)
    const xCols = []
    for (let i = 0; i < laneCount; i++) {
      const ratio = laneCount === 1 ? 0.5 : (i / (laneCount - 1))
      xCols.push(Math.round(secMinX + ratio * (secMaxX - secMinX)))
    }
    if (originPos && Math.abs(originPos.x - xCols[xCols.length - 1]) < Math.abs(originPos.x - xCols[0])) {
      xCols.reverse()
    }

    const startLowZ = !originPos || Math.abs(originPos.z - minZ) <= Math.abs(originPos.z - maxZ)
    const cruiseY = Math.max(106, Math.min(144, Math.round(((originPos && originPos.y) || 72) + 32)))
    const zSpan = Math.max(60, maxZ - minZ)
    const zSegments = Math.max(2, Math.ceil(zSpan / 160))

    const wps = []
    xCols.forEach((wx, laneIdx) => {
      const goUp = (laneIdx % 2 === 0) ? startLowZ : !startLowZ
      for (let s = 0; s <= zSegments; s++) {
        const t = s / zSegments
        const wz = Math.round(goUp ? (minZ + t * zSpan) : (maxZ - t * zSpan))
        wps.push({ x: wx, y: cruiseY, z: wz, lane: laneIdx + 1 })
      }
    })
    return { waypoints: wps, cruiseY, secMinX: Math.round(secMinX), secMaxX: Math.round(secMaxX) }
  }

  function isFallingInVoidOrCave (pos, refPos) {
    if (!pos) return false
    const now = Date.now()
    const inPitBelowRef = !!(refPos && (refPos.y - pos.y >= 4.5) && (
      companion.stallMs >= 550 ||
      (world.isReady && !world.isPassableColumn(pos.x, pos.y + 2.1, pos.z)) ||
      (world.isReady && !world.hasLineOfSight(pos, refPos))
    ))
    const deepFall = !companion.onGround && companion.velY < -0.16 && (
      companion.fallDistance >= 2.3 ||
      (world.isReady && world.hasSafeGroundWithin(pos.x, pos.y, pos.z, 7.0) === false) ||
      (!world.isReady && companion.fallDistance >= 2.8)
    )
    const voidLow = pos.y < -58 && (!refPos || refPos.y > -45)
    return deepFall || inPitBelowRef || voidLow || (now < (companion.rescueFlyUntil || 0) && refPos && (refPos.y - pos.y > 1.5))
  }

  function triggerCaveRescueTpa (reason) {
    if (!companion.autoCaveRescue || !companion.master || !client || client._closed) return false
    const now = Date.now()
    if (now < companion.masterOfflineUntil || !isInDestWorld()) return false
    if (now - (companion.lastRescueTpaAt || 0) < 6500) return false
    companion.lastRescueTpaAt = now
    const ok = tpa(companion.master, true)
    if (ok) {
      addLog('info', 'Auto-rescate (' + reason + '): enviando /tpa a ' + companion.master)
      state.lastAction = 'Rescate /tpa (' + reason + ') -> ' + companion.master
    }
    return !!ok
  }

  function triggerBeastReturn (reason = 'enemigo eliminado/desconectado') {
    if (!companion.beastMode) return false
    const now = Date.now()
    if (companion.huntPlayer && companion.beastTargetName &&
      String(companion.huntPlayer).trim().toLowerCase() === String(companion.beastTargetName).trim().toLowerCase()) {
      companion.huntPlayer = ''
      companion.huntWaypoints = []
      companion.huntBoundsKey = ''
    }
    companion.attackTarget = null
    companion.beastTargetRid = null
    companion.beastTargetName = ''
    companion.beastTargetLastPos = null
    companion.beastTargetLastAt = 0
    companion.beastLastKillAt = now
    companion.beastReturning = true
    companion.beastReturnUntil = now + 22000
    companion.flyCooldownUntil = 0
    companion.tpAuraDampenUntil = 0
    companion.stallMs = 0
    squadCombatIntel.delete(account)

    const rid = findMasterRuntimeId()
    const masterPos = rid ? companion.positions.get(rid) : null
    const masterAt = rid ? (companion.posAt.get(rid) || 0) : 0
    const hasFreshMaster = !!(masterPos && (now - masterAt <= 8500))
    const myPos = companion.feetPos

    if (hasFreshMaster && myPos) {
      const dist = Math.hypot(masterPos.x - myPos.x, masterPos.y - myPos.y, masterPos.z - myPos.z)
      companion.walkTarget = {
        x: masterPos.x,
        y: masterPos.y + 0.35,
        z: masterPos.z,
        fly: true,
        beastReturn: true
      }
      companion.lookTarget = masterPos
      state.lastAction = `Modo Bestia: ${reason}; volando rapido con ${companion.master} (${dist.toFixed(1)}b)`
      addLog('info', `Modo Bestia (${reason}): regresando en vuelo rapido a ${companion.master} (${dist.toFixed(1)}b)`)
      return true
    }

    if (companion.master && isInDestWorld() && now >= companion.masterOfflineUntil && now - (companion.lastAutoTpa || 0) > 6500) {
      companion.lastAutoTpa = now
      triggerSquadTpaWave(companion.master, true)
      addLog('info', `Modo Bestia (${reason}): enviando /tpa rapido a ${companion.master}`)
    }
    if (companion.masterLastPos && myPos && (now - (companion.masterLastAt || 0) <= 60000)) {
      companion.walkTarget = {
        x: companion.masterLastPos.x,
        y: companion.masterLastPos.y + 0.5,
        z: companion.masterLastPos.z,
        fly: true,
        beastReturn: true
      }
      companion.lookTarget = companion.masterLastPos
      state.lastAction = `Modo Bestia: ${reason}; volando hacia ultima pos de ${companion.master}`
    } else {
      companion.walkTarget = null
      state.lastAction = `Modo Bestia: ${reason}; buscando a ${companion.master || 'amo'}`
    }
    return true
  }

  function followTick () {
    if (companion.manualControl) return
    if (!client || !['joined', 'teleporting'].includes(state.status) || !isInDestWorld()) return
    if (!companion.feetPos) return
    if (companion.isSuffocatingNow || (world.isReady && findSuffocatingBlock(companion.feetPos, null, true) != null)) return
    if (companion.attack && companion.attackTarget) return

    // Ir a coordenada seleccionada desde el panel de Hallazgos (prioridad sobre caza/patrulla)
    if (companion.manualGoto) {
      const gt = companion.manualGoto
      const distGtXZ = Math.hypot(gt.x - companion.feetPos.x, gt.z - companion.feetPos.z)
      const distGt3D = Math.hypot(gt.x - companion.feetPos.x, (gt.y ?? companion.feetPos.y) - companion.feetPos.y, gt.z - companion.feetPos.z)
      if (distGtXZ < 2.4 && distGt3D < 4.0) {
        companion.manualGoto = null
        companion.walkTarget = null
        state.lastAction = `Llegamos a (${Math.round(gt.x)}, ${Math.round(gt.y)}, ${Math.round(gt.z)})`
        addLog('info', state.lastAction)
        return
      }
      const canFlyGoto = !!(gt.fly || companion.huntFly || companion.tpAuraFly) && Date.now() >= companion.flyCooldownUntil
      const nowSub = Date.now()
      if (nowSub - (companion.huntLastSubchunkAt || 0) > 1500) {
        companion.huntLastSubchunkAt = nowSub
        requestNearbySubchunks(client, false)
      }
      const targetFlyY = distGtXZ > 6
        ? Math.max(gt.y + 1.5, Math.min(companion.feetPos.y, gt.y + 8))
        : gt.y
      companion.walkTarget = {
        x: gt.x,
        y: canFlyGoto ? targetFlyY : gt.y,
        z: gt.z,
        fly: canFlyGoto,
        manualGoto: true,
        hunt: true
      }
      companion.lookTarget = { x: gt.x, y: gt.y + 0.5, z: gt.z, eyeOffset: 0 }
      state.lastAction = `Yendo a hallazgo (${Math.round(gt.x)}, ${Math.round(gt.y)}, ${Math.round(gt.z)}) · ${distGtXZ.toFixed(0)}b`
      return
    }

    // Buscador / Caza aerea autonoma por sectores del mapa (ej. 1100x1100)
    if (companion.huntPlayer) {
      const now = Date.now()
      const canFlyNow = !!(companion.huntFly && now >= companion.flyCooldownUntil)
      const hRid = findPlayerRuntimeByName(companion.huntPlayer)
      const hPos = hRid ? companion.positions.get(hRid) : null
      const hAt = hRid ? (companion.posAt.get(hRid) || 0) : 0

      if (hPos && (now - hAt <= 8000)) {
        recordSquadHuntIntel(companion.huntPlayer, hPos)
        const dist = Math.hypot(hPos.x - companion.feetPos.x, hPos.z - companion.feetPos.z)
        const needRescueFly = !!(companion.autoCaveRescue && isFallingInVoidOrCave(companion.feetPos, hPos))
        const flyNow = canFlyNow || (needRescueFly && now >= companion.flyCooldownUntil)
        if (needRescueFly && flyNow) companion.rescueFlyUntil = now + 4000
        if (needRescueFly && (!flyNow || (world.isReady && !world.isPassableColumn(companion.feetPos.x, companion.feetPos.y + 1.1, companion.feetPos.z)) || companion.stallMs >= 1400)) {
          triggerCaveRescueTpa('cueva cazando a ' + companion.huntPlayer)
        }
        if (dist > 2.2 || needRescueFly) {
          companion.walkTarget = {
            x: hPos.x,
            y: flyNow ? Math.max(hPos.y + 0.5, companion.feetPos.y > hPos.y + 8 ? hPos.y + 4 : hPos.y + 0.5) : hPos.y,
            z: hPos.z,
            tpAura: !!companion.tpAura,
            fly: flyNow,
            rescueFly: needRescueFly,
            hunt: true
          }
          companion.lookTarget = hPos
          state.lastAction = (needRescueFly ? 'Rescate aereo -> ' : (flyNow ? 'Caza aerea -> ' : 'Cazando -> ')) + companion.huntPlayer + ' (' + dist.toFixed(1) + 'b)'
        } else {
          companion.walkTarget = null
          companion.lookTarget = hPos
          state.lastAction = 'Sobre objetivo: ' + companion.huntPlayer
        }
        return
      }

      const sharedIntel = getFreshSquadHuntIntel(companion.huntPlayer, 25000)
      if (sharedIntel && sharedIntel.pos) {
        const sp = sharedIntel.pos
        const dist = Math.hypot(sp.x - companion.feetPos.x, sp.z - companion.feetPos.z)
        const targetY = canFlyNow ? Math.max(sp.y + 4, Math.min(138, companion.feetPos.y)) : sp.y
        if (now - companion.huntLastSubchunkAt > 1800) {
          companion.huntLastSubchunkAt = now
          requestNearbySubchunks(client, false)
        }
        companion.walkTarget = { x: sp.x, y: targetY, z: sp.z, fly: canFlyNow, hunt: true }
        companion.lookTarget = sp
        state.lastAction = 'Convergiendo hacia ' + companion.huntPlayer + ' (' + Math.round(sp.x) + ',' + Math.round(sp.z) + ' · ' + dist.toFixed(0) + 'b · visto por ' + sharedIntel.byAccount + ')'
        return
      }

      // Espera a salir de la coordenada temporal de transferencia (-511, -511) antes de fijar limites 1100x1100
      if (Math.abs(companion.feetPos.x + 511) < 24 && Math.abs(companion.feetPos.z + 511) < 24) {
        state.lastAction = 'Esperando posicion real en servidor para cazar a ' + companion.huntPlayer
        return
      }

      // Patrulla por sectores para renderizar todo el mapa hasta encontrar sus coordenadas
      const mapSize = Math.max(200, Math.min(4000, Number(companion.huntMapSize) || 1100))
      const sq = getHuntSquadInfo()
      const desiredKey = companion.huntPlayer.toLowerCase() + '|' + mapSize + '|' + sq.idx + '/' + sq.count
      if (!companion.huntWaypoints.length || companion.huntBoundsKey !== desiredKey) {
        const built = buildHuntWaypoints(companion.feetPos, mapSize, sq.idx, sq.count)
        companion.huntWaypoints = built.waypoints
        companion.huntBoundsKey = desiredKey
        let bestIdx = 0
        let bestD = Infinity
        for (let i = 0; i < built.waypoints.length; i++) {
          const dw = Math.hypot(built.waypoints[i].x - companion.feetPos.x, built.waypoints[i].z - companion.feetPos.z)
          if (dw < bestD) { bestD = dw; bestIdx = i }
        }
        companion.huntWaypointIdx = bestIdx
        companion.huntWpStartedAt = now
        addLog('info', 'Caza aerea: barriendo sector #' + (sq.idx + 1) + '/' + sq.count + ' (X:' + built.secMinX + '..' + built.secMaxX + ', mapa ' + mapSize + 'x' + mapSize + ')')
      }

      if (now - companion.huntLastSubchunkAt > 1600) {
        companion.huntLastSubchunkAt = now
        requestNearbySubchunks(client, false)
      }

      let wp = companion.huntWaypoints[companion.huntWaypointIdx]
      if (wp) {
        const wpDistXZ = Math.hypot(wp.x - companion.feetPos.x, wp.z - companion.feetPos.z)
        if (!companion.huntWpStartedAt) companion.huntWpStartedAt = now
        if (wpDistXZ < 18 || (now - companion.huntWpStartedAt > 42000 && companion.stallMs > 1800)) {
          companion.huntWaypointIdx += 1
          if (companion.huntWaypointIdx >= companion.huntWaypoints.length) {
            companion.huntWaypointIdx = 0
            companion.huntCompletedLoops += 1
            addLog('info', 'Caza aerea: vuelta #' + companion.huntCompletedLoops + ' completada buscando a ' + companion.huntPlayer)
          }
          companion.huntWpStartedAt = now
          companion.stallMs = 0
          wp = companion.huntWaypoints[companion.huntWaypointIdx]
        }
      }

      if (wp) {
        const distWp = Math.hypot(wp.x - companion.feetPos.x, wp.z - companion.feetPos.z)
        const targetY = canFlyNow ? wp.y : companion.feetPos.y
        companion.walkTarget = { x: wp.x, y: targetY, z: wp.z, fly: canFlyNow, hunt: true }
        companion.lookTarget = { x: wp.x, y: companion.feetPos.y + 0.4, z: wp.z, eyeOffset: 0 }
        state.lastAction = (canFlyNow ? 'Volando mapa ' : 'Rastreando mapa ') +
          '[' + (sq.idx + 1) + '/' + sq.count + ' · ' + (companion.huntWaypointIdx + 1) + '/' + companion.huntWaypoints.length + '] -> ' +
          wp.x + ',' + wp.z + ' (' + distWp.toFixed(0) + 'b)'
      }
      return
    }

    if (companion.tpMine || companion.tpMineDeliverRequested || companion.dropAllRequested || pixelBuildQueue) return

    // Patrulla automatica de SMStashFinder para cargar chunks en Survival y mapear stashes
    if (companion.smStashFinder && companion.smStashFinderPatrol) {
      const now = Date.now()
      if (Math.abs(companion.feetPos.x + 511) < 24 && Math.abs(companion.feetPos.z + 511) < 24) {
        state.lastAction = 'SMStashFinder: Esperando spawn real para patrullar'
        return
      }
      const mapSize = Math.max(200, Math.min(4000, Number(companion.huntMapSize) || 1100))
      const sq = getHuntSquadInfo()
      const desiredKey = 'stashpatrol|' + mapSize + '|' + sq.idx + '/' + sq.count
      if (!companion.huntWaypoints.length || companion.huntBoundsKey !== desiredKey) {
        const built = buildHuntWaypoints(companion.feetPos, mapSize, sq.idx, sq.count)
        companion.huntWaypoints = built.waypoints
        companion.huntBoundsKey = desiredKey
        let bestIdx = 0
        let bestD = Infinity
        for (let i = 0; i < built.waypoints.length; i++) {
          const dw = Math.hypot(built.waypoints[i].x - companion.feetPos.x, built.waypoints[i].z - companion.feetPos.z)
          if (dw < bestD) { bestD = dw; bestIdx = i }
        }
        companion.huntWaypointIdx = bestIdx
        companion.huntWpStartedAt = now
        addLog('info', `SMStashFinder: Patrullando sector #${sq.idx + 1}/${sq.count} (X:${built.secMinX}..${built.secMaxX})`)
      }
      if (now - companion.huntLastSubchunkAt > 1400) {
        companion.huntLastSubchunkAt = now
        requestNearbySubchunks(client, true)
      }
      let wp = companion.huntWaypoints[companion.huntWaypointIdx]
      if (wp) {
        const wpDistXZ = Math.hypot(wp.x - companion.feetPos.x, wp.z - companion.feetPos.z)
        if (!companion.huntWpStartedAt) companion.huntWpStartedAt = now
        if (wpDistXZ < 18 || (now - companion.huntWpStartedAt > 42000 && companion.stallMs > 1800)) {
          companion.huntWaypointIdx = (companion.huntWaypointIdx + 1) % companion.huntWaypoints.length
          if (companion.huntWaypointIdx === 0) companion.huntCompletedLoops += 1
          companion.huntWpStartedAt = now
          companion.stallMs = 0
          wp = companion.huntWaypoints[companion.huntWaypointIdx]
        }
      }
      if (wp) {
        const canFlyNow = !!(companion.huntFly && now >= companion.flyCooldownUntil)
        const distWp = Math.hypot(wp.x - companion.feetPos.x, wp.z - companion.feetPos.z)
        companion.walkTarget = { x: wp.x, y: canFlyNow ? wp.y : companion.feetPos.y, z: wp.z, fly: canFlyNow, hunt: true }
        companion.lookTarget = { x: wp.x, y: companion.feetPos.y + 0.4, z: wp.z, eyeOffset: 0 }
        state.lastAction = `SMStashFinder [${companion.huntWaypointIdx + 1}/${companion.huntWaypoints.length}] -> ${wp.x},${wp.z} (${distWp.toFixed(0)}b)`
      }
      return
    }

    if (!companion.master && state.teleportPlayer) companion.master = state.teleportPlayer

    const rid = findMasterRuntimeId()
    const masterPos = rid ? companion.positions.get(rid) : null
    const masterAt = rid ? (companion.posAt.get(rid) || 0) : 0
    const hasFreshMaster = !!(rid && masterPos && (Date.now() - masterAt <= 7000))

    if (companion.autoCaveRescue && isFallingInVoidOrCave(companion.feetPos, hasFreshMaster ? masterPos : null)) {
      const now = Date.now()
      const canRescueFlyMaster = !!(
        hasFreshMaster &&
        now >= companion.flyCooldownUntil &&
        world.isReady &&
        world.isPassableColumn(companion.feetPos.x, companion.feetPos.y + 1.1, companion.feetPos.z) &&
        Math.hypot(masterPos.x - companion.feetPos.x, masterPos.z - companion.feetPos.z) < 22 &&
        companion.stallMs < 1300
      )
      if (canRescueFlyMaster && (masterPos.y - companion.feetPos.y <= 10) && world.hasLineOfSight(companion.feetPos, masterPos)) {
        companion.rescueFlyUntil = now + 3500
        companion.walkTarget = { x: masterPos.x, y: masterPos.y + 0.4, z: masterPos.z, fly: true, rescueFly: true }
        companion.lookTarget = masterPos
        state.lastAction = 'Rescate aereo hacia ' + companion.master
        return
      }
      if (triggerCaveRescueTpa('cueva/vacio')) return
    }

    if (!companion.follow && !(companion.beastMode && companion.beastReturning)) return

    const nowFollow = Date.now()
    if (companion.beastMode && companion.beastReturning) {
      if (nowFollow >= (companion.beastReturnUntil || 0)) {
        companion.beastReturning = false
      } else if (hasFreshMaster) {
        const dist3D = Math.hypot(masterPos.x - companion.feetPos.x, masterPos.y - companion.feetPos.y, masterPos.z - companion.feetPos.z)
        if (dist3D <= Math.max(companion.keepDistance + 1.5, 4.2)) {
          companion.beastReturning = false
          companion.beastReturnUntil = 0
          companion.walkTarget = null
          companion.lookTarget = masterPos
          state.lastAction = 'Modo Bestia: De vuelta con ' + companion.master
          addLog('info', 'Modo Bestia: De vuelta junto a ' + companion.master)
        } else {
          const canFastFly = nowFollow >= companion.flyCooldownUntil
          companion.walkTarget = {
            x: masterPos.x,
            y: masterPos.y + 0.35,
            z: masterPos.z,
            fly: canFastFly,
            beastReturn: true
          }
          companion.lookTarget = masterPos
          state.lastAction = 'Modo Bestia: Volando rapido con ' + companion.master + ' (' + dist3D.toFixed(1) + 'b)'
          return
        }
      } else {
        if (companion.master && state.phase === 'dest' && nowFollow >= companion.masterOfflineUntil) {
          if (nowFollow - companion.lastAutoTpa > 6500 && nowFollow - squadTpaState.lastWaveAt > 5000) {
            companion.lastAutoTpa = nowFollow
            triggerSquadTpaWave(companion.master, true)
            addLog('info', 'Modo Bestia: Reenviando /tpa rapido a ' + companion.master)
          }
        }
        if (companion.masterLastPos && (nowFollow - (companion.masterLastAt || 0) <= 60000)) {
          const dLast = Math.hypot(companion.masterLastPos.x - companion.feetPos.x, companion.masterLastPos.z - companion.feetPos.z)
          if (dLast > 4.5) {
            companion.walkTarget = {
              x: companion.masterLastPos.x,
              y: companion.masterLastPos.y + 0.5,
              z: companion.masterLastPos.z,
              fly: nowFollow >= companion.flyCooldownUntil,
              beastReturn: true
            }
            companion.lookTarget = companion.masterLastPos
            state.lastAction = 'Modo Bestia: Volando hacia ' + companion.master + ' (' + dLast.toFixed(0) + 'b)'
            return
          }
        }
        state.lastAction = 'Modo Bestia: Esperando /tpa con ' + (companion.master || 'amo')
        return
      }
    }

    if (!companion.follow) return

    if (!hasFreshMaster) {
      const inCombat = !!(companion.attackTarget || (Date.now() - companion.lastAttackAt < 8000) || (Date.now() - companion.lastHurtAt < 8000))
      if (!inCombat && companion.autoTpa && companion.master && state.phase === 'dest' && Date.now() >= companion.masterOfflineUntil) {
        companion.missingTicks++
        const now = Date.now()
        const tpaCooldown = companion.beastMode ? 7500 : 15000
        if ((companion.beastMode || companion.missingTicks >= 20) && now - companion.lastAutoTpa > tpaCooldown && now - squadTpaState.lastWaveAt > tpaCooldown) {
          companion.missingTicks = 0
          triggerSquadTpaWave(companion.master, !!companion.beastMode)
        }
      }
      if (companion.beastMode && companion.masterLastPos && (nowFollow - (companion.masterLastAt || 0) <= 60000)) {
        const dLast = Math.hypot(companion.masterLastPos.x - companion.feetPos.x, companion.masterLastPos.z - companion.feetPos.z)
        if (dLast > 5.0) {
          companion.walkTarget = {
            x: companion.masterLastPos.x,
            y: companion.masterLastPos.y + 0.4,
            z: companion.masterLastPos.z,
            fly: nowFollow >= companion.flyCooldownUntil,
            beastReturn: true
          }
          companion.lookTarget = companion.masterLastPos
          state.lastAction = 'Modo Bestia: Buscando a ' + companion.master + ' (' + dLast.toFixed(0) + 'b)'
        }
      }
      return
    }
    companion.missingTicks = 0
    if (state.status === 'teleporting') state.status = 'joined'

    const dx = masterPos.x - companion.feetPos.x
    const dz = masterPos.z - companion.feetPos.z
    const dist = Math.hypot(dx, dz)

    if ((!companion.followFormation && !companion.constructorFormation) || dist > 12.0) {
      if (dist > companion.keepDistance) {
        const beastFlyFollow = !!(companion.beastMode && nowFollow >= companion.flyCooldownUntil && (dist > 7.5 || Math.abs(masterPos.y - companion.feetPos.y) > 2.0))
        companion.walkTarget = {
          x: masterPos.x,
          y: beastFlyFollow ? masterPos.y + 0.35 : masterPos.y,
          z: masterPos.z,
          fly: beastFlyFollow,
          beastReturn: beastFlyFollow
        }
        companion.lookTarget = masterPos
        state.lastAction = (beastFlyFollow ? 'Modo Bestia -> ' : 'Siguiendo a ') + companion.master + ' (' + dist.toFixed(1) + 'b)'
      } else {
        companion.walkTarget = null
        companion.lookTarget = masterPos
      }
      return
    }

    const rawYaw = companion.rotations.get(String(rid))
    if (typeof rawYaw === 'number') {
      if (companion.masterStableYaw == null) companion.masterStableYaw = rawYaw
      const diff = Math.abs(((rawYaw - companion.masterStableYaw + 540) % 360) - 180)
      if (diff > 10) companion.masterStableYaw = rawYaw
    } else if (companion.masterStableYaw == null) {
      companion.masterStableYaw = Math.atan2(-(companion.feetPos.x - masterPos.x), companion.feetPos.z - masterPos.z) * 180 / Math.PI
    }

    const yawRad = companion.masterStableYaw * Math.PI / 180
    const fx = -Math.sin(yawRad)
    const fz = Math.cos(yawRad)
    const rx = -fz
    const rz = fx

    const idx = slotIndexForAccount(account)

    if (companion.constructorFormation) {
      const lastBuild = companion.lastPixelBuildSummary
      const holdingClimbSpot = !!(
        lastBuild &&
        !lastBuild.active &&
        lastBuild.mode === 'climb' &&
        lastBuild.phase === 'done' &&
        lastBuild.yBottom != null &&
        companion.feetPos.y >= lastBuild.yBottom - 0.5 &&
        dist <= 14.0
      )
      if (holdingClimbSpot) {
        companion.walkTarget = null
        companion.lookTarget = { x: companion.feetPos.x + fx * 3, y: companion.feetPos.y + 1.1, z: companion.feetPos.z + fz * 3, eyeOffset: 0 }
        state.lastAction = 'Constructor #' + (idx + 1) + ' en altura (+' + lastBuild.climbed + 'b), listo para construir'
        return
      }
      const sideOffset = idx === 0 ? 0 : (idx % 2 === 1 ? Math.ceil(idx / 2) * 2.5 : -(idx / 2) * 2.5)
      const tx = masterPos.x - fx * 2.5 + rx * sideOffset
      const tz = masterPos.z - fz * 2.5 + rz * sideOffset
      const tdist = Math.hypot(tx - companion.feetPos.x, tz - companion.feetPos.z)
      if (tdist > 0.65) {
        companion.walkTarget = { x: tx, y: masterPos.y, z: tz }
        companion.lookTarget = { x: tx, y: masterPos.y, z: tz }
        state.lastAction = 'Constructor #' + (idx + 1) + ' alineando con ' + companion.master
      } else {
        companion.walkTarget = null
        companion.lookTarget = { x: companion.feetPos.x + fx * 3, y: masterPos.y + 1.1, z: companion.feetPos.z + fz * 3, eyeOffset: 0 }
        state.lastAction = 'Constructor #' + (idx + 1) + ' listo para obra'
      }
      return
    }

    const slot = U_SLOTS[idx % U_SLOTS.length]
    const tx = masterPos.x - fx * slot.b + rx * slot.s
    const tz = masterPos.z - fz * slot.b + rz * slot.s
    const tdist = Math.hypot(tx - companion.feetPos.x, tz - companion.feetPos.z)

    if (tdist > 0.65) {
      companion.walkTarget = { x: tx, y: masterPos.y, z: tz }
      companion.lookTarget = { x: tx, y: masterPos.y, z: tz }
      state.lastAction = 'Formacion #' + (idx + 1) + ' detras de ' + companion.master
    } else {
      companion.walkTarget = null
      companion.lookTarget = masterPos
      state.lastAction = 'En guardia #' + (idx + 1) + ' detras de ' + companion.master
    }
  }

  function getAggressionProfile () {
    const lvl = Math.max(1, Math.min(5, Math.round(Number(companion.aggression) || 4)))
    if (lvl === 1) {
      return {
        level: 1, hitInterval: 220, burstHits: 1, phaseMs: 185, orbitRadius: 2.55, tpOrbitRadius: 3.6,
        searchBonus: 0, keepBonus: 2, masterTether: 14, critReach: 3.8,
        sprintBypass: false, focusFire: false, eatDelta: 0, tpSpeedBoost: 0, mineDefense: 6.5
      }
    }
    if (lvl === 2) {
      return {
        level: 2, hitInterval: 155, burstHits: 1, phaseMs: 140, orbitRadius: 2.4, tpOrbitRadius: 3.45,
        searchBonus: 2, keepBonus: 4, masterTether: 18, critReach: 4.2,
        sprintBypass: false, focusFire: false, eatDelta: 0, tpSpeedBoost: 0, mineDefense: 7.2
      }
    }
    if (lvl === 3) {
      return {
        level: 3, hitInterval: 105, burstHits: 1, phaseMs: 95, orbitRadius: 2.25, tpOrbitRadius: 3.3,
        searchBonus: 6, keepBonus: 8, masterTether: 24, critReach: 5.0,
        sprintBypass: true, focusFire: true, eatDelta: -1.5, tpSpeedBoost: 0, mineDefense: 8.5
      }
    }
    if (lvl === 4) {
      return {
        level: 4, hitInterval: 68, burstHits: 2, phaseMs: 65, orbitRadius: 2.15, tpOrbitRadius: 3.15,
        searchBonus: 12, keepBonus: 14, masterTether: 32, critReach: 6.0,
        sprintBypass: true, focusFire: true, eatDelta: -3.0, tpSpeedBoost: 0, mineDefense: 10.5
      }
    }
    return {
      level: 5, hitInterval: 50, burstHits: 2, phaseMs: 45, orbitRadius: 2.05, tpOrbitRadius: 3.0,
      searchBonus: 20, keepBonus: 24, masterTether: 44, critReach: 7.0,
      sprintBypass: true, focusFire: true, eatDelta: -4.5, tpSpeedBoost: 0, mineDefense: 14.0
    }
  }

  function pickSquadFocusName (anchorPos, myPos, now) {
    const counts = new Map()
    for (const [acc, intel] of squadCombatIntel) {
      if (acc === account || !intel || (now - intel.updatedAt > 2800)) continue
      if (!intel.pos || !intel.name) continue
      const dMe = Math.hypot(intel.pos.x - myPos.x, intel.pos.y - myPos.y, intel.pos.z - myPos.z)
      if (dMe > 36) continue
      const low = String(intel.name).toLowerCase()
      const dAnch = Math.hypot(intel.pos.x - anchorPos.x, intel.pos.y - anchorPos.y, intel.pos.z - anchorPos.z)
      const prev = counts.get(low)
      if (!prev) {
        counts.set(low, { nameLower: low, count: 1, minDist: Math.min(dMe, dAnch) })
      } else {
        prev.count += 1
        if (Math.min(dMe, dAnch) < prev.minDist) prev.minDist = Math.min(dMe, dAnch)
      }
    }
    let best = null
    for (const entry of counts.values()) {
      if (!best ||
        entry.count > best.count ||
        (entry.count === best.count && entry.minDist < best.minDist - 1.2) ||
        (entry.count === best.count && Math.abs(entry.minDist - best.minDist) <= 1.2 && entry.nameLower < best.nameLower)) {
        best = entry
      }
    }
    return best ? best.nameLower : null
  }

  function pickAttackTarget () {
    if (pixelBuildQueue || companion.constructorFormation) {
      companion.attackTarget = null
      return null
    }
    const masterRid = findMasterRuntimeId()
    const botRid = companion.botRuntimeId != null ? String(companion.botRuntimeId) : null
    const masterPos = masterRid ? companion.positions.get(masterRid) : null
    const masterAt = masterRid ? (companion.posAt.get(masterRid) || 0) : 0
    const hasFreshMaster = !!(masterPos && Date.now() - masterAt <= 7000)

    const myPos = companion.feetPos
    if (!myPos) {
      companion.attackTarget = null
      return null
    }
    const now = Date.now()
    if (now < companion.spawnGraceUntil) {
      companion.attackTarget = null
      return null
    }

    const beastActive = !!companion.beastMode
    if (beastActive && companion.beastReturning) {
      const masterDist = hasFreshMaster ? Math.hypot(masterPos.x - myPos.x, masterPos.y - myPos.y, masterPos.z - myPos.z) : 999
      if (now >= (companion.beastReturnUntil || 0) || (hasFreshMaster && masterDist <= Math.max(companion.keepDistance + 1.5, 4.5))) {
        companion.beastReturning = false
        companion.beastReturnUntil = 0
      } else {
        companion.attackTarget = null
        return null
      }
    }

    const agg = getAggressionProfile()
    const rememberTarget = (rid, pos, tipo, pName = '') => {
      if (beastActive) {
        companion.beastTargetRid = String(rid)
        companion.beastTargetName = pName || ''
        companion.beastTargetLastPos = { x: pos.x, y: pos.y, z: pos.z }
        companion.beastTargetLastAt = now
      }
      return { rid, position: pos, tipo }
    }

    // Prioridad absoluta si hay jugador marcado en el Buscador de Jugadores
    if (companion.huntPlayer) {
      const hRid = findPlayerRuntimeByName(companion.huntPlayer)
      const hPos = hRid ? companion.positions.get(hRid) : null
      const hAt = hRid ? (companion.posAt.get(hRid) || 0) : 0
      const hName = hRid ? companion.players.get(hRid) : null
      if (hRid && hPos && (now - hAt <= 8500) && !isMaster(hName, hRid) && !isFellowBot(hName) && !isExcluded(hName, hRid)) {
        const dH = Math.hypot(hPos.x - myPos.x, hPos.y - myPos.y, hPos.z - myPos.z)
        if (dH <= 96) {
          companion.attackTarget = hRid
          return rememberTarget(hRid, hPos, 'objetivo ' + (hName || companion.huntPlayer), hName || companion.huntPlayer)
        }
      }
    }

    const recentlyHurt = (now - companion.lastHurtAt) < 7500
    const minePassiveMode = !!(companion.tpMine && !recentlyHurt)
    const hostileSelfDefense = !!(companion.tpMine && recentlyHurt)
    const tpRange = companion.tpAura ? Math.max(COMBAT_HIT_REACH + 0.5, Math.min(35, Number(companion.tpAuraRange) || 24)) : 0
    const beastExtraRange = beastActive ? 220 : 0
    const selfDefenseR = minePassiveMode
      ? Math.max(agg.mineDefense, tpRange)
      : Math.max(COMBAT_HIT_REACH + 0.5, companion.attackRadius + agg.searchBonus, tpRange + agg.searchBonus * 0.5, beastExtraRange, recentlyHurt ? 16 : 0)
    const masterFar = !beastActive && hasFreshMaster && Math.hypot(masterPos.x - myPos.x, masterPos.z - myPos.z) > agg.masterTether
    const anchor = (hasFreshMaster && !masterFar) ? masterPos : myPos

    const allyFocusNameLower = (agg.focusFire && !companion.tpMine)
      ? pickSquadFocusName(anchor, myPos, now)
      : null
    const searchR = minePassiveMode
      ? agg.mineDefense
      : Math.max(COMBAT_HIT_REACH, companion.attackRadius + agg.searchBonus, tpRange + agg.searchBonus * 0.4, beastActive ? 160 : 0)

    if (companion.attackTarget) {
      let tRid = companion.attackTarget
      let tp = companion.positions.get(tRid)
      let tAt = companion.posAt.get(tRid) || 0
      let tName = companion.players.get(tRid)
      if (beastActive && (!tp || (now - tAt > 7500)) && companion.beastTargetName) {
        const reRid = findPlayerRuntimeByName(companion.beastTargetName)
        if (reRid && companion.positions.has(reRid)) {
          tRid = reRid
          companion.attackTarget = reRid
          tp = companion.positions.get(reRid)
          tAt = companion.posAt.get(reRid) || now
          tName = companion.players.get(reRid) || companion.beastTargetName
        } else if (!tp && companion.beastTargetLastPos && (now - (companion.beastTargetLastAt || 0) <= 14000)) {
          const intelFallback = getFreshSquadHuntIntel(companion.beastTargetName, 14000)
          tp = intelFallback ? intelFallback.pos : companion.beastTargetLastPos
          tAt = intelFallback ? intelFallback.updatedAt : (companion.beastTargetLastAt || now)
          tName = companion.beastTargetName
        }
      }
      const maxPosAge = beastActive ? 14000 : 4500
      const entTarget = companion.entities.get(tRid)
      const entTipo = String((entTarget && entTarget.tipo) || '').toLowerCase()
      const isHostileEnt = HOSTILE_MOBS.some(x => entTipo.includes(x))
      const allowedTarget = !!(tName || companion.attackMobs || (hostileSelfDefense && isHostileEnt))
      if (allowedTarget && tp && (now - tAt <= maxPosAge) && !isMaster(tName, tRid) && !isFellowBot(tName) && !isExcluded(tName, tRid)) {
        const dA = Math.hypot(tp.x - anchor.x, tp.y - anchor.y, tp.z - anchor.z)
        const dMe = Math.hypot(tp.x - myPos.x, tp.y - myPos.y, tp.z - myPos.z)
        const keepR = minePassiveMode
          ? (agg.mineDefense + 1.0)
          : Math.max(companion.attackRadius + agg.keepBonus, tpRange + agg.keepBonus * 0.6, beastActive ? 300 : 0)
        // Si el escuadron acordó foco sobre otro jugador cercano, converger salvo que el actual esté pegado
        let switchToFocus = false
        if (!beastActive && allyFocusNameLower && (!tName || String(tName).toLowerCase() !== allyFocusNameLower) && dMe > 2.6) {
          const fRid = findPlayerRuntimeByName(allyFocusNameLower)
          const fPos = fRid ? companion.positions.get(fRid) : null
          const fAt = fRid ? (companion.posAt.get(fRid) || 0) : 0
          if (fPos && (now - fAt <= 4500)) {
            const fDist = Math.hypot(fPos.x - myPos.x, fPos.y - myPos.y, fPos.z - myPos.z)
            if (fDist <= searchR + 4) switchToFocus = true
          }
        }
        if (!switchToFocus && (beastActive || (!minePassiveMode && dA <= keepR) || dMe <= selfDefenseR + (minePassiveMode ? 1.0 : 3.5)) && dMe <= (beastActive ? 300 : 999)) {
          return rememberTarget(tRid, tp, tName ? ('jugador ' + tName) : ((entTarget && entTarget.tipo) || 'enemigo'), tName || '')
        }
      }
      if (beastActive && companion.beastTargetRid === String(tRid)) {
        triggerBeastReturn('objetivo perdido/salio')
        return null
      }
      companion.attackTarget = null
    }

    let best = null
    let bestScore = Infinity

    for (const [rid, name] of companion.players) {
      if (rid === botRid || rid === masterRid) continue
      if (!name || String(name).includes('§') || String(name).includes('\n')) continue
      if (/^go to\b|\[npc\]/i.test(String(name).trim())) continue
      if (isMaster(name, rid) || isFellowBot(name) || isExcluded(name, rid)) continue
      const p = companion.positions.get(rid)
      const pAt = companion.posAt.get(rid) || 0
      if (!p || (now - pAt > (beastActive ? 10500 : 4500))) continue
      const dAnchor = Math.hypot(p.x - anchor.x, p.y - anchor.y, p.z - anchor.z)
      const dMe = Math.hypot(p.x - myPos.x, p.y - myPos.y, p.z - myPos.z)
      if (minePassiveMode && dMe > agg.mineDefense) continue
      if (!minePassiveMode && dAnchor > searchR && dMe > selfDefenseR) continue
      const focusBonus = (allyFocusNameLower && String(name).toLowerCase() === allyFocusNameLower) ? -250 : 0
      const score = Math.min(dAnchor, dMe) - 500 + focusBonus
      if (score < bestScore) { bestScore = score; best = { rid, position: p, tipo: 'jugador ' + name, pName: name } }
    }

    if (companion.attackMobs || hostileSelfDefense) {
      for (const [rid, info] of companion.entities) {
        const p = companion.positions.get(rid) || info.position
        const pAt = companion.posAt.get(rid) || 0
        if (!p || (now - pAt > 4500)) continue
        const tipo = String(info.tipo || '').toLowerCase().replace(/^minecraft:/, '')
        if (!tipo || NON_LIVING_TYPES.some(x => tipo.includes(x))) continue
        if (PASSIVE_MOBS.some(x => tipo.includes(x))) continue
        const isHostile = HOSTILE_MOBS.some(x => tipo.includes(x))
        if ((minePassiveMode || hostileSelfDefense) && !isHostile) continue
        const dAnchor = Math.hypot(p.x - anchor.x, p.y - anchor.y, p.z - anchor.z)
        const dMe = Math.hypot(p.x - myPos.x, p.y - myPos.y, p.z - myPos.z)
        if (hostileSelfDefense && dMe > 7.5) continue
        if (!hostileSelfDefense && ((minePassiveMode && dMe > 4.8) || (!minePassiveMode && dAnchor > searchR && dMe > selfDefenseR))) continue
        const tier = isHostile ? 0 : 200
        const score = Math.min(dAnchor, dMe) + tier
        if (score < bestScore) { bestScore = score; best = { rid, position: p, tipo: tipo || 'mob', pName: '' } }
      }
    }

    companion.attackTarget = best ? best.rid : null
    return best ? rememberTarget(best.rid, best.position, best.tipo, best.pName || '') : null
  }

  const ENCH_NAME_TO_ID = {
    protection: 0, fire_protection: 1, feather_falling: 2, blast_protection: 3, projectile_protection: 4,
    thorns: 5, respiration: 6, depth_strider: 7, aqua_affinity: 8, sharpness: 9, smite: 10,
    bane_of_arthropods: 11, knockback: 12, fire_aspect: 13, looting: 14, efficiency: 15,
    silk_touch: 16, unbreaking: 17, fortune: 18, mending: 26
  }
  function getItemEnchantments (item) {
    const out = []
    try {
      const nbt = item && item.extra && item.extra.nbt
      const rootVal = (nbt && nbt.nbt && nbt.nbt.value) || (nbt && nbt.value) || null
      const tagVal = (rootVal && rootVal.tag && rootVal.tag.value) || rootVal
      const enchNode = tagVal && tagVal.ench
      const enchList =
        (enchNode && enchNode.value && Array.isArray(enchNode.value.value) && enchNode.value.value) ||
        (enchNode && Array.isArray(enchNode.value) && enchNode.value) ||
        (Array.isArray(enchNode) ? enchNode : null)
      if (Array.isArray(enchList)) {
        for (const e of enchList) {
          const rawId = e && (e.id && e.id.value != null ? e.id.value : e.id)
          const rawLvl = e && (e.lvl && e.lvl.value != null ? e.lvl.value : e.lvl)
          let id = null
          if (typeof rawId === 'string' && Number.isNaN(Number(rawId))) {
            const cleanId = rawId.toLowerCase().replace(/^minecraft:/, '')
            if (ENCH_NAME_TO_ID[cleanId] != null) id = ENCH_NAME_TO_ID[cleanId]
          } else if (rawId != null) {
            id = Number(rawId)
          }
          const lvl = rawLvl != null ? Number(rawLvl) : 1
          if (id != null && !Number.isNaN(id)) out.push({ id, lvl })
        }
      }
    } catch (e) {}
    return out
  }

  const WEAPON_TIER = [
    ['netherite_sword', 120], ['diamond_sword', 100], ['mace', 95], ['trident', 85],
    ['iron_sword', 80], ['stone_sword', 60], ['copper_sword', 55], ['golden_sword', 45], ['wooden_sword', 35],
    ['netherite_axe', 50], ['diamond_axe', 46], ['iron_axe', 40], ['stone_axe', 30]
  ]
  function weaponScore (itemOrName) {
    const isObj = itemOrName && typeof itemOrName === 'object'
    const n = String(isObj ? resolveItemName(itemOrName) : itemOrName || '').toLowerCase()
    if (!n) return 0
    let base = 0
    for (const [k, sc] of WEAPON_TIER) {
      if (n.includes(k)) { base = sc; break }
    }
    if (!base) {
      if (n.includes('sword')) base = 40
      else if (/(?:^|_|:)axe$/.test(n)) base = 24
      else return 0
    }
    if (isObj) {
      for (const e of getItemEnchantments(itemOrName)) {
        if (e.id === 9) base += e.lvl * 6       // Sharpness (Filo)
        else if (e.id === 13) base += e.lvl * 4 // Fire Aspect
        else if (e.id === 12) base += e.lvl * 2 // Knockback
        else base += 1
      }
    }
    return base
  }

  function findFreeHotbarSlot (avoidSlots = []) {
    const protectedSet = new Set([0, ...avoidSlots])
    if (companion.weaponSlot != null) protectedSet.add(companion.weaponSlot)
    if (companion.pickaxeSlot != null) protectedSet.add(companion.pickaxeSlot)
    for (let s = 1; s <= 8; s++) {
      if (protectedSet.has(s)) continue
      const it = companion.inventory.get(s)
      if (!it || !it.network_id) return s
    }
    for (let s = 1; s <= 8; s++) {
      if (protectedSet.has(s)) continue
      const it = companion.inventory.get(s)
      const n = it ? resolveItemName(it) : ''
      if (isJunkItem(n)) return s
    }
    for (let s = 1; s <= 8; s++) {
      if (protectedSet.has(s)) continue
      return s
    }
    return null
  }

  function moveSlotToHotbar (fromSlot, toSlot) {
    if (!client || client._closed || !companion.botRuntimeId) return false
    const now = Date.now()
    if (now < companion.swapCooldownUntil || now < companion.armorCooldownUntil) return false
    const fromItem = companion.inventory.get(fromSlot)
    if (!fromItem || !fromItem.network_id) return false
    const toItem = companion.inventory.get(toSlot)
    companion.swapCooldownUntil = now + 1200

    if (!companion.serverAuthInventory) {
      try {
        const wireFrom = toWireItem(fromItem)
        const wireTo = toWireItem(toItem)
        client.queue('inventory_transaction', {
          transaction: {
            legacy: { legacy_request_id: 0 },
            transaction_type: 'normal',
            actions: [
              { source_type: 'container', window_id: 'inventory', slot: fromSlot, old_item: wireFrom, new_item: wireTo },
              { source_type: 'container', window_id: 'inventory', slot: toSlot, old_item: wireTo, new_item: wireFrom }
            ],
            transaction_data: undefined
          }
        })
        if (fromItem) companion.inventory.set(toSlot, fromItem)
        else companion.inventory.delete(toSlot)
        if (toItem) companion.inventory.set(fromSlot, toItem)
        else companion.inventory.delete(fromSlot)
        companion.weaponSlot = null
        companion.pickaxeSlot = null
        return true
      } catch (e) { return false }
    }

    const doSend = () => {
      if (!client || client._closed || !companion.botRuntimeId) return
      const freshFrom = companion.inventory.get(fromSlot)
      if (!freshFrom || !freshFrom.network_id) return
      const freshTo = companion.inventory.get(toSlot)
      const reqId = companion.nextItemRequestId
      companion.nextItemRequestId -= 2
      const strat = companion.armorStrategy || 0
      const useSplit = strat === 1 || strat === 3
      const srcSlotType = useSplit ? { container_id: fromSlot <= 8 ? 'hotbar' : 'inventory' } : { container_id: 'hotbar_and_inventory' }
      const dstSlotType = useSplit ? { container_id: 'hotbar' } : { container_id: 'hotbar_and_inventory' }
      const srcSlot = (useSplit && fromSlot > 8) ? (fromSlot - 9) : fromSlot
      const srcInfo = { slot_type: srcSlotType, slot: srcSlot, stack_id: freshFrom.stack_id || 0 }
      const dstInfo = { slot_type: dstSlotType, slot: toSlot, stack_id: (freshTo && freshTo.stack_id) ? freshTo.stack_id : 0 }
      const hasDest = !!(freshTo && freshTo.network_id)
      const actions = hasDest
        ? [{ type_id: 'swap', legacy_type_id: 2, source: srcInfo, destination: dstInfo }]
        : [{ type_id: 'place', legacy_type_id: 1, count: freshFrom.count || 1, source: srcInfo, destination: dstInfo }]
      companion.pendingStackRequests.set(reqId, {
        kind: 'move',
        fromSlot,
        toSlot,
        fromItem: freshFrom,
        toItem: freshTo || null,
        ts: Date.now()
      })
      client.queue('item_stack_request', {
        requests: [{ request_id: reqId, actions, custom_names: [], cause: 'chat_public' }]
      })
    }

    try {
      if (!companion.inventoryOpen) {
        client.queue('interact', {
          action_id: 'open_inventory',
          target_entity_id: BigInt(companion.botRuntimeId),
          has_position: false,
          position: undefined
        })
        setTimeout(doSend, 150)
      } else {
        doSend()
      }
      return true
    } catch (e) {
      return false
    }
  }

  function autoSelectWeapon () {
    if (!client || !companion.botRuntimeId) return
    if (companion.eatingUntil && Date.now() < companion.eatingUntil) return

    let bestHotbarSlot = null
    let bestHotbarScore = 0
    let bestHotbarItem = null
    let bestAnySlot = null
    let bestAnyScore = 0

    for (const [i, it] of companion.inventory) {
      if (i > 35 || !it || !it.network_id) continue
      const sc = weaponScore(it)
      if (sc <= 0) continue
      if (sc > bestAnyScore) {
        bestAnyScore = sc
        bestAnySlot = i
      }
      if (i <= 8 && sc > bestHotbarScore) {
        bestHotbarScore = sc
        bestHotbarSlot = i
        bestHotbarItem = it
      }
    }

    if (bestAnySlot != null && bestAnySlot > 8 && bestAnyScore > bestHotbarScore) {
      const freeSlot = findFreeHotbarSlot(bestHotbarSlot != null ? [bestHotbarSlot] : [])
      if (freeSlot != null) moveSlotToHotbar(bestAnySlot, freeSlot)
    }

    if (bestHotbarSlot == null || !bestHotbarItem) return
    if (companion.weaponSlot === bestHotbarSlot) return
    companion.weaponSlot = bestHotbarSlot
    companion.selectedSlot = bestHotbarSlot
    try {
      client.queue('mob_equipment', {
        runtime_entity_id: BigInt(companion.botRuntimeId),
        item: toWireItem(bestHotbarItem),
        slot: bestHotbarSlot,
        selected_slot: bestHotbarSlot,
        window_id: 'inventory'
      })
    } catch (e) {}
  }

  function getItemDamage (item) {
    if (!item || typeof item !== 'object') return 0
    if (typeof item.metadata === 'number' && item.metadata > 0) return item.metadata
    try {
      const nbt = item.extra && item.extra.nbt
      const rootVal = (nbt && nbt.nbt && nbt.nbt.value) || (nbt && nbt.value) || null
      const tagVal = (rootVal && rootVal.tag && rootVal.tag.value) || rootVal
      const dmgTag = tagVal && tagVal.Damage
      const val = dmgTag && (dmgTag.value != null ? dmgTag.value : dmgTag)
      if (typeof val === 'number' && val > 0) return val
    } catch {}
    return 0
  }

  const PICKAXE_TIER = [
    ['netherite_pickaxe', 120], ['diamond_pickaxe', 100], ['iron_pickaxe', 80],
    ['stone_pickaxe', 45], ['golden_pickaxe', 35], ['wooden_pickaxe', 20]
  ]
  function pickaxeScore (itemOrName) {
    const isObj = itemOrName && typeof itemOrName === 'object'
    const n = String(isObj ? resolveItemName(itemOrName) : itemOrName || '').toLowerCase()
    if (!n || !n.includes('pickaxe')) return 0
    let base = 15
    for (const [k, sc] of PICKAXE_TIER) {
      if (n.includes(k)) { base = sc; break }
    }
    if (isObj) {
      const eff5Priority = !!companion.autoEff5
      for (const e of getItemEnchantments(itemOrName)) {
        if (e.id === 15) base += eff5Priority ? (e.lvl >= 5 ? 180 : e.lvl * 22) : (e.lvl * 5) // Efficiency (AutoEff5 prioriza Eff V)
        else if (e.id === 18) base += e.lvl * (eff5Priority ? 8 : 4) // Fortune
        else if (e.id === 17) base += e.lvl * (eff5Priority ? 4 : 2) // Unbreaking
        else if (e.id === 26) base += eff5Priority ? 14 : 3           // Mending
        else if (e.id === 16) base += 2                               // Silk Touch
        else base += 0.5
      }
      if (eff5Priority) {
        const dmg = getItemDamage(itemOrName)
        const maxDur = n.includes('netherite') ? 2031 : (n.includes('diamond') ? 1561 : (n.includes('iron') ? 250 : 131))
        if (dmg > 0 && dmg >= maxDur - 24) base -= 160
      }
    }
    return base
  }

  function autoSelectPickaxe () {
    if (!client || !companion.botRuntimeId) return null
    if (companion.eatingUntil && Date.now() < companion.eatingUntil) return null

    let bestHotbarSlot = null
    let bestHotbarScore = -Infinity
    let bestHotbarItem = null
    let bestAnySlot = null
    let bestAnyScore = -Infinity

    for (const [i, it] of companion.inventory) {
      if (i > 35 || !it || !it.network_id) continue
      const sc = pickaxeScore(it)
      if (sc <= 0) continue
      if (sc > bestAnyScore) {
        bestAnyScore = sc
        bestAnySlot = i
      }
      if (i <= 8 && sc > bestHotbarScore) {
        bestHotbarScore = sc
        bestHotbarSlot = i
        bestHotbarItem = it
      }
    }

    if (bestAnySlot != null && bestAnySlot > 8 && bestAnyScore > bestHotbarScore) {
      const freeSlot = findFreeHotbarSlot(bestHotbarSlot != null ? [bestHotbarSlot] : (companion.weaponSlot != null ? [companion.weaponSlot] : []))
      if (freeSlot != null) moveSlotToHotbar(bestAnySlot, freeSlot)
    }

    if (bestHotbarSlot == null || !bestHotbarItem) {
      const fallbackSlot = companion.selectedSlot || 0
      return { slot: fallbackSlot, item: companion.inventory.get(fallbackSlot) || null, score: 0 }
    }
    if (companion.selectedSlot !== bestHotbarSlot || companion.pickaxeSlot !== bestHotbarSlot) {
      companion.pickaxeSlot = bestHotbarSlot
      companion.weaponSlot = null
      companion.selectedSlot = bestHotbarSlot
      try {
        client.queue('mob_equipment', {
          runtime_entity_id: BigInt(companion.botRuntimeId),
          item: toWireItem(bestHotbarItem),
          slot: bestHotbarSlot,
          selected_slot: bestHotbarSlot,
          window_id: 'inventory'
        })
      } catch (e) {}
    }
    return { slot: bestHotbarSlot, item: bestHotbarItem, score: bestHotbarScore }
  }

  function autoEff5Tick () {
    if (!companion.autoEff5 || !client || client._closed || !['joined', 'teleporting'].includes(state.status) || !companion.botRuntimeId || !isInDestWorld()) return
    if (companion.dropAllRequested || (companion.eatingUntil && Date.now() < companion.eatingUntil)) return
    if (companion.attackTarget) return
    // En combate con espada activa no interrumpir mano principal salvo que estemos minando
    if (companion.tpMine || !companion.useSword || companion.weaponSlot == null) {
      autoSelectPickaxe()
      return
    }
    // Si tiene arma en mano pero aun no tiene su mejor pico Eff5 en hotbar, subirlo del inventario al hotbar
    let bestHotbarScore = -Infinity
    let bestHotbarSlot = null
    let bestAnySlot = null
    let bestAnyScore = -Infinity
    for (const [i, it] of companion.inventory) {
      if (i > 35 || !it || !it.network_id) continue
      const sc = pickaxeScore(it)
      if (sc <= 0) continue
      if (sc > bestAnyScore) { bestAnyScore = sc; bestAnySlot = i }
      if (i <= 8 && sc > bestHotbarScore) { bestHotbarScore = sc; bestHotbarSlot = i }
    }
    if (bestAnySlot != null && bestAnySlot > 8 && bestAnyScore > bestHotbarScore) {
      const freeSlot = findFreeHotbarSlot(bestHotbarSlot != null ? [bestHotbarSlot] : [])
      if (freeSlot != null) moveSlotToHotbar(bestAnySlot, freeSlot)
    }
  }

  function emitBlinkStep (stepPos, prevStepPos, aimTarget, isCritBurst = false) {
    if (!client || client._closed || !companion.lastAuthInputPacket) return
    const ldx = aimTarget.x - stepPos.x
    const ldz = aimTarget.z - stepPos.z
    const ldy = (aimTarget.y + EYE_HEIGHT - AIM_TORSO_DROP) - (stepPos.y + EYE_HEIGHT)
    const yaw = Math.hypot(ldx, ldz) > 0.05 ? Math.atan2(-ldx, ldz) * 180 / Math.PI : companion.botYaw
    const pitch = Math.atan2(-ldy, Math.max(0.05, Math.hypot(ldx, ldz))) * 180 / Math.PI
    const base = companion.lastAuthInputPacket
    const tickZero = !!(companion.disabler && companion.disablerMode === 'sm')
    companion.authTick += 1n
    client.queue('player_auth_input', {
      ...base,
      pitch,
      yaw,
      head_yaw: yaw,
      position: { x: stepPos.x, y: stepPos.y + EYE_HEIGHT, z: stepPos.z },
      move_vector: { x: 0, z: 0 },
      analogue_move_vector: { x: 0, z: 0 },
      raw_move_vector: { x: 0, z: 0 },
      input_data: isCritBurst ? ['start_falling', 'sprinting'] : [],
      interact_rotation: { x: pitch, z: yaw },
      camera_orientation: rotToCameraOrientation(pitch, yaw),
      tick: tickZero ? 0n : companion.authTick,
      delta: isCritBurst
        ? { x: 0, y: -0.0784, z: 0 }
        : (prevStepPos
            ? { x: stepPos.x - prevStepPos.x, y: stepPos.y - prevStepPos.y, z: stepPos.z - prevStepPos.z }
            : { x: 0, y: 0, z: 0 }),
      block_action: undefined
    })
  }

  function sendAttackHit (target, rawTp, hitCount = 1, preserveDistance = false, forceCrit = false) {
    const targetName = companion.players.get(target.rid)
    if (isMaster(targetName, target.rid) || isFellowBot(targetName) || isExcluded(targetName, target.rid)) {
      companion.attackTarget = null
      return
    }
    const pos = companion.feetPos
    if (!pos || !companion.botRuntimeId) return
    const slot = companion.weaponSlot != null ? companion.weaponSlot : (companion.selectedSlot || 0)
    const held = toWireItem(companion.inventory.get(slot))
    const aimTp = rawTp || target.position
    const distRaw = aimTp ? Math.hypot(aimTp.x - pos.x, aimTp.y - pos.y, aimTp.z - pos.z) : 0
    const beastBlinkAllowed = !!companion.beastMode
    const maxLbReach = companion.killauraReach ? Math.max(COMBAT_HIT_REACH, Math.min(14, Number(companion.killauraReachRange) || 10.5)) : COMBAT_HIT_REACH
    const tpRange = Math.max(maxLbReach + 0.5, Math.min(35, Number(companion.tpAuraRange) || 24), beastBlinkAllowed ? 10.5 : 0)

    let strikePos = pos
    if (companion.killauraReach && companion.killauraReachMode !== 1 && companion.lastReachEyePos && (Date.now() - (companion.lastReachEyeAt || 0) < 160)) {
      strikePos = {
        x: companion.lastReachEyePos.x,
        y: companion.lastReachEyePos.y - EYE_HEIGHT,
        z: companion.lastReachEyePos.z
      }
    }
    let didBlink = false
    const lbBlinkAllowed = !!(companion.killauraReach && (companion.killauraReachMode === 1 || companion.killauraReachMode === 2))
    const canTpBlink = !!(
      ((!preserveDistance || lbBlinkAllowed || beastBlinkAllowed) &&
      (companion.tpAura || lbBlinkAllowed || beastBlinkAllowed) &&
      aimTp &&
      distRaw > 2.8 &&
      distRaw <= (lbBlinkAllowed ? Math.max(tpRange, maxLbReach + 0.65) : (tpRange + 0.65)) &&
      companion.lastAuthInputPacket &&
      (companion.disabler || beastBlinkAllowed || Date.now() >= companion.tpAuraDampenUntil))
    )

    if (canTpBlink) {
      const standOff = beastBlinkAllowed ? 2.35 : 2.45
      const ux = (pos.x - aimTp.x) / distRaw
      const uy = (pos.y - aimTp.y) / distRaw
      const uz = (pos.z - aimTp.z) / distRaw
      const sx = aimTp.x + ux * standOff
      const sz = aimTp.z + uz * standOff
      let sy = aimTp.y + Math.max(-1.0, Math.min(1.2, uy * standOff * 0.5))
      if (forceCrit) sy = Math.max(sy, aimTp.y + 0.16)
      if (world.isReady && !companion.tpAuraFly && !lbBlinkAllowed && !beastBlinkAllowed) {
        const safeY = world.findSafeSurfaceY(sx, aimTp.y, sz)
        if (safeY != null) sy = safeY
      }
      const passable = !world.isReady || world.isPassableColumn(sx, sy, sz) || lbBlinkAllowed || beastBlinkAllowed
      if (passable) {
        strikePos = { x: sx, y: sy, z: sz }
        const hopDist = Math.hypot(strikePos.x - pos.x, strikePos.y - pos.y, strikePos.z - pos.z)
        const stepSize = beastBlinkAllowed ? 2.6 : (lbBlinkAllowed ? Math.max(1.4, Number(companion.killauraReachSpeed) || 1.8) : 1.75)
        const steps = Math.max(2, Math.min(5, Math.ceil(hopDist / stepSize)))
        let prevStep = pos
        for (let s = 1; s <= steps; s++) {
          const t = s / steps
          const isFinal = s === steps
          const nextStep = {
            x: pos.x + (strikePos.x - pos.x) * t,
            y: pos.y + (strikePos.y - pos.y) * t + (forceCrit && !isFinal ? 0.16 * t : 0),
            z: pos.z + (strikePos.z - pos.z) * t
          }
          emitBlinkStep(nextStep, prevStep, aimTp, forceCrit && isFinal)
          prevStep = nextStep
          if (isFinal) strikePos = nextStep
        }
        didBlink = true
      }
    }
    if (!didBlink && forceCrit && companion.lastAuthInputPacket) {
      // Paradox queueCritAuthBurst: delta.y = -0.0784 + ['start_falling', 'sprinting'] sin sprint_down (sin rebote artificial)
      emitBlinkStep(strikePos || pos, strikePos || pos, aimTp || strikePos || pos, true)
    }

    const clickPos = aimTp
      ? {
          x: aimTp.x - strikePos.x,
          y: (aimTp.y + EYE_HEIGHT - AIM_TORSO_DROP) - (strikePos.y + EYE_HEIGHT),
          z: aimTp.z - strikePos.z
        }
      : { x: 0, y: 0, z: 0 }

    const totalHits = Math.max(1, Math.min(3, hitCount))
    for (let h = 0; h < totalHits; h++) {
      client.queue('animate', {
        action_id: 'swing_arm',
        runtime_entity_id: BigInt(companion.botRuntimeId),
        data: 0,
        has_swing_source: false,
        hand: 0
      })
      client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'item_use_on_entity',
          actions: [],
          transaction_data: {
            entity_runtime_id: BigInt(target.rid),
            action_type: 1,
            hotbar_slot: slot,
            hand: 0,
            held_item: held,
            player_pos: { x: strikePos.x, y: strikePos.y + EYE_HEIGHT, z: strikePos.z },
            click_pos: clickPos
          }
        }
      })
    }

    if (didBlink) {
      const hopDist = Math.hypot(strikePos.x - pos.x, strikePos.y - pos.y, strikePos.z - pos.z)
      const stepSize = beastBlinkAllowed ? 2.6 : (lbBlinkAllowed ? Math.max(1.4, Number(companion.killauraReachSpeed) || 1.8) : 1.75)
      const steps = Math.max(1, Math.min(5, Math.ceil(hopDist / stepSize)))
      let prevStep = strikePos
      for (let s = 1; s <= steps; s++) {
        const t = s / steps
        const nextStep = {
          x: strikePos.x + (pos.x - strikePos.x) * t,
          y: strikePos.y + (pos.y - strikePos.y) * t,
          z: strikePos.z + (pos.z - strikePos.z) * t
        }
        emitBlinkStep(nextStep, prevStep, aimTp)
        prevStep = nextStep
      }
    }
  }

  function pickBeastOrbitSpot (pos, tp, canFly, dist3D) {
    const now = Date.now()
    const radius = COMBAT_KEEP_DISTANCE + (Math.sin(now * 0.023) * 0.28)
    const horizBudget = canFly
      ? Math.max(0.72, Math.min(Number(companion.beastSafeHorizCap) || 2.8, Number(companion.beastSpeedBoost) || 1.65))
      : 0.27

    if (now >= (companion.beastLastFlipAt || 0)) {
      companion.beastOrbitDir = -(companion.beastOrbitDir || 1)
      companion.beastLastFlipAt = now + 180 + Math.floor(Math.random() * 230)
    }

    const chordRatio = Math.min(0.92, (horizBudget * 0.92) / Math.max(2.0, 2 * radius))
    const dTheta = 2 * Math.asin(chordRatio) * (companion.beastOrbitDir || 1)
    const jitter = Math.sin(now * 0.041) * 0.28
    companion.beastOrbitAngle = ((companion.beastOrbitAngle || 0) + dTheta + Math.PI * 4) % (Math.PI * 2)

    companion.beastSawPhase = ((companion.beastSawPhase || 0) + 1) % 3
    const yOffsetsSaw = [1.05, 0.72, 0.42]
    const desiredHoverY = tp.y + yOffsetsSaw[companion.beastSawPhase]

    const candidateAngles = [
      companion.beastOrbitAngle + jitter,
      companion.beastOrbitAngle,
      companion.beastOrbitAngle + 0.55 * (companion.beastOrbitDir || 1),
      companion.beastOrbitAngle - 0.55 * (companion.beastOrbitDir || 1),
      Math.atan2(-(pos.x - tp.x), pos.z - tp.z) + 0.75 * (companion.beastOrbitDir || 1),
      companion.beastOrbitAngle + Math.PI
    ]

    if (world.isReady) {
      for (const ang of candidateAngles) {
        const cx = tp.x - Math.sin(ang) * radius
        const cz = tp.z + Math.cos(ang) * radius
        if (canFly) {
          for (const dyOff of [0, 0.7, -0.35, 1.35]) {
            const cy = desiredHoverY + dyOff
            if (!world.isPassableColumn(cx, cy, cz)) continue
            const spot = { x: cx, y: cy, z: cz, fly: true }
            if (world.hasLineOfSight(spot, tp) || dist3D > 8.5) return spot
          }
        }
        const safeY = world.findSafeSurfaceY(cx, tp.y, cz)
        if (safeY != null) return { x: cx, y: safeY, z: cz, fly: false }
      }
    }

    const fallbackAng = candidateAngles[0]
    const fx = tp.x - Math.sin(fallbackAng) * radius
    const fz = tp.z + Math.cos(fallbackAng) * radius
    return { x: fx, y: canFly ? desiredHoverY : tp.y, z: fz, fly: !!canFly }
  }

  function pickTpAuraSpot (pos, tp, targetRid, dist3D, canFly, agg, tpRange) {
    const now = Date.now()
    const profile = agg || getAggressionProfile()
    const { idx: sqIdx } = getActiveSquadInfo(account)
    if (now - companion.tpAuraPhaseAt > profile.phaseMs) {
      companion.tpAuraStepCount = (companion.tpAuraStepCount + 1) % 24
      if (companion.tpAuraStepCount % (profile.level >= 4 ? 4 : 6) === 0) companion.tpAuraDir = -companion.tpAuraDir
      companion.tpAuraPhase = (companion.tpAuraPhase + companion.tpAuraDir + 8) % 8
      companion.tpAuraPhaseAt = now
    }

    // Mantiene anillo tactico de combate (no se pega al cuerpo del enemigo) y reparte angulos equitativamente por escuadron
    const maxRing = Math.max(COMBAT_KEEP_DISTANCE, (tpRange || 7) - 0.85)
    const desiredBase = COMBAT_KEEP_DISTANCE
    const radius = Math.min(maxRing, desiredBase + ((companion.tpAuraStepCount % 3) * 0.12))

    const outAng = Math.atan2(-(pos.x - tp.x), pos.z - tp.z)
    const squadRingAng = getSquadCombatAngle(account, now)
    // Si quedo pegado (< 2.25b), retrocede hacia afuera en lugar de cruzar encima del enemigo
    const baseAngle = dist3D < 2.25 ? outAng : squadRingAng

    const angleOffsets = [
      0,
      0.42 * companion.tpAuraDir,
      -0.42 * companion.tpAuraDir,
      0.88 * companion.tpAuraDir,
      -0.88 * companion.tpAuraDir,
      Math.PI * 0.5,
      -Math.PI * 0.5,
      Math.PI
    ]

    const hoverWave = Math.sin(now / (profile.level >= 4 ? 85 : 120) + sqIdx * 1.5)
    const desiredHoverY = tp.y + (hoverWave >= 0 ? 1.15 : 0.25)

    if (world.isReady) {
      for (let k = 0; k < angleOffsets.length; k++) {
        const ang = baseAngle + angleOffsets[k]
        const cx = tp.x - Math.sin(ang) * radius
        const cz = tp.z + Math.cos(ang) * radius

        if (canFly) {
          const flyOffsets = [0, 0.5, -0.4, 1.0]
          for (const dyOff of flyOffsets) {
            const cy = desiredHoverY + dyOff
            if (!world.isPassableColumn(cx, cy, cz)) continue
            const spot = { x: cx, y: cy, z: cz, fly: true }
            if (!world.hasLineOfSight(spot, tp)) continue
            return spot
          }
        }

        const safeY = world.findSafeSurfaceY(cx, tp.y, cz)
        if (safeY == null) continue
        const spot = { x: cx, y: safeY, z: cz, fly: false }
        if (!world.hasLineOfSight(spot, tp)) continue
        return spot
      }
    }

    // Fallback seguro siempre en el anillo asignado del escuadron (NUNCA caminar a 0.0b encima del enemigo)
    const fallbackAng = baseAngle
    const fx = tp.x - Math.sin(fallbackAng) * radius
    const fz = tp.z + Math.cos(fallbackAng) * radius
    const fy = world.isReady ? (world.findSafeSurfaceY(fx, tp.y, fz) ?? tp.y) : tp.y
    return { x: fx, y: fy, z: fz, fly: !!canFly }
  }

  function attackTick () {
    if (companion.manualControl) return
    if (pixelBuildQueue || companion.constructorFormation) {
      if (companion.attackTarget) companion.attackTarget = null
      squadCombatIntel.delete(account)
      return
    }
    if (companion.attackPausedUntil && Date.now() < companion.attackPausedUntil) return
    const nowCheck = Date.now()
    const suffocatingNow = !!(companion.isSuffocatingNow || companion.tpMineState === 'suffocating' || (world.isReady && companion.feetPos && findSuffocatingBlock(companion.feetPos, null, true) != null))
    if (suffocatingNow) return
    const mineDefenseTrigger = !!(companion.tpMine && (nowCheck - (companion.lastHurtAt || 0)) < 7500)
    if (!client || !['joined', 'teleporting'].includes(state.status) || (!companion.attack && !mineDefenseTrigger) || !isInDestWorld()) return
    const pos = companion.feetPos
    if (!pos) return

    const target = pickAttackTarget()
    if (!target) {
      squadCombatIntel.delete(account)
      return
    }
    if (mineDefenseTrigger) {
      if (companion.tpMineBreakJob) abortBreakJob()
      companion.tpMineState = 'defending'
    }

    const now = Date.now()
    const agg = getAggressionProfile()
    const beastActive = !!companion.beastMode
    const targetPlayerName = companion.players.get(String(target.rid))
    if (targetPlayerName) {
      squadCombatIntel.set(account, {
        rid: target.rid,
        name: targetPlayerName,
        pos: { x: target.position.x, y: target.position.y, z: target.position.z },
        updatedAt: now
      })
    }

    const isEating = !!(companion.eatingUntil && now < companion.eatingUntil)
    const rawTp = target.position
    const vel = companion.velocities.get(String(target.rid))
    const usePred = vel && (now - vel.at < 450)
    const targetSpeedXZ = usePred ? Math.hypot(vel.vx || 0, vel.vz || 0) : 0
    const predScale = beastActive ? (targetSpeedXZ > 0.2 ? 2.4 : 1.85) : (agg.level >= 4 ? 1.55 : 1.35)
    const tp = usePred
      ? { x: rawTp.x + vel.vx * predScale, y: rawTp.y + vel.vy * 0.9, z: rawTp.z + vel.vz * predScale }
      : rawTp
    const dx = tp.x - pos.x
    const dySigned = tp.y - pos.y
    const dz = tp.z - pos.z
    const dist = Math.hypot(dx, dz)
    const dist3D = Math.hypot(dx, dySigned, dz)
    const rawDist3D = Math.hypot(rawTp.x - pos.x, rawTp.y - pos.y, rawTp.z - pos.z)

    if ((companion.useSword || mineDefenseTrigger) && !isEating) autoSelectWeapon()
    companion.lookTarget = tp

    const tpRange = Math.max(COMBAT_HIT_REACH + 0.5, Math.min(35, Number(companion.tpAuraRange) || 24), beastActive ? 10.5 : 0)
    const tpActive = !!(beastActive || (companion.tpAura && (dist3D <= tpRange + 3.5 || rawDist3D <= tpRange + 3.5)))
    const needRescueFly = !!(!companion.tpMine && !companion.tpMineDeliverRequested && !companion.dropAllRequested && companion.autoCaveRescue && isFallingInVoidOrCave(pos, tp))
    const canRescueFly = !!(needRescueFly && world.isReady && now >= companion.flyCooldownUntil)
    const canCombatFly = !!((beastActive || (tpActive && companion.tpAuraFly)) && now >= companion.flyCooldownUntil)
    const canChaseFly = !!((beastActive || (companion.huntPlayer && companion.huntFly)) && now >= companion.flyCooldownUntil)
    const canFly = canCombatFly || canChaseFly || canRescueFly
    const wantCrit = !isEating && (beastActive || Math.min(dist3D, rawDist3D) <= agg.critReach)

    if (needRescueFly) {
      const ceilingBlocked = world.isReady && !world.isPassableColumn(pos.x, pos.y + 1.1, pos.z)
      if (!canRescueFly || ceilingBlocked || companion.stallMs >= 1400 || (!world.isReady && companion.fallDistance >= 3.2)) {
        triggerCaveRescueTpa('cueva/vacio en combate')
      } else {
        companion.rescueFlyUntil = now + 4500
      }
    }

    if (beastActive) {
      const spot = pickBeastOrbitSpot(pos, tp, canFly, dist3D)
      companion.walkTarget = {
        x: spot.x,
        y: spot.y,
        z: spot.z,
        tpAura: true,
        fly: !!spot.fly,
        beastOrbit: true,
        beastCritSaw: true,
        beastTargetPos: { x: tp.x, y: tp.y, z: tp.z },
        beastTargetSpeed: targetSpeedXZ,
        beastTargetDist: rawDist3D,
        hunt: !!companion.huntPlayer,
        wantCrit
      }
      const speedLabel = (companion.beastSpeedBoost || 1.65).toFixed(2)
      state.lastAction = `MODO BESTIA (${speedLabel}b/t · 5b CRIT) -> ${target.tipo} (${rawDist3D.toFixed(1)}b)`
    } else if (canRescueFly) {
      companion.walkTarget = { x: tp.x, y: tp.y + 0.6, z: tp.z, tpAura: !!companion.tpAura, fly: true, rescueFly: true, hunt: !!companion.huntPlayer, wantCrit }
      state.lastAction = 'Rescate aereo -> ' + target.tipo + ' (' + dist3D.toFixed(1) + 'b)'
    } else if (tpActive) {
      const spot = pickTpAuraSpot(pos, tp, target.rid, dist3D, canCombatFly, agg, tpRange)
      const tooClose = rawDist3D < COMBAT_KEEP_DISTANCE - 0.4
      const inSweetRing = !tooClose && rawDist3D <= tpRange - 0.35 && dist3D >= COMBAT_KEEP_DISTANCE - 0.4 && Math.hypot(spot.x - pos.x, spot.z - pos.z) < 0.3
      if (inSweetRing) {
        companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, wantCrit }
      } else {
        companion.walkTarget = { x: spot.x, y: spot.y, z: spot.z, tpAura: true, fly: !!spot.fly, hunt: !!companion.huntPlayer, wantCrit }
      }
      state.lastAction = (tooClose ? 'Manteniendo distancia ' : (spot.fly ? 'TP-Aura Fly -> ' : 'TP-Aura Nv' + agg.level + ' -> ')) + target.tipo + ' (' + rawDist3D.toFixed(1) + 'b)'
    } else {
      const ringAng = getSquadCombatAngle(account, now)
      const keepRing = COMBAT_KEEP_DISTANCE
      const rx = tp.x - Math.sin(ringAng) * keepRing
      const rz = tp.z + Math.cos(ringAng) * keepRing
      if (Math.hypot(rx - pos.x, rz - pos.z) > 0.3 || dist < keepRing - 0.5) {
        companion.walkTarget = { x: rx, y: canChaseFly ? (tp.y + 0.6) : tp.y, z: rz, fly: canChaseFly, hunt: !!companion.huntPlayer, wantCrit }
        state.lastAction = (canChaseFly ? 'Volando hacia ' : 'Rodeando ') + target.tipo + ' (' + dist.toFixed(1) + 'b)'
      } else {
        companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, wantCrit }
      }
    }

    if (isEating) return

    const hitReach3D = beastActive
      ? Math.max(tpRange, 10.5)
      : (companion.killauraReach
          ? Math.max(COMBAT_HIT_REACH, Math.min(14, Number(companion.killauraReachRange) || 10.5))
          : COMBAT_HIT_REACH)
    if (rawDist3D <= hitReach3D || dist3D <= hitReach3D) {
      const sinceHit = now - companion.lastAttackAt
      const isFallingCrit = !companion.onGround && companion.velY < -0.04
      const waitingForApex = !beastActive && !agg.sprintBypass && !companion.onGround && companion.velY >= -0.04 && sinceHit < 280
      const baseInterval = beastActive ? Math.min(62, agg.hitInterval) : (companion.tpAura ? agg.hitInterval : Math.max(90, agg.hitInterval + 35))
      const minInterval = (isFallingCrit || beastActive) ? Math.max(45, Math.round(baseInterval * 0.8)) : baseInterval

      if (!waitingForApex && sinceHit >= minInterval) {
        if (beastActive && (!companion.lastAuthInputPacket || companion.skipMoveTicks > 0 || companion.authTeleports > 0)) return
        companion.lastAttackAt = now
        const hitCount = beastActive
          ? (isFallingCrit ? 3 : 2)
          : ((agg.burstHits > 1 && (rawDist3D <= hitReach3D))
              ? ((agg.level === 5 && isFallingCrit && rawDist3D <= 5.0) ? 3 : agg.burstHits)
              : 1)
        const preserveDist = beastActive ? false : !(companion.killauraReach && (companion.killauraReachMode === 1 || companion.killauraReachMode === 2))
        try { sendAttackHit(target, rawTp, hitCount, preserveDist, beastActive) } catch (e) {}
        const bSpd = beastActive ? ` (${(companion.beastSpeedBoost || 1.65).toFixed(2)}b/t)` : ''
        state.lastAction = (beastActive ? 'BESTIA CRIT' + bSpd + ' ' : ((companion.killauraReach ? 'LBReach ' : '') + (companion.tpAura ? (canFly ? 'TP-Fly ' : 'TP-Aura Nv' + agg.level + ' ') : ''))) + (hitCount > 1 ? 'x' + hitCount + ' ' : '') + ((isFallingCrit || beastActive) ? 'CRIT -> ' : 'Golpe -> ') + target.tipo + ' (' + Math.min(rawDist3D, dist3D).toFixed(1) + 'b)'
      }
    }
  }

  const ARMOR_PIECE = [['helmet', 0], ['turtle_shell', 0], ['chestplate', 1], ['leggings', 2], ['boots', 3]]
  function armorRank (itemOrName) {
    const isObj = itemOrName && typeof itemOrName === 'object'
    const n = String(isObj ? resolveItemName(itemOrName) : itemOrName || '').toLowerCase()
    if (!ARMOR_PIECE.some(([k]) => n.includes(k))) return 0
    let base = 0
    if (n.includes('netherite')) base = 60
    else if (n.includes('diamond')) base = 50
    else if (n.includes('iron')) base = 40
    else if (n.includes('chainmail')) base = 30
    else if (n.includes('gold') || n.includes('copper') || n.includes('turtle')) base = 20
    else if (n.includes('leather')) base = 10
    if (!base) return 0
    if (isObj) {
      const p4Mode = !!companion.autoP4
      for (const e of getItemEnchantments(itemOrName)) {
        if (e.id === 0) base += p4Mode ? (e.lvl >= 4 ? (180 + e.lvl * 10) : e.lvl * 25) : (e.lvl * 3) // Protection IV prioridad maxima en AutoP4
        else if (e.id === 1 || e.id === 3 || e.id === 4) base += e.lvl * (p4Mode ? 3 : 1.5)
        else if (e.id === 17) base += e.lvl * (p4Mode ? 5 : 1) // Unbreaking
        else if (e.id === 26) base += p4Mode ? 12 : 2           // Mending
        else if (e.id === 5) base += e.lvl * (p4Mode ? 2 : 1)  // Thorns
        else base += 0.5
      }
      if (p4Mode) {
        const dmg = getItemDamage(itemOrName)
        const maxDur = n.includes('netherite')
          ? (n.includes('helmet') ? 407 : (n.includes('chestplate') ? 592 : (n.includes('leggings') ? 555 : 481)))
          : (n.includes('diamond')
              ? (n.includes('helmet') ? 363 : (n.includes('chestplate') ? 528 : (n.includes('leggings') ? 495 : 429)))
              : (n.includes('iron')
                  ? (n.includes('helmet') ? 165 : (n.includes('chestplate') ? 240 : (n.includes('leggings') ? 225 : 195)))
                  : 165))
        if (dmg > 0 && dmg >= maxDur - 24) base -= 95
      }
    }
    return base
  }

  function toWireItem (it) {
    if (!it || !it.network_id) {
      return { network_id: 0, count: 0, metadata: 0, has_stack_id: false, stack_id: undefined, block_runtime_id: 0, extra: undefined }
    }
    return {
      network_id: it.network_id,
      count: it.count || 1,
      metadata: it.metadata || 0,
      has_stack_id: !!it.has_stack_id,
      stack_id: it.has_stack_id ? it.stack_id : undefined,
      block_runtime_id: it.block_runtime_id || 0,
      extra: it.extra || { has_nbt: false, can_place_on: [], can_destroy: [] }
    }
  }

  function sendClickAirEquip (pick) {
    if (!client || client._closed || !companion.botRuntimeId) return
    const wireArmor = toWireItem(pick.item)
    const pos = companion.feetPos || { x: 0, y: 64, z: 0 }
    companion.weaponSlot = null
    companion.selectedSlot = pick.slot
    client.queue('mob_equipment', {
      runtime_entity_id: BigInt(companion.botRuntimeId),
      item: wireArmor,
      slot: pick.slot,
      selected_slot: pick.slot,
      window_id: 'inventory'
    })
    client.queue('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: 'click_air',
          trigger_type: 'player_input',
          block_position: { x: 0, y: 0, z: 0 },
          face: 255,
          hotbar_slot: pick.slot,
          hand: 'main_hand',
          held_item: wireArmor,
          player_pos: { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z },
          click_pos: { x: 0, y: 0, z: 0 },
          block_runtime_id: 0,
          client_prediction: 'success',
          client_cooldown_state: 'off'
        }
      }
    })
  }

  function findEmptyInvSlot (excludeSlot = -1) {
    for (let s = 9; s <= 35; s++) {
      if (s === excludeSlot) continue
      const it = companion.inventory.get(s)
      if (!it || !it.network_id) return s
    }
    for (let s = 1; s <= 8; s++) {
      if (s === excludeSlot) continue
      const it = companion.inventory.get(s)
      if (!it || !it.network_id) return s
    }
    return null
  }

  function sendArmorStackRequest (piece, pick, cur) {
    if (!client || client._closed || !companion.botRuntimeId) return
    const freshPickItem = companion.inventory.get(pick.slot) || pick.item
    if (!freshPickItem || !freshPickItem.network_id) return
    const freshCur = companion.armorInventory.get(piece) || cur || null
    const reqId = companion.nextItemRequestId
    companion.nextItemRequestId -= 2

    const strat = companion.armorStrategy || 0
    const useSplit = strat === 1 || strat === 3
    const srcSlotType = useSplit
      ? { container_id: pick.slot <= 8 ? 'hotbar' : 'inventory' }
      : { container_id: 'hotbar_and_inventory' }
    const srcSlot = (useSplit && pick.slot > 8) ? (pick.slot - 9) : pick.slot

    const dynArmor = (strat !== 3 && companion.armorContainer && companion.armorContainer.container_id === 'armor' && companion.armorContainer.dynamic_container_id)
      ? companion.armorContainer.dynamic_container_id
      : undefined
    const dstSlotType = dynArmor != null
      ? { container_id: 'armor', dynamic_container_id: dynArmor }
      : { container_id: 'armor' }

    const srcInfo = { slot_type: srcSlotType, slot: srcSlot, stack_id: freshPickItem.stack_id || 0 }
    const dstInfo = { slot_type: dstSlotType, slot: piece, stack_id: (freshCur && freshCur.stack_id) ? freshCur.stack_id : 0 }
    const hasExisting = !!(freshCur && freshCur.network_id)

    let actions
    let invFreeSlot = null
    if (hasExisting) {
      if (strat === 2) {
        const emptySlot = findEmptyInvSlot(pick.slot)
        if (emptySlot != null) {
          invFreeSlot = emptySlot
          const retSlotType = useSplit
            ? { container_id: emptySlot <= 8 ? 'hotbar' : 'inventory' }
            : { container_id: 'hotbar_and_inventory' }
          const retSlot = (useSplit && emptySlot > 8) ? (emptySlot - 9) : emptySlot
          actions = [
            { type_id: 'place', legacy_type_id: 1, count: 1, source: dstInfo, destination: { slot_type: retSlotType, slot: retSlot, stack_id: 0 } },
            { type_id: 'place', legacy_type_id: 1, count: 1, source: srcInfo, destination: { slot_type: dstSlotType, slot: piece, stack_id: 0 } }
          ]
        }
      }
      if (!actions) {
        actions = [{
          type_id: 'swap',
          legacy_type_id: 2,
          source: srcInfo,
          destination: dstInfo
        }]
      }
    } else if (strat === 2) {
      actions = [
        {
          type_id: 'take',
          legacy_type_id: 0,
          count: 1,
          source: srcInfo,
          destination: { slot_type: { container_id: 'cursor' }, slot: 0, stack_id: 0 }
        },
        {
          type_id: 'place',
          legacy_type_id: 1,
          count: 1,
          source: { slot_type: { container_id: 'cursor' }, slot: 0, stack_id: reqId },
          destination: { slot_type: dstSlotType, slot: piece, stack_id: 0 }
        }
      ]
    } else {
      actions = [{
        type_id: 'place',
        legacy_type_id: 1,
        count: 1,
        source: srcInfo,
        destination: { slot_type: dstSlotType, slot: piece, stack_id: 0 }
      }]
    }

    companion.pendingStackRequests.set(reqId, {
      kind: 'armor',
      piece,
      fromSlot: pick.slot,
      pickItem: freshPickItem,
      curItem: freshCur,
      invFreeSlot,
      ts: Date.now()
    })

    client.queue('item_stack_request', {
      requests: [{
        request_id: reqId,
        actions,
        custom_names: [],
        cause: 'chat_public'
      }]
    })
  }

  function autoArmorTick () {
    if (!client || client._closed || !['joined', 'teleporting'].includes(state.status) || !companion.botRuntimeId || (!companion.autoArmor && !companion.autoP4) || !isInDestWorld()) return
    if (companion.dropAllRequested) return
    const now = Date.now()
    if (companion.eatingUntil && now < companion.eatingUntil) return
    if (companion.armorCooldownUntil && now < companion.armorCooldownUntil) return

    const bestByPiece = {}
    for (const [slot, item] of companion.inventory) {
      if (slot > 35 || !item || !item.network_id) continue
      const name = resolveItemName(item)
      if (!name) continue
      const n = name.toLowerCase()
      const found = ARMOR_PIECE.find(([k]) => n.includes(k))
      if (!found) continue
      const piece = found[1]
      const rank = armorRank(item)
      if (!bestByPiece[piece] || rank > bestByPiece[piece].rank) {
        bestByPiece[piece] = { slot, item, name, rank }
      }
    }

    for (const pieceStr of Object.keys(bestByPiece)) {
      const piece = Number(pieceStr)
      const pick = bestByPiece[piece]
      const cur = companion.armorInventory.get(piece)
      const curRank = cur ? armorRank(cur) : 0
      if (pick.rank <= curRank) continue
      if (companion.armorAttemptAt[piece] && now - companion.armorAttemptAt[piece] < 3500) continue
      companion.armorAttemptAt[piece] = now

      try {
        if (companion.serverAuthInventory) {
          if (pick.slot <= 8 && !cur && (!companion.armorClickTriedAt[piece] || now - companion.armorClickTriedAt[piece] > 15000)) {
            companion.armorClickTriedAt[piece] = now
            sendClickAirEquip(pick)
            companion.equippedArmor[piece] = pick.name
            const hasP4Hotbar = companion.autoP4 && getItemEnchantments(pick.item).some(e => e.id === 0 && e.lvl >= 4)
            addLog('info', (hasP4Hotbar ? 'AutoP4: Equipando Prot IV ' : 'Equipando armadura: ') + pick.name + ' (slot ' + pick.slot + ')')
            break
          }
          if (!companion.inventoryOpen) {
            client.queue('interact', {
              action_id: 'open_inventory',
              target_entity_id: BigInt(companion.botRuntimeId),
              has_position: false,
              position: undefined
            })
            setTimeout(() => {
              try { sendArmorStackRequest(piece, pick, cur) } catch (e) {}
            }, 160)
          } else {
            sendArmorStackRequest(piece, pick, cur)
          }
        } else {
          // Servidores legacy sin server_authoritative_inventory: transaccion normal + click_air si esta en hotbar
          const wireArmor = toWireItem(pick.item)
          const wireOld = toWireItem(cur)
          client.queue('inventory_transaction', {
            transaction: {
              legacy: { legacy_request_id: 0 },
              transaction_type: 'normal',
              actions: [
                { source_type: 'container', window_id: 'inventory', slot: pick.slot, old_item: wireArmor, new_item: wireOld },
                { source_type: 'container', window_id: 'armor', slot: piece, old_item: wireOld, new_item: wireArmor }
              ],
              transaction_data: undefined
            }
          })
          companion.armorInventory.set(piece, pick.item)
          if (cur && cur.network_id) companion.inventory.set(pick.slot, cur)
          else companion.inventory.delete(pick.slot)
          if (pick.slot <= 8 && !cur) sendClickAirEquip(pick)
        }
        companion.equippedArmor[piece] = pick.name
        const hasP4 = companion.autoP4 && getItemEnchantments(pick.item).some(e => e.id === 0 && e.lvl >= 4)
        addLog('info', (hasP4 ? 'AutoP4: Equipando Prot IV ' : 'Equipando armadura: ') + pick.name + ' (slot ' + pick.slot + ')')
        break
      } catch (e) {
        addLog('error', 'Error equipando armadura: ' + e.message)
      }
    }
  }

  const FOOD_SCORES = [
    ['cooked_beef', 96], ['steak', 96], ['cooked_porkchop', 95], ['porkchop_cooked', 95], ['golden_carrot', 93],
    ['cooked_mutton', 90], ['muttoncooked', 90], ['mutton_cooked', 90], ['cooked_salmon', 88], ['rabbit_stew', 82],
    ['baked_potato', 80], ['bread', 78], ['cooked_chicken', 76], ['cooked_cod', 74], ['cooked_fish', 74],
    ['cooked_rabbit', 74], ['pumpkin_pie', 72], ['beetroot_soup', 68], ['mushroom_stew', 66], ['suspicious_stew', 64],
    ['honey_bottle', 60], ['carrot', 56], ['apple', 55], ['melon_slice', 48], ['melon', 46],
    ['sweet_berries', 42], ['glow_berries', 42], ['cookie', 36], ['dried_kelp', 32], ['beetroot', 32],
    ['potato', 28], ['beef', 26], ['porkchop', 26], ['mutton', 24], ['chicken', 22], ['salmon', 22],
    ['cod', 20], ['rabbit', 20], ['chorus_fruit', 18], ['tropical_fish', 16], ['rotten_flesh', 12]
  ]

  function foodScore (name, needHeal) {
    const n = String(name || '').toLowerCase().replace(/^minecraft:/, '')
    if (!n || n.includes('pufferfish') || n.includes('spider_eye') || n.includes('poisonous_potato')) return 0
    if (n.includes('enchanted_golden_apple') || n === 'appleenchanted') return needHeal ? 220 : 10
    if (n.includes('golden_apple')) return needHeal ? 185 : 14
    for (const [k, sc] of FOOD_SCORES) {
      if (n === k || n.endsWith(':' + k) || n.includes(k)) return sc
    }
    return 0
  }

  function finishEating (forceCancel = false) {
    const hadSlot = companion.eatingSlot != null
    if (!client || client._closed || !companion.botRuntimeId || !hadSlot) {
      companion.eatingUntil = 0
      companion.eatingSlot = null
      companion.eatingItem = null
      companion.eatingCompletedByServer = false
      return
    }
    const pos = companion.feetPos || { x: 0, y: 64, z: 0 }
    const held = toWireItem(companion.inventory.get(companion.eatingSlot) || companion.eatingItem)
    try {
      if (!companion.eatingCompletedByServer) {
        client.queue('inventory_transaction', {
          transaction: {
            legacy: { legacy_request_id: 0 },
            transaction_type: 'item_release',
            actions: [],
            transaction_data: {
              action_type: forceCancel ? 'release' : 'consume',
              hotbar_slot: companion.eatingSlot,
              held_item: held,
              head_pos: { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z },
              hand: 'main_hand'
            }
          }
        })
      }
    } catch (e) {}
    companion.eatingUntil = 0
    companion.eatingSlot = null
    companion.eatingItem = null
    companion.eatingCompletedByServer = false
    companion.eatCooldownUntil = Date.now() + 450
    companion.weaponSlot = null
    companion.pickaxeSlot = null
    const mineHoldingPick = companion.tpMine && !companion.attackTarget
    if (mineHoldingPick) autoSelectPickaxe()
    else if (companion.useSword && !pixelBuildQueue && !companion.constructorFormation) autoSelectWeapon()
  }

  function hasFoodInInventory (needHeal = false) {
    for (const [slot, item] of companion.inventory) {
      if (slot > 35 || !item || !item.network_id) continue
      const name = resolveItemName(item)
      if (foodScore(name, needHeal) > 0) return true
    }
    return false
  }

  function autoEatTick () {
    if (!client || client._closed || !['joined', 'teleporting'].includes(state.status) || !companion.botRuntimeId || !isInDestWorld()) return
    if (companion.botHealth <= 0) return
    const now = Date.now()
    if (companion.eatingUntil) {
      const elapsed = now - (companion.eatingStartedAt || 0)
      if (companion.eatingCompletedByServer && elapsed >= 350) {
        finishEating(false)
        return
      }
      if (now >= companion.eatingUntil) {
        finishEating(false)
        return
      }
      return
    }

    const isSuffNow = !!(companion.isSuffocatingNow || companion.tpMineState === 'suffocating' || (world.isReady && companion.feetPos && findSuffocatingBlock(companion.feetPos, null, true) != null))
    if (isSuffNow) {
      if (companion.eatingUntil) finishEating(true)
      autoSelectPickaxe()
      return
    }

    const mineHoldingPick = companion.tpMine && !companion.attackTarget
    if (companion.useSword && !mineHoldingPick && !pixelBuildQueue && !companion.constructorFormation) autoSelectWeapon()
    if (!companion.autoEat || now < companion.eatCooldownUntil) return

    const tpMineActive = !!companion.tpMine
    const inActiveFight = !!(companion.attack && companion.attackTarget)
    const hasGapple = (() => {
      for (const [s, it] of companion.inventory) {
        if (s > 35 || !it || !it.network_id) continue
        const fn = resolveItemName(it).toLowerCase()
        if (fn.includes('golden_apple') || fn === 'appleenchanted') return true
      }
      return false
    })()
    const agg = getAggressionProfile()
    const urgentCombatHp = Math.max(7.5, (hasGapple ? 15.5 : 13.5) + agg.eatDelta)
    const needHeal = inActiveFight
      ? (companion.botHealth > 0 && companion.botHealth <= urgentCombatHp)
      : (companion.botHealth > 0 && companion.botHealth < (tpMineActive ? 19.5 : 18.2))
    const needFood = inActiveFight
      ? (companion.botHunger <= (agg.level >= 4 ? 10 : 14) || needHeal)
      : (tpMineActive
          ? (companion.botHunger <= 18 || (companion.botHealth > 0 && companion.botHealth < 19.5 && companion.botHunger < 20))
          : (companion.botHunger <= 17 || (companion.botHealth > 0 && companion.botHealth < 19.2 && companion.botHunger < 20)))
    if (!needHeal && !needFood) return

    let bestHotbar = null
    let bestAny = null
    for (const [slot, item] of companion.inventory) {
      if (slot > 35 || !item || !item.network_id) continue
      const name = resolveItemName(item)
      const sc = foodScore(name, needHeal)
      if (sc <= 0) continue
      if (!bestAny || sc > bestAny.sc) bestAny = { slot, item, name, sc }
      if (slot <= 8 && (!bestHotbar || sc > bestHotbar.sc)) bestHotbar = { slot, item, name, sc }
    }

    if (!bestHotbar && bestAny && bestAny.slot > 8) {
      const freeSlot = findFreeHotbarSlot()
      if (freeSlot != null) moveSlotToHotbar(bestAny.slot, freeSlot)
      return
    }
    if (!bestHotbar) return

    // No intentar comer comida normal si la barra de hambre ya esta llena al 20/20 (solo manzanas doradas se pueden comer a 20/20)
    const isGoldenApple = bestHotbar.name.includes('golden_apple') || bestHotbar.name === 'appleenchanted'
    if (companion.botHunger >= 20 && !isGoldenApple) return

    const wireFood = toWireItem(bestHotbar.item)
    const pos = companion.feetPos || { x: 0, y: 64, z: 0 }
    const duration = bestHotbar.name.includes('dried_kelp') ? 1150 : 2150
    companion.weaponSlot = null
    companion.pickaxeSlot = null
    companion.selectedSlot = bestHotbar.slot
    companion.eatingSlot = bestHotbar.slot
    companion.eatingItem = bestHotbar.item
    companion.eatingStartedAt = now
    companion.eatingInitialHunger = companion.botHunger
    companion.eatingInitialHealth = companion.botHealth
    companion.eatingInitialCount = bestHotbar.item.count || 1
    companion.eatingCompletedByServer = false
    companion.eatingUntil = now + duration
    companion.startUsingItemTicks = 0

    try {
      client.queue('mob_equipment', {
        runtime_entity_id: BigInt(companion.botRuntimeId),
        item: wireFood,
        slot: bestHotbar.slot,
        selected_slot: bestHotbar.slot,
        window_id: 'inventory'
      })
      setTimeout(() => {
        if (client._closed || !companion.eatingUntil || companion.eatingSlot !== bestHotbar.slot) return
        const curPos = companion.feetPos || pos
        companion.startUsingItemTicks = 4
        try {
          client.queue('inventory_transaction', {
            transaction: {
              legacy: { legacy_request_id: 0 },
              transaction_type: 'item_use',
              actions: [],
              transaction_data: {
                action_type: 'click_air',
                trigger_type: 'player_input',
                block_position: { x: 0, y: 0, z: 0 },
                face: 255,
                hotbar_slot: bestHotbar.slot,
                hand: 'main_hand',
                held_item: wireFood,
                player_pos: { x: curPos.x, y: curPos.y + EYE_HEIGHT, z: curPos.z },
                click_pos: { x: 0, y: 0, z: 0 },
                block_runtime_id: 0,
                client_prediction: 'success',
                client_cooldown_state: 'off'
              }
            }
          })
        } catch (e) {}
      }, 60)
      addLog('info', 'Comiendo ' + bestHotbar.name + ' (HP ' + Math.round(companion.botHealth) + '/20, hambre ' + Math.round(companion.botHunger) + '/20)')
    } catch (e) {
      companion.eatingUntil = 0
      companion.eatingSlot = null
      companion.eatingItem = null
    }
  }

  const ORE_DROP_KEYWORDS = [
    'diamond', 'diamond_ore', 'deepslate_diamond_ore',
    'emerald', 'emerald_ore', 'deepslate_emerald_ore',
    'raw_iron', 'iron_ore', 'deepslate_iron_ore', 'iron_ingot', 'iron_nugget',
    'raw_gold', 'gold_ore', 'deepslate_gold_ore', 'nether_gold_ore', 'gold_ingot', 'gold_nugget',
    'coal', 'coal_ore', 'deepslate_coal_ore',
    'lapis_lazuli', 'lapis_ore', 'deepslate_lapis_ore',
    'redstone', 'redstone_ore', 'deepslate_redstone_ore',
    'raw_copper', 'copper_ore', 'deepslate_copper_ore', 'copper_ingot',
    'quartz', 'quartz_ore', 'nether_quartz_ore',
    'ancient_debris', 'netherite_scrap', 'netherite_ingot'
  ]

  const JUNK_ITEM_NAMES = new Set([
    'cobblestone', 'cobbled_deepslate', 'stone', 'deepslate', 'tuff', 'granite', 'diorite', 'andesite',
    'dirt', 'coarse_dirt', 'rooted_dirt', 'grass_block', 'gravel', 'flint', 'sand', 'red_sand', 'sandstone',
    'red_sandstone', 'netherrack', 'basalt', 'smooth_basalt', 'blackstone', 'soul_sand', 'soul_soil',
    'calcite', 'dripstone_block', 'pointed_dripstone', 'clay_ball', 'clay', 'mud', 'packed_mud',
    'mossy_cobblestone', 'moss_block', 'podzol', 'mycelium', 'terracotta', 'snowball',
    'wheat_seeds', 'beetroot_seeds', 'melon_seeds', 'pumpkin_seeds',
    'oak_leaves', 'spruce_leaves', 'birch_leaves', 'jungle_leaves', 'acacia_leaves', 'dark_oak_leaves',
    'mangrove_leaves', 'cherry_leaves', 'azalea_leaves', 'flowering_azalea_leaves'
  ])

  function isJunkItem (name) {
    const n = String(name || '').toLowerCase().replace(/^minecraft:/, '')
    if (!n) return false
    if (isDeliverableOreItem(n) || foodScore(n, true) > 0) return false
    if (n.includes('pickaxe') || n.includes('sword') || n.includes('axe') || n.includes('shovel') || n.includes('hoe') ||
        n.includes('helmet') || n.includes('chestplate') || n.includes('leggings') || n.includes('boots') ||
        n.includes('enchanted_book') || n.includes('totem') || n.includes('shield') || n.includes('bucket') ||
        n.includes('torch') || n.includes('ender_pearl')) {
      return false
    }
    return JUNK_ITEM_NAMES.has(n)
  }

  function isDeliverableOreItem (name) {
    const n = String(name || '').toLowerCase().replace(/^minecraft:/, '')
    if (!n) return false
    if (n.includes('pickaxe') || n.includes('sword') || n.includes('axe') || n.includes('shovel') || n.includes('hoe') ||
        n.includes('helmet') || n.includes('chestplate') || n.includes('leggings') || n.includes('boots') ||
        n.includes('apple') || n.includes('beef') || n.includes('bread') || n.includes('carrot')) {
      return false
    }
    if (ORE_DROP_KEYWORDS.some(k => n === k || (n.endsWith('_ore') && n.includes(k)))) return true
    const patterns = world.expandOrePatterns(companion.tpMineOres)
    if (patterns.has(n)) return true
    for (const pat of patterns) {
      const root = pat.replace(/^(deepslate_|nether_|lit_)/, '').replace(/_ore$/, '')
      if (root && (n === root || n === 'raw_' + root || n === root + '_ore')) return true
    }
    return false
  }

  function countMinedDrops () {
    let totalCount = 0
    let occupiedSlots = 0
    let junkTotalCount = 0
    const slots = []
    const junkSlots = []
    for (let slot = 0; slot <= 35; slot++) {
      const item = companion.inventory.get(slot)
      if (!item || !item.network_id) continue
      occupiedSlots += 1
      const name = resolveItemName(item)
      const count = item.count || 1
      if (isDeliverableOreItem(name)) {
        totalCount += count
        slots.push({ slot, item, name, count })
      } else if (isJunkItem(name)) {
        junkTotalCount += count
        junkSlots.push({ slot, item, name, count })
      }
    }
    return {
      totalCount,
      slots,
      occupiedSlots,
      freeSlots: Math.max(0, 36 - occupiedSlots),
      junkTotalCount,
      junkSlots
    }
  }

  function getInventorySnapshot () {
    const items = []
    for (let slot = 0; slot <= 35; slot++) {
      const it = companion.inventory.get(slot)
      if (!it || !it.network_id) continue
      const name = resolveItemName(it) || ('item_' + it.network_id)
      const count = Math.max(1, Number(it.count) || 1)
      items.push({
        slot,
        name,
        count,
        isArmor: armorRank(it) > 0,
        isWeapon: weaponScore(it) > 0,
        isPickaxe: pickaxeScore(it) > 0,
        isOre: isDeliverableOreItem(name)
      })
    }
    const ARMOR_LABELS = ['Casco', 'Pechera', 'Pantalon', 'Botas']
    const armor = []
    for (let slot = 0; slot <= 3; slot++) {
      const it = companion.armorInventory.get(slot)
      if (!it || !it.network_id) continue
      const name = resolveItemName(it) || ('item_' + it.network_id)
      armor.push({
        slot,
        label: ARMOR_LABELS[slot] || ('Slot ' + slot),
        name,
        count: Math.max(1, Number(it.count) || 1)
      })
    }
    return { items, armor }
  }

  function dropSlotItem (slot) {
    if (!client || client._closed || !companion.botRuntimeId) return false
    const item = companion.inventory.get(slot)
    if (!item || !item.network_id) return false
    const count = Math.max(1, Math.min(64, item.count || 1))

    if (slot <= 8) {
      try {
        companion.selectedSlot = slot
        companion.weaponSlot = null
        companion.pickaxeSlot = null
        client.queue('mob_equipment', {
          runtime_entity_id: BigInt(companion.botRuntimeId),
          item: toWireItem(item),
          slot,
          selected_slot: slot,
          window_id: 'inventory'
        })
      } catch (e) {}
    }

    if (companion.serverAuthInventory) {
      const sendDrop = () => {
        if (!client || client._closed || !companion.botRuntimeId) return
        const freshItem = companion.inventory.get(slot)
        if (!freshItem || !freshItem.network_id) return
        const freshCount = Math.max(1, Math.min(64, freshItem.count || 1))
        const reqId = companion.nextItemRequestId
        companion.nextItemRequestId -= 2
        const strat = companion.armorStrategy || 0
        const useSplit = strat === 1 || strat === 3
        const srcSlotType = useSplit ? { container_id: slot <= 8 ? 'hotbar' : 'inventory' } : { container_id: 'hotbar_and_inventory' }
        const srcSlot = (useSplit && slot > 8) ? (slot - 9) : slot
        companion.pendingStackRequests.set(reqId, { kind: 'drop', slot, item: freshItem, ts: Date.now() })
        client.queue('item_stack_request', {
          requests: [{
            request_id: reqId,
            actions: [{
              type_id: 'drop',
              legacy_type_id: 3,
              count: freshCount,
              source: { slot_type: srcSlotType, slot: srcSlot, stack_id: freshItem.stack_id || 0 },
              randomly: false
            }],
            custom_names: [],
            cause: 'chat_public'
          }]
        })
      }
      try {
        if (!companion.inventoryOpen) {
          client.queue('interact', {
            action_id: 'open_inventory',
            target_entity_id: BigInt(companion.botRuntimeId),
            has_position: false,
            position: undefined
          })
          setTimeout(sendDrop, 140)
        } else {
          sendDrop()
        }
        return true
      } catch (e) {
        return false
      }
    }

    try {
      const wireDrop = toWireItem(item)
      const wireEmpty = toWireItem(null)
      client.queue('inventory_transaction', {
        transaction: {
          legacy: { legacy_request_id: 0 },
          transaction_type: 'normal',
          actions: [
            { source_type: 'world_interaction', window_id: undefined, flags: 0, slot: 0, old_item: wireEmpty, new_item: wireDrop },
            { source_type: 'container', window_id: 0, flags: undefined, slot, old_item: wireDrop, new_item: wireEmpty }
          ],
          transaction_data: undefined
        }
      })
      client.queue('player_action', {
        runtime_entity_id: BigInt(companion.botRuntimeId),
        action: 'drop_item',
        position: { x: 0, y: 0, z: 0 },
        result_position: { x: 0, y: 0, z: 0 },
        face: 0
      })
      return true
    } catch (e) {
      return false
    }
  }

  function faceFromPosToBlock (pos, bx, by, bz) {
    const dx = (pos.x) - (bx + 0.5)
    const dy = (pos.y + EYE_HEIGHT) - (by + 0.5)
    const dz = (pos.z) - (bz + 0.5)
    const ax = Math.abs(dx)
    const ay = Math.abs(dy)
    const az = Math.abs(dz)
    if (ay >= ax && ay >= az) return dy >= 0 ? 1 : 0
    if (ax >= az) return dx >= 0 ? 5 : 4
    return dz >= 0 ? 3 : 2
  }

  function computeBreakDurationMs (blockName, pickItem) {
    const n = String(blockName || '').toLowerCase()
    let baseMs = 650
    if (n.includes('ancient_debris')) baseMs = 2600
    else if (n.includes('obsidian')) baseMs = 5000
    else if (n.includes('deepslate_') && n.includes('_ore')) baseMs = 1250
    else if (n.includes('deepslate')) baseMs = 900
    else if (n.includes('_ore')) baseMs = 880
    else if (n.includes('stone') || n.includes('granite') || n.includes('diorite') || n.includes('andesite') || n.includes('tuff')) baseMs = 520
    else if (n.includes('log') || n.includes('wood') || n.includes('planks')) baseMs = 1000
    else if (n.includes('leaves')) baseMs = 260
    else if (n.includes('grass_block') || n.includes('mycelium') || n.includes('podzol') || n.includes('mud')) baseMs = 620
    else if (n.includes('dirt') || n.includes('gravel') || n.includes('sand') || n.includes('netherrack')) baseMs = 480

    const pName = pickItem ? resolveItemName(pickItem).toLowerCase() : ''
    const hasPick = pName.includes('pickaxe')
    if (!hasPick) {
      if (n.includes('ancient_debris') || n.includes('obsidian')) return 15000
      if (n.includes('deepslate') || n.includes('_ore')) return 12000
      if (n.includes('stone') || n.includes('granite') || n.includes('diorite') || n.includes('andesite') || n.includes('tuff')) return 7500
    }
    let mult = 1.6
    if (pName.includes('netherite_pickaxe')) mult = 0.62
    else if (pName.includes('diamond_pickaxe')) mult = 0.72
    else if (pName.includes('iron_pickaxe')) mult = 0.92
    else if (pName.includes('stone_pickaxe')) mult = 1.25
    else if (pName.includes('golden_pickaxe')) mult = 0.75

    let hasEff5 = false
    if (pickItem) {
      for (const e of getItemEnchantments(pickItem)) {
        if (e.id === 15) {
          if (e.lvl >= 5) hasEff5 = true
          mult *= Math.max(0.28, 1 / (1 + 0.30 * e.lvl))
        }
      }
    }
    return Math.max(hasEff5 ? 220 : 300, Math.round(baseMs * mult))
  }

  function isBreakableTunnelBlock (info) {
    if (!info || !info.solid) return false
    const n = String(info.name || '').toLowerCase()
    if (
      n.includes('bedrock') || n.includes('barrier') || n.includes('portal') ||
      n.includes('obsidian') || n.includes('chest') || n.includes('spawner') ||
      n.includes('lava') || n.includes('fire') || n.includes('reinforced_deepslate')
    ) return false
    return true
  }

  function abortBreakJob () {
    const job = companion.tpMineBreakJob
    if (!job || !client || client._closed || !companion.botRuntimeId) {
      companion.tpMineBreakJob = null
      return
    }
    const coords = { x: job.x, y: job.y, z: job.z }
    try {
      client.queue('player_action', {
        runtime_entity_id: BigInt(companion.botRuntimeId),
        action: 'abort_break',
        position: coords,
        result_position: coords,
        face: job.face
      })
      companion.tpMinePendingBlocks.push({ action: 'abort_break', position: coords, face: job.face })
    } catch (e) {}
    companion.tpMineBreakJob = null
  }

  function isExactHazardBlock (info) {
    if (!info || !info.name) return false
    const n = String(info.name).toLowerCase()
    return n.includes('lava') || n.includes('fire') || n.includes('magma') || n.includes('cactus') || n.includes('wither_rose')
  }

  // Retorna 'breaking' | 'done' | 'protected' | 'abort'
  function tickBlockBreak (targetBlock, isOre, opts = {}) {
    if (!client || client._closed || !companion.botRuntimeId || !companion.feetPos) return 'abort'
    const pos = companion.feetPos
    const bx = Math.floor(targetBlock.x)
    const by = Math.floor(targetBlock.y)
    const bz = Math.floor(targetBlock.z)
    const reachDist = Math.hypot((bx + 0.5) - pos.x, (by + 0.5) - (pos.y + EYE_HEIGHT), (bz + 0.5) - pos.z)
    if (reachDist > 5.3) {
      companion.tpMineBreakJob = null
      abortBreakJob()
      return 'abort'
    }
    const info = world.getBlockInfo(bx, by, bz)
    const hazardHit = opts.suffocating
      ? isExactHazardBlock(info)
      : (opts.allowNearHazard ? world.isHazardAt(bx, by, bz) : world.isHazardAround(bx, by, bz))
    const blockKey = bx + ',' + by + ',' + bz
    if (!info || !info.solid || hazardHit) {
      const wasDone = !info || !info.solid
      if (wasDone) companion.tpMineBreakAttempts.delete(blockKey)
      companion.tpMineBreakJob = null
      if (!wasDone) abortBreakJob()
      return wasDone ? 'done' : 'abort'
    }

    const prevSlot = companion.selectedSlot
    const pick = autoSelectPickaxe()
    const switchedSlot = !!(pick && pick.slot != null && prevSlot !== pick.slot)
    const now = Date.now()
    const face = faceFromPosToBlock(pos, bx, by, bz)
    const coords = { x: bx, y: by, z: bz }

    companion.lookTarget = { x: bx + 0.5, y: by + 0.5, z: bz + 0.5, eyeOffset: 0 }
    const ldxLook = (bx + 0.5) - pos.x
    const ldyLook = (by + 0.5) - (pos.y + EYE_HEIGHT)
    const ldzLook = (bz + 0.5) - pos.z
    const lHoriz = Math.hypot(ldxLook, ldzLook)
    if (lHoriz > 0.02 || Math.abs(ldyLook) > 0.02) {
      companion.botYaw = Math.atan2(-ldxLook, ldzLook) * 180 / Math.PI
      companion.botPitch = Math.atan2(-ldyLook, Math.max(0.05, lHoriz)) * 180 / Math.PI
    }

    let job = companion.tpMineBreakJob
    const curPickSlot = pick && pick.slot != null ? pick.slot : (companion.selectedSlot || 0)
    const curDur = computeBreakDurationMs(info.name, pick && pick.item)
    if (job && job.x === bx && job.y === by && job.z === bz && !job.sentBreak) {
      if (curDur < job.durationMs) job.durationMs = curDur
      if (job.pickSlot !== curPickSlot) {
        job.pickSlot = curPickSlot
        job.durationMs = curDur
        job.reSyncStart = true
      }
    }
    if (!job || job.x !== bx || job.y !== by || job.z !== bz) {
      if (job) abortBreakJob()
      job = {
        x: bx, y: by, z: bz,
        name: info.name,
        stateId: info.stateId || targetBlock.stateId || 0,
        face,
        pickSlot: curPickSlot,
        startedAt: switchedSlot ? (now + 50) : now,
        reSyncStart: switchedSlot,
        durationMs: curDur,
        lastCrackAt: now,
        sentBreak: false,
        sentRetryBreak: false,
        sentSecondRetry: false,
        didFallbackRetry: false,
        sentBreakAt: 0,
        verifyUntil: 0,
        isOre: !!isOre
      }
      companion.tpMineBreakJob = job
      companion.tpMinePendingBlocks.push(
        { action: 'start_break', position: coords, face },
        companion.serverAuthBlockBreaking
          ? { action: 'continue_break', position: coords, face }
          : { action: 'crack_break', position: coords, face }
      )
      setImmediate(() => {
        if (!client || client._closed || !companion.botRuntimeId) return
        try {
          client.queue('player_action', {
            runtime_entity_id: BigInt(companion.botRuntimeId),
            action: 'start_break',
            position: coords,
            result_position: coords,
            face
          })
          client.queue('player_action', {
            runtime_entity_id: BigInt(companion.botRuntimeId),
            action: 'crack_break',
            position: coords,
            result_position: coords,
            face
          })
          client.queue('animate', {
            action_id: 'swing_arm',
            runtime_entity_id: BigInt(companion.botRuntimeId),
            data: 0,
            has_swing_source: false,
            hand: 0
          })
        } catch (e) {}
      })
      return 'breaking'
    }

    if (job.reSyncStart && now >= job.startedAt) {
      job.reSyncStart = false
      companion.tpMinePendingBlocks.push({ action: 'start_break', position: coords, face: job.face })
      try {
        client.queue('player_action', {
          runtime_entity_id: BigInt(companion.botRuntimeId),
          action: 'start_break',
          position: coords,
          result_position: coords,
          face: job.face
        })
      } catch (e) {}
    }

    const sendStopAndBreak = (forceFallbackBreak = false) => {
      const slot = pick && pick.slot != null ? pick.slot : (companion.selectedSlot || 0)
      const held = toWireItem((pick && pick.item) || companion.inventory.get(slot))
      try {
        if (companion.serverAuthBlockBreaking) {
          companion.tpMinePendingBlocks.push({ action: 'predict_break', position: coords, face: job.face })
        }
        companion.tpMineCooldownUntil = now + 120
        setImmediate(() => {
          if (!client || client._closed || !companion.botRuntimeId) return
          try {
            client.queue('player_action', {
              runtime_entity_id: BigInt(companion.botRuntimeId),
              action: 'stop_break',
              position: coords,
              result_position: coords,
              face: job.face
            })
            if (!companion.serverAuthBlockBreaking || forceFallbackBreak) {
              client.queue('inventory_transaction', {
                transaction: {
                  legacy: { legacy_request_id: 0 },
                  transaction_type: 'item_use',
                  actions: [],
                  transaction_data: {
                    action_type: 'break_block',
                    trigger_type: 'player_input',
                    block_position: coords,
                    face: job.face,
                    hotbar_slot: slot,
                    hand: 'main_hand',
                    held_item: held,
                    player_pos: { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z },
                    click_pos: { x: 0.5, y: 0.5, z: 0.5 },
                    block_runtime_id: job.stateId || 0,
                    client_prediction: 'success',
                    client_cooldown_state: 'off'
                  }
                }
              })
            }
          } catch (e) {}
        })
      } catch (e) {}
    }

    if (job.sentBreak) {
      if (!job.sentRetryBreak && now - (job.sentBreakAt || 0) >= 300) {
        job.sentRetryBreak = true
        sendStopAndBreak(true)
      } else if (!job.sentSecondRetry && now - (job.sentBreakAt || 0) >= 700) {
        job.sentSecondRetry = true
        sendStopAndBreak(true)
      }
      if (now >= job.verifyUntil) {
        if (opts.suffocating && !job.didFallbackRetry) {
          job.didFallbackRetry = true
          job.startedAt = now
          job.lastCrackAt = now
          job.sentBreak = false
          job.sentRetryBreak = false
          job.sentSecondRetry = false
          job.sentBreakAt = 0
          job.verifyUntil = 0
          job.durationMs = Math.max(300, Math.round((job.durationMs || 600) * 0.85))
          companion.tpMinePendingBlocks.push(
            { action: 'start_break', position: coords, face: job.face },
            companion.serverAuthBlockBreaking
              ? { action: 'continue_break', position: coords, face: job.face }
              : { action: 'crack_break', position: coords, face: job.face }
          )
          try {
            client.queue('player_action', {
              runtime_entity_id: BigInt(companion.botRuntimeId),
              action: 'start_break',
              position: coords,
              result_position: coords,
              face: job.face
            })
          } catch (e) {}
          return 'breaking'
        }
        const attempts = (companion.tpMineBreakAttempts.get(blockKey) || 0) + 1
        companion.tpMineBreakAttempts.set(blockKey, attempts)
        companion.tpMineBreakJob = null
        return 'protected'
      }
      return 'breaking'
    }

    const stallLimitMs = Math.max(3200, (job.durationMs || 800) * 2.4 + 1200)
    if (now - job.startedAt > stallLimitMs) {
      const attempts = (companion.tpMineBreakAttempts.get(blockKey) || 0) + 1
      companion.tpMineBreakAttempts.set(blockKey, attempts)
      abortBreakJob()
      if (attempts >= 2) {
        companion.tpMineSkipUntil.set(blockKey, now + (opts.suffocating ? 10000 : 25000))
      }
      return 'abort'
    }

    if (now - job.lastCrackAt >= 48) {
      job.lastCrackAt = now
      try {
        companion.tpMinePendingBlocks.push(
          companion.serverAuthBlockBreaking
            ? { action: 'continue_break', position: coords, face: job.face }
            : { action: 'crack_break', position: coords, face: job.face }
        )
        client.queue('player_action', {
          runtime_entity_id: BigInt(companion.botRuntimeId),
          action: 'crack_break',
          position: coords,
          result_position: coords,
          face: job.face
        })
        client.queue('animate', {
          action_id: 'swing_arm',
          runtime_entity_id: BigInt(companion.botRuntimeId),
          data: 0,
          has_swing_source: false,
          hand: 0
        })
      } catch (e) {}
    }

    if (now >= job.startedAt + job.durationMs) {
      sendStopAndBreak(false)
      job.sentBreak = true
      job.sentBreakAt = now
      job.verifyUntil = now + (opts.suffocating
        ? Math.max(2400, Math.min(4500, Math.round((job.durationMs || 800) * 0.75 + 1800)))
        : 1200)
      return 'breaking'
    }
    return 'breaking'
  }

  function findObstructingBlockToward (pos, dest, skipKeys = null, forceDescend = false) {
    const dx = dest.x - pos.x
    const dy = dest.y - pos.y
    const dz = dest.z - pos.z
    const distXZ = Math.hypot(dx, dz)
    const myBx = Math.floor(pos.x)
    const myBy = Math.floor(pos.y)
    const myBz = Math.floor(pos.z)
    let protectedFallback = null

    const wantDigUnder = (dy < -1.4 && (distXZ < 2.6 || forceDescend || (companion.stallMs > 400 && dy < -2.5)))
    if (dy > 0.9 && distXZ > 0.35) {
      const headClear = world.getBlockInfo(pos.x, pos.y + 2.05, pos.z)
      if (headClear && headClear.solid) {
        const hk = headClear.x + ',' + headClear.y + ',' + headClear.z
        if ((!skipKeys || !skipKeys.has(hk)) && isBreakableTunnelBlock(headClear) && !world.isHazardAround(headClear.x, headClear.y, headClear.z)) {
          return headClear
        }
      }
    }
    if (distXZ > 0.25 && (!wantDigUnder || distXZ >= 2.6)) {
      const ux = dx / distXZ
      const uz = dz / distXZ
      const passNear = world.isPassableColumn(pos.x + ux * 0.45, pos.y, pos.z + uz * 0.45)
      const passMid = distXZ < 1.1 || world.isPassableColumn(pos.x + ux * 0.85, pos.y, pos.z + uz * 0.85)
      if (!passNear || !passMid) {
        const fracY = pos.y - Math.floor(pos.y)
        const footCheckY = fracY >= 0.35 ? (pos.y + 0.55) : pos.y
        const yChecks = dy > 0.9
          ? [pos.y + 2, pos.y + 1]
          : [pos.y + 1, footCheckY]
        const stepDList = passNear ? [0.85] : [0.45, 0.85]
        const corners = [[0, 0], [-0.28, -0.28], [0.28, -0.28], [-0.28, 0.28], [0.28, 0.28]]
        for (const stepD of stepDList) {
          const px = pos.x + ux * stepD
          const pz = pos.z + uz * stepD
          for (const [cxOff, czOff] of corners) {
            for (const py of yChecks) {
              const b = world.getBlockInfo(px + cxOff, py, pz + czOff)
              if (!b || !b.solid) continue
              if (b.x === myBx && b.z === myBz && b.y <= myBy) continue
              const k = b.x + ',' + b.y + ',' + b.z
              if (skipKeys && skipKeys.has(k)) {
                if (!protectedFallback) protectedFallback = { ...b, blockedProtected: true }
                continue
              }
              if (isBreakableTunnelBlock(b) && !world.isHazardAround(b.x, b.y, b.z)) return b
              if (!protectedFallback) protectedFallback = { ...b, blockedProtected: true }
            }
          }
        }
      }
    }

    if (wantDigUnder) {
      let safeUnder = world.hasSafeGroundWithin(pos.x, pos.y - 1, pos.z, 5) !== false
      if (safeUnder) {
        for (let d = 1; d <= 5; d++) {
          const below = world.getBlockInfo(pos.x, pos.y - d, pos.z)
          if (below && world.isHazardAt(pos.x, pos.y - d, pos.z)) { safeUnder = false; break }
        }
      }
      if (safeUnder) {
        for (const [ox, oz] of [[0, 0], [-0.28, -0.28], [0.28, -0.28], [-0.28, 0.28], [0.28, 0.28]]) {
          const under = world.getBlockInfo(pos.x + ox, pos.y - 1, pos.z + oz)
          if (!under || !under.solid) continue
          const k = under.x + ',' + under.y + ',' + under.z
          if (skipKeys && skipKeys.has(k)) {
            if (!protectedFallback) protectedFallback = { ...under, blockedProtected: true }
            continue
          }
          if (isBreakableTunnelBlock(under) && !world.isHazardAround(under.x, under.y, under.z)) return under
        }
      }
    }
    return protectedFallback
  }

  function findDirectObstructionBetween (eyePos, targetCenter, skipKeys = null, ignorePos = null) {
    if (!eyePos || !targetCenter || !world.isReady) return null
    const dx = targetCenter.x - eyePos.x
    const dy = targetCenter.y - eyePos.y
    const dz = targetCenter.z - eyePos.z
    const dist = Math.hypot(dx, dy, dz)
    if (dist <= 0.35) return null
    const ux = dx / dist
    const uy = dy / dist
    const uz = dz / dist
    let protectedFallback = null
    for (let d = 0.22; d <= dist - 0.15; d += 0.22) {
      const sx = eyePos.x + ux * d
      const sy = eyePos.y + uy * d
      const sz = eyePos.z + uz * d
      const b = world.getBlockInfo(sx, sy, sz)
      if (!b || !b.solid) continue
      if (ignorePos && b.x === ignorePos.x && b.y === ignorePos.y && b.z === ignorePos.z) continue
      const k = b.x + ',' + b.y + ',' + b.z
      if (skipKeys && skipKeys.has(k)) {
        if (!protectedFallback) protectedFallback = { ...b, blockedProtected: true }
        continue
      }
      if (isBreakableTunnelBlock(b) && !world.isHazardAround(b.x, b.y, b.z)) return b
      if (!protectedFallback) protectedFallback = { ...b, blockedProtected: true }
    }
    return protectedFallback
  }

  function findSuffocatingBlock (pos, skipKeys = null, includeAllSolid = false) {
    if (!pos) return null
    const coreOffsets = [
      [0, 0],
      [-0.12, -0.12], [0.12, -0.12], [-0.12, 0.12], [0.12, 0.12]
    ]
    const edgeOffsets = [
      [-0.27, -0.27], [0.27, -0.27], [-0.27, 0.27], [0.27, 0.27],
      [0.27, 0], [-0.27, 0], [0, 0.27], [0, -0.27]
    ]
    const yLevels = [pos.y + 1.62, pos.y + 1.74, pos.y + 1.30, pos.y + 0.90, pos.y + 0.20]
    let unbreakableHit = null
    const centerPassable = world.isPassableColumn(Math.floor(pos.x) + 0.5, pos.y, Math.floor(pos.z) + 0.5)

    for (const isEdgePass of [false, true]) {
      const offsets = isEdgePass ? edgeOffsets : coreOffsets
      for (const py of yLevels) {
        for (const [ox, oz] of offsets) {
          const b = world.getBlockInfo(pos.x + ox, py, pos.z + oz)
          if (!b || !b.solid) continue
          const k = b.x + ',' + b.y + ',' + b.z
          const skipped = !!(skipKeys && skipKeys.has(k))
          if (!skipped && isBreakableTunnelBlock(b) && !isExactHazardBlock(b)) {
            return { ...b, isEdgeClip: isEdgePass && centerPassable }
          }
          if (!unbreakableHit) unbreakableHit = { ...b, isProtectedOrHard: true }
        }
      }
    }

    if (unbreakableHit) {
      const fx = Math.floor(pos.x)
      const fy = Math.floor(pos.y)
      const fz = Math.floor(pos.z)
      const escapeNeighbors = [
        [0, 2, 0],
        [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
        [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]
      ]
      for (const [dx, dy, dz] of escapeNeighbors) {
        const nb = world.getBlockInfo(fx + dx, fy + dy, fz + dz)
        if (!nb || !nb.solid) continue
        const k = nb.x + ',' + nb.y + ',' + nb.z
        if (skipKeys && skipKeys.has(k)) continue
        if (isBreakableTunnelBlock(nb) && !isExactHazardBlock(nb)) return nb
      }
    }
    return includeAllSolid ? unbreakableHit : null
  }

  function isDirectStepClear (fromPos, toPos) {
    if (!fromPos || !toPos || !world.isReady) return false
    const dx = toPos.x - fromPos.x
    const dy = toPos.y - fromPos.y
    const dz = toPos.z - fromPos.z
    const dist = Math.hypot(dx, dy, dz)
    if (dist <= 0.25) return true
    const maxCheck = Math.min(dist, 1.7)
    for (const d of [0.55, 1.1, maxCheck]) {
      const t = Math.min(1, d / dist)
      const sx = fromPos.x + dx * t
      const sy = fromPos.y + dy * t
      const sz = fromPos.z + dz * t
      if (!world.isPassableColumn(sx, sy, sz) || world.isHazardAt(sx, sy, sz)) return false
    }
    return true
  }

  function handleProtectedBlock (bx, by, bz, wasTarget, blockName = '', opts = {}) {
    const now = Date.now()
    const key = Math.floor(bx) + ',' + Math.floor(by) + ',' + Math.floor(bz)
    const skipMs = opts.suffocating ? 10000 : 90000
    companion.tpMineSkipUntil.set(key, now + skipMs)
    squadProtectedBlocks.set(key, now + skipMs)
    companion.tpMineProtectedHits = (companion.tpMineProtectedHits || 0) + 1
    addLog('info', 'TP-Mine: Bloque protegido ' + (blockName || key) + ' (' + companion.tpMineProtectedHits + '/3)')
    if (wasTarget) {
      releaseMyOreClaims()
      companion.tpMineTarget = null
      companion.tpMineStandTarget = null
      companion.walkTarget = null
    }
    const pos = companion.feetPos
    const trappedHit = (pos && world.isReady) ? findSuffocatingBlock(pos, null, true) : null
    const positionIsClear = !!(pos && world.isReady && !trappedHit && world.isPassableColumn(pos.x, pos.y + 0.1, pos.z))
    const safeExit = (pos && world.isReady && !positionIsClear
      ? (world.findNearestOpenPocket(pos, 4) || world.findSafeStandPosNearBlock(bx, by, bz, pos) || companion.tpMineLastSafePos)
      : null)
    const allowDirectExit = canUseTpMineDirect(now) && !(!companion.disabler && now < (companion.tpMineForceDigUntil || 0))
    if (safeExit && pos && !positionIsClear) {
      companion.tpMineTpCooldownUntil = 0
      companion.walkTarget = {
        x: safeExit.x,
        y: safeExit.y,
        z: safeExit.z,
        tpMine: true,
        tpMineDirect: allowDirectExit,
        tpMineHold: true
      }
      companion.tpMineState = 'moving'
      state.lastAction = 'TP-Mine: Bloque protegido; saliendo a posicion segura'
      addLog('info', 'TP-Mine: Saliendo de bloque protegido para evitar asfixia')
    }
    if (companion.tpMineProtectedHits >= 3 && companion.feetPos && !opts.suffocating) {
      const origin = companion.tpMineSpawnPos || pos
      let ang = Math.atan2(pos.z - origin.z, pos.x - origin.x)
      if (Math.hypot(pos.x - origin.x, pos.z - origin.z) < 4) {
        ang = (slotIndexForAccount(account) * 1.9) + (Math.random() * 0.6 - 0.3)
      }
      const ex = pos.x + Math.cos(ang) * 55
      const ez = pos.z + Math.sin(ang) * 55
      const ey = world.findSafeSurfaceY(ex, pos.y, ez) ?? pos.y
      companion.tpMineTarget = null
      companion.tpMineStandTarget = null
      companion.tpMineExploreTarget = { x: ex, y: ey, z: ez }
      companion.tpMineExploreUntil = now + 14000
      companion.tpMineEscapingProtectionUntil = now + 14000
      companion.tpMineProtectedHits = 0
      companion.stallMs = 0
      companion.requestedSubchunks.clear()
      requestNearbySubchunks(client, true)
      addLog('info', 'TP-Mine: Zona protegida; alejandose ~55b del spawn para minar...')
    }
  }

  function tpMineTick () {
    if (companion.manualControl) return
    if (!client || client._closed || !['joined', 'teleporting'].includes(state.status) || !isInDestWorld()) return
    const pos = companion.feetPos
    if (!pos || !companion.spawned) return
    const now = Date.now()
    if (!companion.tpMineSpawnPos && state.phase === 'dest') {
      companion.tpMineSpawnPos = { x: pos.x, y: pos.y, z: pos.z }
    }

    if (now - companion.tpMineLastSubchunkAt > 1800) {
      companion.tpMineLastSubchunkAt = now
      requestNearbySubchunks(client, true)
    }

    if (!world.isReady) world.verifyAt(pos)

    for (const [k, exp] of companion.tpMineSkipUntil) {
      if (now >= exp) companion.tpMineSkipUntil.delete(k)
    }
    const preMergedSkipKeys = buildMergedSkipKeys()
    const canDirectTp = canUseTpMineDirect(now)

    const computePickupSpot = (tx, ty, tz, refPos) => {
      const bx = Math.floor(tx)
      const bz = Math.floor(tz)
      const baseY = Math.floor(ty)
      const oreAbove = world.getBlockInfo(bx, baseY + 1, bz)
      const oreBelow = world.getBlockInfo(bx, baseY - 1, bz)
      const oreAboveSolid = !!(oreAbove && oreAbove.solid)
      const oreBelowSolid = !!(oreBelow && oreBelow.solid)

      if (!world.isHazardAt(bx + 0.5, baseY - 1, bz + 0.5) && !world.isHazardAt(bx + 0.5, baseY, bz + 0.5)) {
        const holeFeetClear = !oreBelowSolid && world.isPassableColumn(bx + 0.5, baseY - 1, bz + 0.5)
        const holeFloorOk = world.hasFloorBelow(bx + 0.5, baseY - 1, bz + 0.5) === true ||
          world.hasSafeGroundWithin(bx + 0.5, baseY - 1, bz + 0.5, 1.5) === true
        if (holeFeetClear && holeFloorOk) {
          return { x: bx + 0.5, y: baseY - 1, z: bz + 0.5, bx, by: baseY - 1, bz, oreX: bx, oreY: baseY, oreZ: bz, headInHole: true }
        }
      }

      if (!oreAboveSolid &&
        !world.isHazardAt(bx + 0.5, baseY, bz + 0.5) &&
        !world.isHazardAt(bx + 0.5, baseY + 1, bz + 0.5) &&
        world.isPassableColumn(bx + 0.5, baseY, bz + 0.5) &&
        (world.hasFloorBelow(bx + 0.5, baseY, bz + 0.5) === true || world.hasSafeGroundWithin(bx + 0.5, baseY, bz + 0.5, 1.5) === true)) {
        return { x: bx + 0.5, y: baseY, z: bz + 0.5, bx, by: baseY, bz, oreX: bx, oreY: baseY, oreZ: bz, headInHole: false }
      }

      if (oreBelowSolid &&
        isBreakableTunnelBlock(oreBelow) &&
        !world.isHazardAt(bx + 0.5, baseY - 1, bz + 0.5) &&
        !world.isHazardAround(bx, baseY - 1, bz) &&
        world.hasFloorBelow(bx + 0.5, baseY - 1, bz + 0.5) === true) {
        return {
          x: bx + 0.5, y: baseY - 1, z: bz + 0.5, bx, by: baseY - 1, bz,
          oreX: bx, oreY: baseY, oreZ: bz, headInHole: true,
          clearBeforePickup: { x: bx, y: baseY - 1, z: bz }
        }
      }

      if (oreAboveSolid &&
        isBreakableTunnelBlock(oreAbove) &&
        !world.isHazardAt(bx + 0.5, baseY + 1, bz + 0.5) &&
        !world.isHazardAround(bx, baseY + 1, bz) &&
        world.hasFloorBelow(bx + 0.5, baseY, bz + 0.5) === true) {
        return {
          x: bx + 0.5, y: baseY, z: bz + 0.5, bx, by: baseY, bz,
          oreX: bx, oreY: baseY, oreZ: bz, headInHole: false,
          clearBeforePickup: { x: bx, y: baseY + 1, z: bz }
        }
      }

      for (const dy of [-2, -3]) {
        const py = baseY + dy
        if (world.isHazardAt(bx + 0.5, py, bz + 0.5)) continue
        if (world.isPassableColumn(bx + 0.5, py, bz + 0.5) && world.hasFloorBelow(bx + 0.5, py, bz + 0.5) === true) {
          return { x: bx + 0.5, y: py, z: bz + 0.5, bx, by: py, bz, oreX: bx, oreY: baseY, oreZ: bz }
        }
      }
      const nearSafe = world.findSafeStandPosNearBlock(bx, baseY, bz, refPos)
      if (nearSafe) {
        return { x: nearSafe.x, y: nearSafe.y, z: nearSafe.z, bx: Math.floor(nearSafe.x), by: Math.floor(nearSafe.y), bz: Math.floor(nearSafe.z), oreX: bx, oreY: baseY, oreZ: bz }
      }
      if (refPos) {
        return { x: refPos.x, y: refPos.y, z: refPos.z, bx: Math.floor(refPos.x), by: Math.floor(refPos.y), bz: Math.floor(refPos.z), oreX: bx, oreY: baseY, oreZ: bz }
      }
      return { x: bx + 0.5, y: baseY, z: bz + 0.5, bx, by: baseY, bz, oreX: bx, oreY: baseY, oreZ: bz }
    }

    const queuePickupSpot = (tx, ty, tz, refPos) => {
      const spot = computePickupSpot(tx, ty, tz, refPos)
      const dup = companion.tpMinePickupQueue.some(q => q.bx === spot.bx && q.by === spot.by && q.bz === spot.bz)
      if (!dup) companion.tpMinePickupQueue.push(spot)
      companion.tpMineLastPickupPos = spot
      companion.tpMinePickupUntil = now + (spot.clearBeforePickup ? 3800 : 2200)
    }

    const findNextVeinOre = (fromPos, originOre, patterns, skipKeys) => {
      if (!originOre) return null
      let best = null
      let bestDist = Infinity
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          for (let dz = -2; dz <= 2; dz++) {
            if (dx === 0 && dy === 0 && dz === 0) continue
            const nx = originOre.x + dx
            const ny = originOre.y + dy
            const nz = originOre.z + dz
            const key = nx + ',' + ny + ',' + nz
            if (skipKeys && skipKeys.has(key)) continue
            const claimed = squadClaimedOres.get(key)
            if (claimed && claimed.account !== account && now < claimed.until) continue
            const info = world.getBlockInfo(nx, ny, nz)
            if (!info || !info.solid || !patterns.has(info.name)) continue
            if (world.isHazardAround(nx, ny, nz)) continue
            const dFromOrigin = Math.hypot(dx, dy, dz)
            const dFromBot = Math.hypot((nx + 0.5) - fromPos.x, (ny + 0.5) - (fromPos.y + EYE_HEIGHT), (nz + 0.5) - fromPos.z)
            if (dFromOrigin > 2.6 || dFromBot > 4.2) continue
            if (dFromBot < bestDist) {
              bestDist = dFromBot
              best = { key, x: nx, y: ny, z: nz, name: info.name, stateId: info.stateId || 0, dist: dFromBot }
            }
          }
        }
      }
      return best
    }

    // 0. Prioridad maxima GLOBAL (incluso con tpMine desactivado, combate o entrega): anti-asfixia incondicional
    const runAntiSuffocation = () => {
      const rawSolidHit = world.isReady ? findSuffocatingBlock(pos, preMergedSkipKeys, true) : null
      if (!rawSolidHit) {
        companion.tpMineSolidSince = 0
        if (companion.isSuffocatingNow) {
          companion.isSuffocatingNow = false
          if (!companion.tpMine && companion.walkTarget && companion.walkTarget.tpMineHold) {
            companion.walkTarget = null
          }
        }
        if (world.isReady && world.isPassableColumn(pos.x, pos.y + 0.1, pos.z) &&
          world.hasFloorBelow(pos.x, pos.y, pos.z) === true && !world.isHazardAround(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))) {
          companion.tpMineLastSafePos = { x: pos.x, y: pos.y, z: pos.z }
        }
        return false
      }

      companion.isSuffocatingNow = true
      if (!companion.tpMineSolidSince) companion.tpMineSolidSince = now
      if (companion.eatingUntil && now < companion.eatingUntil) finishEating(true)

      const curTargetPre = companion.tpMineTarget
      const solidAge = now - companion.tpMineSolidSince
      if (rawSolidHit.isEdgeClip && solidAge < 350 && (!companion.tpMineLastSetbackAt || now - companion.tpMineLastSetbackAt > 600)) {
        const cellCx = Math.floor(pos.x) + 0.5
        const cellCz = Math.floor(pos.z) + 0.5
        companion.walkTarget = { x: cellCx, y: pos.y, z: cellCz, tpMine: true, tpMineHold: true }
        companion.tpMineState = 'suffocating'
        state.lastAction = 'Anti-Asfixia: Centrando columna libre'
        return true
      }

      const nearPocket = world.findNearestOpenPocket(pos, 3)
      const hopLimit = Math.max(1.5, Number(companion.tpMineTpHop) || 3)
      const forcedDigActive = !companion.disabler && now < (companion.tpMineForceDigUntil || 0)
      const canEscapeTp = canDirectTp &&
        !forcedDigActive &&
        now >= (companion.tpMineEscapeRetryCooldownUntil || 0) &&
        (now - (companion.tpMineLastEscapeAt || 0) >= 1800)

      if (nearPocket && nearPocket.dist <= 2.4 && isDirectStepClear(pos, nearPocket) &&
        (!companion.tpMineBreakJob || rawSolidHit.isProtectedOrHard)) {
        companion.walkTarget = {
          x: nearPocket.x,
          y: nearPocket.y,
          z: nearPocket.z,
          tpMine: true,
          tpMineDirect: false,
          tpMineHold: true
        }
        companion.tpMineState = 'suffocating'
        state.lastAction = 'Anti-Asfixia: Saliendo a hueco abierto'
        return true
      }

      if ((rawSolidHit.isProtectedOrHard || solidAge >= 1800) &&
        nearPocket && canEscapeTp && nearPocket.dist <= hopLimit) {
        companion.tpMineLastEscapeAt = now
        companion.tpMineTpCooldownUntil = 0
        companion.walkTarget = {
          x: nearPocket.x,
          y: nearPocket.y,
          z: nearPocket.z,
          tpMine: true,
          tpMineDirect: true,
          tpMineCentering: true,
          tpMineHold: true
        }
        companion.tpMineState = 'suffocating'
        state.lastAction = 'Anti-Asfixia: Escape seguro (' + (rawSolidHit.name || 'bloque') + ')'
        addLog('info', 'Anti-Asfixia: Escape a hueco cercano (' + Math.round(nearPocket.x) + ',' + Math.round(nearPocket.y) + ',' + Math.round(nearPocket.z) + ')')
        return true
      }

      companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
      companion.tpMineState = 'suffocating'
      state.lastAction = 'Anti-Asfixia: Picando ' + (rawSolidHit.name || 'bloque')
      autoSelectPickaxe()
      const isTargetOre = !!(companion.tpMine && curTargetPre &&
        curTargetPre.x === rawSolidHit.x && curTargetPre.y === rawSolidHit.y && curTargetPre.z === rawSolidHit.z)
      const sufRes = tickBlockBreak(rawSolidHit, isTargetOre, { allowNearHazard: true, suffocating: true })
      if (sufRes === 'done') {
        companion.tpMineProtectedHits = 0
        companion.tpMineSolidSince = 0
        companion.stallMs = 0
        companion.isSuffocatingNow = false
        if (isTargetOre) {
          companion.tpMineMinedCount += 1
          queuePickupSpot(rawSolidHit.x, rawSolidHit.y, rawSolidHit.z, pos)
          companion.tpMineSkipUntil.set(curTargetPre.key, now + 6000)
          const patterns = world.expandOrePatterns(companion.tpMineOres)
          const nextVein = findNextVeinOre(pos, curTargetPre, patterns, buildMergedSkipKeys())
          if (nextVein) {
            companion.tpMineTarget = nextVein
            claimOreKey(nextVein.key)
          } else {
            releaseMyOreClaims()
            companion.tpMineTarget = null
            companion.tpMineStandTarget = null
          }
          addLog('info', 'Minado ' + rawSolidHit.name + ' (total sesion: ' + companion.tpMineMinedCount + ')')
        }
      } else if (sufRes === 'protected') {
        handleProtectedBlock(rawSolidHit.x, rawSolidHit.y, rawSolidHit.z, isTargetOre, rawSolidHit.name, { suffocating: true })
      }
      return true
    }

    if (runAntiSuffocation()) return

    if (companion.dropAllRequested) {
      abortBreakJob()
      const invNow = getInventorySnapshot().items.filter(it => !companion.dropAllSkipSlots.has(it.slot))
      if (invNow.length === 0) {
        companion.dropAllRequested = false
        companion.dropAllSkipSlots.clear()
        companion.dropSlotAttempts.clear()
        companion.walkTarget = null
        companion.tpMineState = companion.tpMine ? 'scanning' : 'idle'
        addLog('info', 'Inventario entregado a ' + (companion.master || 'amo'))
        state.lastAction = 'Inventario entregado a ' + (companion.master || 'amo')
        return
      }
      const nowDrop = Date.now()
      const masterRid = findMasterRuntimeId()
      const masterPos = masterRid ? companion.positions.get(masterRid) : null
      const masterAt = masterRid ? (companion.posAt.get(masterRid) || 0) : 0
      const hasFreshMaster = !!(masterPos && (nowDrop - masterAt) < 7000)

      if (!hasFreshMaster) {
        companion.walkTarget = null
        if (nowDrop < companion.masterOfflineUntil) {
          companion.dropAllRequested = false
          addLog('info', 'Inventario: Amo ' + (companion.master || '') + ' desconectado; entrega cancelada')
          state.lastAction = 'Amo desconectado'
          return
        }
        if (companion.master && nowDrop - companion.lastTpa > 12000) {
          tpa(companion.master)
          addLog('info', 'Inventario: /tpa a ' + companion.master + ' para soltar ' + invNow.length + ' stacks')
        }
        state.lastAction = 'Esperando /tpa con ' + (companion.master || 'amo') + ' (' + invNow.length + ' stacks)'
        return
      }

      const distMaster = Math.hypot(masterPos.x - pos.x, masterPos.y - pos.y, masterPos.z - pos.z)
      if (distMaster > 3.5) {
        const canDirectTpDrop = canUseTpMineDirect(nowDrop)
        companion.walkTarget = { x: masterPos.x, y: masterPos.y, z: masterPos.z, tpMine: true, tpMineDirect: canDirectTpDrop }
        companion.lookTarget = masterPos
        state.lastAction = 'Llevando inventario a ' + companion.master + ' (' + distMaster.toFixed(1) + 'b)'
        return
      }

      companion.walkTarget = null
      companion.lookTarget = { x: masterPos.x, y: masterPos.y + 0.4, z: masterPos.z, eyeOffset: 0 }
      state.lastAction = 'Soltando inventario a ' + companion.master + ' (' + invNow.length + ' stacks)'
      if (nowDrop - companion.dropAllLastAt >= 420) {
        companion.dropAllLastAt = nowDrop
        const first = invNow[0]
        if (first) {
          const prevTries = companion.dropSlotAttempts.get(first.slot) || 0
          if (prevTries >= 3) {
            companion.dropAllSkipSlots.add(first.slot)
            addLog('info', 'Slot ' + first.slot + ' (' + first.name + ') bloqueado por servidor; omitido')
          } else {
            companion.dropSlotAttempts.set(first.slot, prevTries + 1)
            if (dropSlotItem(first.slot)) {
              addLog('info', 'Soltando ' + first.count + 'x ' + first.name + ' a ' + companion.master)
            }
          }
        }
      }
      return
    }

    if (!companion.tpMine && !companion.tpMineDeliverRequested) {
      if (companion.tpMineState !== 'idle') {
        abortBreakJob()
        companion.tpMineTarget = null
        companion.tpMineState = 'idle'
      }
      return
    }

    // Si esta cazando jugador o yendo a un hallazgo manualmente, pausa TP-Mine para evitar conflictos
    if (companion.huntPlayer || companion.manualGoto) {
      if (companion.tpMineState !== 'idle') {
        abortBreakJob()
        releaseMyOreClaims()
        companion.tpMineTarget = null
        companion.tpMineState = 'idle'
      }
      return
    }

    companion.tpMineUnsupportedLogged = false

    const pickMineStandCell = (ox, oy, oz, fromPos, skipKeys) => {
      const bx = Math.floor(ox)
      const by = Math.floor(oy)
      const bz = Math.floor(oz)
      const ref = fromPos || { x: bx + 0.5, y: by, z: bz + 0.5 }
      const nearOpen = world.findSafeStandPosNearBlock(bx, by, bz, ref)
      if (nearOpen) {
        const nd = Math.hypot((bx + 0.5) - nearOpen.x, (by + 0.5) - (nearOpen.y + EYE_HEIGHT), (bz + 0.5) - nearOpen.z)
        if (nd <= 4.3 && world.hasLineOfSight({ x: nearOpen.x, y: nearOpen.y, z: nearOpen.z }, { x: bx + 0.5, y: by + 0.5, z: bz + 0.5 })) {
          return { x: nearOpen.x, y: nearOpen.y, z: nearOpen.z, bx: Math.floor(nearOpen.x), by: Math.floor(nearOpen.y), bz: Math.floor(nearOpen.z) }
        }
      }
      let hasAnyPickaxe = false
      for (const [si, it] of companion.inventory) {
        if (si <= 35 && it && it.network_id && pickaxeScore(it) > 0) { hasAnyPickaxe = true; break }
      }
      const offsets = [
        [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0],
        [0, -1, 1], [0, -1, -1], [1, -1, 0], [-1, -1, 0],
        [0, 1, 0], [0, -2, 0]
      ]
      let best = null
      let bestScore = Infinity
      for (const [dx, dy, dz] of offsets) {
        const sx = bx + dx
        const sy = by + dy
        const sz = bz + dz
        const fKey = sx + ',' + sy + ',' + sz
        const hKey = sx + ',' + (sy + 1) + ',' + sz
        if (skipKeys && (skipKeys.has(fKey) || skipKeys.has(hKey))) continue
        if (world.isHazardAt(sx + 0.5, sy, sz + 0.5) || world.isHazardAt(sx + 0.5, sy + 1, sz + 0.5)) continue
        if (world.isHazardAt(sx + 0.5, sy - 1, sz + 0.5) || world.isHazardAround(sx, sy, sz)) continue
        const feetB = world.getBlockInfo(sx, sy, sz)
        const headB = world.getBlockInfo(sx, sy + 1, sz)
        if (feetB && feetB.solid && !isBreakableTunnelBlock(feetB)) continue
        if (headB && headB.solid && !isBreakableTunnelBlock(headB)) continue
        const blocksToClear = (feetB && feetB.solid ? 1 : 0) + (headB && headB.solid ? 1 : 0)
        if (!hasAnyPickaxe && blocksToClear > 0) continue
        const hasFloor = world.hasFloorBelow(sx + 0.5, sy, sz + 0.5) === true ? 0 : 2.5
        const yPenalty = (dy === 0 || dy === -1) ? 0 : 1.5
        const dBot = Math.hypot((sx + 0.5) - ref.x, sy - ref.y, (sz + 0.5) - ref.z)
        const score = blocksToClear * 2.2 + hasFloor + yPenalty + dBot * 0.25
        if (score < bestScore) {
          bestScore = score
          best = { x: sx + 0.5, y: sy, z: sz + 0.5, bx: sx, by: sy, bz: sz }
        }
      }
      if (best) return best
      if (nearOpen) {
        return { x: nearOpen.x, y: nearOpen.y, z: nearOpen.z, bx: Math.floor(nearOpen.x), by: Math.floor(nearOpen.y), bz: Math.floor(nearOpen.z) }
      }
      return { x: bx + 0.5, y: by + 1, z: bz + 0.5, bx, by: by + 1, bz }
    }

    // Prioriza defensa/combate si hay atacante activo o mob hostil atacando durante TP-Mine, luego vuelve a minar
    const recentlyHurtNow = (now - (companion.lastHurtAt || 0)) < 7500
    const activeDefender = companion.attackTarget
      ? companion.attackTarget
      : ((companion.tpMine && recentlyHurtNow) ? (pickAttackTarget()?.rid || null) : null)
    if (activeDefender && (companion.attack || companion.tpMine)) {
      abortBreakJob()
      companion.tpMineState = 'defending'
      state.lastAction = 'TP-Mine: Defendiendose de atacante antes de seguir minando'
      return
    }
    const isEating = !!(companion.eatingUntil && now < companion.eatingUntil)

    // 1. Puerta de supervivencia ANTES de moverse al siguiente mineral: comer y esperar 10 corazones (sin trabarse si no hay comida)
    const hasFood = hasFoodInInventory(companion.botHealth < 19.5)
    const canNaturalRegen = companion.botHunger >= 18
    const needHpWait = companion.botHealth > 0 && ((hasFood && companion.botHealth < 19.5) || (!hasFood && canNaturalRegen && companion.botHealth <= 10))
    const needHungerWait = companion.botHunger < 18 && (isEating || (companion.autoEat && hasFood))
    if (!companion.tpMineDeliverRequested && (isEating || needHpWait || needHungerWait)) {
      abortBreakJob()
      companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
      companion.tpMineState = isEating ? 'eating' : 'waiting_hp'
      state.lastAction = 'TP-Mine: Comiendo / 10 corazones (' + Math.round(companion.botHealth) + '/20 HP · ' + Math.round(companion.botHunger) + '/20)'
      return
    }

    autoSelectPickaxe()

    if (!companion.tpMineBreakJob && companion.tpMineCooldownUntil && now < companion.tpMineCooldownUntil) {
      companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
      return
    }

    // 2. Limpieza autonoma de basura (piedra, tierra, grava, etc.) cuando se llena el inventario o acumula > 24 bloques basura
    const drops = countMinedDrops()
    if (drops.junkSlots.length > 0 && (drops.freeSlots <= 8 || drops.junkTotalCount >= 24) && (now - companion.tpMineLastJunkAt >= 360)) {
      companion.tpMineLastJunkAt = now
      const junk = drops.junkSlots[0]
      if (junk && dropSlotItem(junk.slot)) {
        addLog('info', 'TP-Mine: Botando basura ' + junk.count + 'x ' + junk.name + ' (libres: ' + drops.freeSlots + '/36)')
      }
    }

    // 3. Entrega de minerales al amo (por boton manual, umbral alcanzado o inventario lleno de minerales)
    const masterRid = findMasterRuntimeId()
    const masterPos = masterRid ? companion.positions.get(masterRid) : null
    const masterAt = masterRid ? (companion.posAt.get(masterRid) || 0) : 0
    const hasFreshMaster = !!(masterPos && now - masterAt < 7000)
    const masterAvailable = hasFreshMaster || !!masterRid || (now >= companion.masterOfflineUntil)
    const deliverThreshold = Math.max(1, Number(companion.tpMineDeliverThreshold) || 16)
    const inventoryFullOfGoodStuff = drops.freeSlots <= 2 && drops.junkSlots.length === 0 && drops.totalCount > 0
    const shouldDeliver = companion.tpMineDeliverRequested ||
      ((drops.totalCount >= deliverThreshold || inventoryFullOfGoodStuff) && masterAvailable) ||
      (companion.tpMineState === 'returning' || companion.tpMineState === 'dropping')

    if (shouldDeliver) {
      abortBreakJob()
      if (drops.totalCount === 0 || (!companion.tpMineDeliverRequested && !masterAvailable)) {
        companion.tpMineDeliverRequested = false
        companion.walkTarget = null
        companion.tpMineState = companion.tpMine ? 'scanning' : 'idle'
        if (drops.totalCount === 0) addLog('info', 'TP-Mine: Minerales entregados a ' + (companion.master || 'amo'))
        return
      }

      if (!hasFreshMaster) {
        if (!companion.tpMineDeliverRequested && now < companion.masterOfflineUntil) {
          companion.tpMineState = 'scanning'
          return
        }
        companion.tpMineState = 'returning'
        companion.walkTarget = null
        if (companion.master && now - companion.lastTpa > 12000) {
          tpa(companion.master)
          addLog('info', 'TP-Mine: /tpa a ' + companion.master + ' para entregar ' + drops.totalCount + ' minerales')
        }
        state.lastAction = 'TP-Mine: Regresando con ' + companion.master + ' (' + drops.totalCount + ' items)'
        return
      }

      const distMaster = Math.hypot(masterPos.x - pos.x, masterPos.y - pos.y, masterPos.z - pos.z)
      if (distMaster > 3.5) {
        companion.tpMineState = 'returning'
        companion.walkTarget = { x: masterPos.x, y: masterPos.y, z: masterPos.z, tpMine: true, tpMineDirect: canDirectTp }
        companion.lookTarget = masterPos
        state.lastAction = 'TP-Mine: Llevando ' + drops.totalCount + ' minerales a ' + companion.master + ' (' + distMaster.toFixed(1) + 'b)'
        return
      }

      companion.tpMineState = 'dropping'
      companion.walkTarget = null
      companion.lookTarget = { x: masterPos.x, y: masterPos.y + 0.4, z: masterPos.z, eyeOffset: 0 }
      state.lastAction = 'TP-Mine: Soltando ' + drops.totalCount + ' minerales a ' + companion.master

      if (now - companion.tpMineLastDropAt >= 360) {
        companion.tpMineLastDropAt = now
        const first = drops.slots[0]
        if (first && dropSlotItem(first.slot)) {
          addLog('info', 'Entregando ' + first.count + 'x ' + first.name + ' a ' + companion.master)
        }
      }
      return
    }

    // 4. Teletransporte con la cabeza en el hueco donde pico para recoger drops sin asfixia (estilo Paradox)
    if (!companion.tpMineTarget && companion.tpMinePickupQueue.length > 0) {
      companion.tpMineState = 'pickup'
      const pPos = companion.tpMinePickupQueue[0]
      if (!companion.tpMinePickupUntil || now >= companion.tpMinePickupUntil) {
        companion.tpMinePickupUntil = now + (pPos.clearBeforePickup ? 3800 : 2200)
        companion.tpMinePickupArrivedAt = 0
      }

      if (pPos.clearBeforePickup) {
        const cb = world.getBlockInfo(pPos.clearBeforePickup.x, pPos.clearBeforePickup.y, pPos.clearBeforePickup.z)
        if (cb && cb.solid) {
          const dClear = Math.hypot((cb.x + 0.5) - pos.x, (cb.y + 0.5) - (pos.y + EYE_HEIGHT), (cb.z + 0.5) - pos.z)
          if (dClear <= 4.9 && isBreakableTunnelBlock(cb) && !world.isHazardAround(cb.x, cb.y, cb.z)) {
            companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
            companion.lookTarget = { x: cb.x + 0.5, y: cb.y + 0.5, z: cb.z + 0.5, eyeOffset: 0 }
            const orePatternsPickup = world.expandOrePatterns(companion.tpMineOres)
            const cbIsOre = orePatternsPickup.has(cb.name)
            state.lastAction = 'TP-Mine: Despejando hueco seguro antes de TP (' + cb.name + ')'
            const cRes = tickBlockBreak(cb, cbIsOre, { allowNearHazard: true })
            if (cRes === 'done') {
              companion.tpMineProtectedHits = 0
              if (cbIsOre) companion.tpMineMinedCount += 1
              pPos.clearBeforePickup = null
              companion.tpMinePickupUntil = now + 2200
            } else if (cRes === 'protected' || cRes === 'abort') {
              pPos.clearBeforePickup = null
              const fb = world.findSafeStandPosNearBlock(pPos.oreX ?? pPos.bx, pPos.oreY ?? pPos.by, pPos.oreZ ?? pPos.bz, pos)
              if (fb) {
                companion.tpMinePickupQueue[0] = { x: fb.x, y: fb.y, z: fb.z, bx: Math.floor(fb.x), by: Math.floor(fb.y), bz: Math.floor(fb.z) }
              } else {
                companion.tpMinePickupQueue.shift()
              }
            }
            return
          } else {
            pPos.clearBeforePickup = null
            const fb = world.findSafeStandPosNearBlock(pPos.oreX ?? pPos.bx, pPos.oreY ?? pPos.by, pPos.oreZ ?? pPos.bz, pos)
            if (fb) {
              companion.tpMinePickupQueue[0] = { x: fb.x, y: fb.y, z: fb.z, bx: Math.floor(fb.x), by: Math.floor(fb.y), bz: Math.floor(fb.z) }
            } else {
              companion.tpMinePickupQueue.shift()
            }
            return
          }
        }
        pPos.clearBeforePickup = null
      }

      const pickupPassable = world.isPassableColumn(pPos.x, pPos.y, pPos.z) &&
        !world.isHazardAt(pPos.x, pPos.y, pPos.z) &&
        !world.isHazardAt(pPos.x, pPos.y + 1, pPos.z)
      if (!pickupPassable) {
        const fb = world.findSafeStandPosNearBlock(pPos.oreX ?? pPos.bx, pPos.oreY ?? pPos.by, pPos.oreZ ?? pPos.bz, pos)
        if (fb && world.isPassableColumn(fb.x, fb.y, fb.z)) {
          companion.tpMinePickupQueue[0] = { x: fb.x, y: fb.y, z: fb.z, bx: Math.floor(fb.x), by: Math.floor(fb.y), bz: Math.floor(fb.z) }
        } else {
          companion.tpMinePickupQueue.shift()
        }
        return
      }

      const dPick3D = Math.hypot(pPos.x - pos.x, pPos.y - pos.y, pPos.z - pos.z)
      companion.lookTarget = { x: pPos.x, y: pPos.y - 0.5, z: pPos.z, eyeOffset: 0 }
      if (dPick3D > 0.35 && (canDirectTp || pickupPassable)) {
        companion.walkTarget = {
          x: pPos.x,
          y: pPos.y,
          z: pPos.z,
          tpMine: true,
          tpMineDirect: canDirectTp,
          tpMinePickup: true,
          tpMineOreEntry: true,
          tpMineOreX: pPos.oreX != null ? pPos.oreX : (pPos.bx != null ? pPos.bx : Math.floor(pPos.x)),
          tpMineOreY: pPos.oreY != null ? pPos.oreY : (pPos.by != null ? pPos.by : Math.floor(pPos.y)),
          tpMineOreZ: pPos.oreZ != null ? pPos.oreZ : (pPos.bz != null ? pPos.bz : Math.floor(pPos.z)),
          tpMineHold: true
        }
        state.lastAction = pPos.headInHole
          ? ('TP-Mine: Cabeza en hueco minado (' + dPick3D.toFixed(1) + 'b · ' + companion.tpMinePickupQueue.length + ')')
          : ('TP-Mine: TP a minerales minados (' + dPick3D.toFixed(1) + 'b · ' + companion.tpMinePickupQueue.length + ')')
        return
      }
      if (!companion.tpMinePickupArrivedAt) companion.tpMinePickupArrivedAt = now
      companion.walkTarget = { x: pPos.x, y: pPos.y, z: pPos.z, tpMine: true, tpMineHold: true }
      const dwellMs = companion.tpMinePickupQueue.length > 1 ? 150 : 240
      state.lastAction = 'TP-Mine: Recogiendo drops (' + companion.tpMinePickupQueue.length + ')'
      if (now - companion.tpMinePickupArrivedAt >= dwellMs) {
        companion.tpMinePickupQueue.shift()
        companion.tpMinePickupArrivedAt = 0
        companion.tpMinePickupUntil = companion.tpMinePickupQueue.length > 0 ? (now + 2200) : 0
        if (companion.tpMinePickupQueue.length === 0) {
          companion.tpMineLastPickupPos = null
        }
      }
      return
    }
    companion.tpMineLastPickupPos = null
    companion.tpMinePickupArrivedAt = 0
    companion.tpMinePickupUntil = 0

    if (!world.isReady || world.chunkCount === 0) {
      companion.tpMineState = 'scanning'
      state.lastAction = 'TP-Mine: Cargando terreno (' + world.chunkCount + ' chunks · ' + world.subchunkCount + ' subchunks)'
      return
    }

    const mergedSkipKeys = preMergedSkipKeys

    const takeNextQueuedVeinOre = (patterns, skipKeys) => {
      while (companion.tpMineVeinQueue.length > 0) {
        const cand = companion.tpMineVeinQueue.shift()
        if (!cand) continue
        if (skipKeys && skipKeys.has(cand.key)) continue
        const claimed = squadClaimedOres.get(cand.key)
        if (claimed && claimed.account !== account && now < claimed.until) continue
        const info = world.getBlockInfo(cand.x, cand.y, cand.z)
        if (!info || !info.solid || !patterns.has(info.name)) continue
        if (world.isHazardAround(cand.x, cand.y, cand.z)) continue
        cand.dist = Math.hypot((cand.x + 0.5) - pos.x, (cand.y + 0.5) - (pos.y + EYE_HEIGHT), (cand.z + 0.5) - pos.z)
        return cand
      }
      return null
    }

    // 5. Validar objetivo actual o buscar la mejor veta (Paradox vein clustering)
    let target = companion.tpMineTarget
    if (target) {
      const claimedBy = squadClaimedOres.get(target.key)
      if (claimedBy && claimedBy.account !== account && now < claimedBy.until) {
        abortBreakJob()
        companion.tpMineTarget = null
        companion.tpMineStandTarget = null
        target = null
      }
    }
    if (target) {
      const check = world.getBlockInfo(target.x, target.y, target.z)
      const patterns = world.expandOrePatterns(companion.tpMineOres)
      if (!check || !check.solid || !patterns.has(check.name)) {
        if (check && !check.solid) {
          companion.tpMineMinedCount += 1
          queuePickupSpot(target.x, target.y, target.z, pos)
          companion.tpMineSkipUntil.set(target.key, now + 6000)
          const skNow = buildMergedSkipKeys()
          const nextVein = findNextVeinOre(pos, target, patterns, skNow) || takeNextQueuedVeinOre(patterns, skNow)
          if (nextVein) {
            abortBreakJob()
            companion.tpMineTarget = nextVein
            companion.tpMineStandTarget = pickMineStandCell(nextVein.x, nextVein.y, nextVein.z, pos, skNow)
            companion.tpMineMoveStartedAt = now
            companion.tpMineBestDist = nextVein.dist || 9999
            claimOreKey(nextVein.key)
            target = nextVein
          } else {
            abortBreakJob()
            releaseMyOreClaims()
            companion.tpMineTarget = null
            companion.tpMineStandTarget = null
            companion.tpMineVeinQueue = []
            target = null
            if (companion.tpMinePickupQueue.length > 0) return
          }
        } else {
          abortBreakJob()
          releaseMyOreClaims()
          companion.tpMineTarget = null
          companion.tpMineStandTarget = null
          target = null
        }
      }
    }

    if (!target) {
      const escapingSpawn = now < (companion.tpMineEscapingProtectionUntil || 0)
      const searchRadius = Math.max(12, Math.min(80, Number(companion.tpMineRadius) || 48))
      const bestVeinPack = escapingSpawn
        ? null
        : (typeof world.findBestVein === 'function'
            ? world.findBestVein(pos, companion.tpMineOres, searchRadius, mergedSkipKeys, 1)
            : null)
      const ores = bestVeinPack && bestVeinPack.firstOre
        ? bestVeinPack.vein
        : (escapingSpawn
            ? []
            : world.findNearestOres(pos, companion.tpMineOres, searchRadius, mergedSkipKeys, 8))
      if (!ores.length) {
        if (!escapingSpawn && !world.hasDeepSectionsAt(pos.x, pos.z) && world.subchunkCount < 180) {
          companion.tpMineState = 'scanning'
          state.lastAction = 'TP-Mine: Descargando subchunks profundos (' + world.subchunkCount + ' subchunks)'
          requestNearbySubchunks(client, true)
          return
        }
        releaseMyOreClaims()
        if (drops.totalCount > 0 && masterAvailable && (hasFreshMaster || masterRid)) {
          companion.tpMineState = 'returning'
          companion.tpMineExploreTarget = null
          addLog('info', 'TP-Mine: Sin mas menas cerca; regresando con ' + drops.totalCount + ' minerales')
          return
        }
        // Exploracion autonoma hacia nuevos chunks cuando no hay menas cerca
        let exp = companion.tpMineExploreTarget
        const expDist = exp ? Math.hypot(exp.x - pos.x, exp.z - pos.z) : 999
        if (!exp || now >= companion.tpMineExploreUntil || expDist < 2.5) {
          const baseAng = (slotIndexForAccount(account) * 1.9) + ((Math.floor(now / 10000) % 8) * (Math.PI / 4)) + (Math.random() * 0.7 - 0.35)
          const stepDist = 28
          const ex = pos.x + Math.cos(baseAng) * stepDist
          const ez = pos.z + Math.sin(baseAng) * stepDist
          const ey = world.findTopSurfaceY(ex, pos.y, ez, 24, 24) ?? world.findSafeSurfaceY(ex, pos.y, ez) ?? pos.y
          exp = { x: ex, y: ey, z: ez }
          companion.tpMineExploreTarget = exp
          companion.tpMineExploreUntil = now + 11000
          companion.requestedSubchunks.clear()
          requestNearbySubchunks(client, true)
        }
        if (canDirectTp && companion.botHealth > 6 && !world.isHazardAround(Math.floor(exp.x), Math.floor(exp.y), Math.floor(exp.z))) {
          companion.walkTarget = { x: exp.x, y: exp.y, z: exp.z, tpMine: true, tpMineDirect: true, tpMineHold: true }
          companion.lookTarget = { x: exp.x, y: exp.y + 0.5, z: exp.z, eyeOffset: 0 }
          companion.tpMineState = 'exploring'
          state.lastAction = 'TP-Mine: TP directo a zona nueva (' + expDist.toFixed(0) + 'b)'
          return
        }
        const obstacle = findObstructingBlockToward(pos, exp, mergedSkipKeys)
        if (obstacle && !obstacle.blockedProtected) {
          companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
          companion.tpMineState = 'exploring'
          state.lastAction = 'TP-Mine: Explorando/tunelando (' + obstacle.name + ')'
          const expBreakRes = tickBlockBreak(obstacle, false)
          if (expBreakRes === 'done') { companion.tpMineProtectedHits = 0; companion.tpMinePathBlockedAt = 0; companion.stallMs = 0 }
          else if (expBreakRes === 'protected') handleProtectedBlock(obstacle.x, obstacle.y, obstacle.z, false, obstacle.name)
          return
        }
        abortBreakJob()
        const curExpDist = Math.hypot(exp.x - pos.x, exp.z - pos.z)
        if (companion.stallMs > 1200 || (obstacle && obstacle.blockedProtected)) {
          companion.detourDir = -companion.detourDir
          companion.stallMs = 0
          const ang = Math.atan2(exp.z - pos.z, exp.x - pos.x) + companion.detourDir * 1.15
          exp = { x: pos.x + Math.cos(ang) * 18, y: pos.y, z: pos.z + Math.sin(ang) * 18 }
          companion.tpMineExploreTarget = exp
        }
        companion.walkTarget = { x: exp.x, y: exp.y, z: exp.z, tpMine: true }
        companion.lookTarget = { x: exp.x, y: pos.y + 0.5, z: exp.z, eyeOffset: 0 }
        companion.tpMineState = 'exploring'
        state.lastAction = 'TP-Mine: Explorando zona nueva (' + curExpDist.toFixed(0) + 'b)'
        return
      }
      companion.tpMineExploreTarget = null
      target = ores[0]
      companion.tpMineVeinQueue = bestVeinPack ? ores.slice(1) : []
      companion.tpMineTarget = target
      companion.tpMineStandTarget = pickMineStandCell(target.x, target.y, target.z, pos, mergedSkipKeys)
      companion.tpMineMoveStartedAt = now
      companion.tpMineBestDist = target.dist || 9999
      claimOreKey(target.key)
      addLog('info', 'TP-Mine: Veta ' + target.name + (bestVeinPack ? (' (' + bestVeinPack.veinSize + ' menas)') : '') + ' en (' + target.x + ', ' + target.y + ', ' + target.z + ') a ' + target.dist.toFixed(1) + 'b')
    }

    // 6. Ir en pasos TP de 2-4b directo a la celda adyacente; al llegar: despejar cabeza -> pies -> mena -> cadena de veta
    const standSpot = companion.tpMineStandTarget || pickMineStandCell(target.x, target.y, target.z, pos, mergedSkipKeys)
    companion.tpMineStandTarget = standSpot

    const distToOre = Math.hypot((target.x + 0.5) - pos.x, (target.y + 0.5) - (pos.y + 1.2), (target.z + 0.5) - pos.z)
    const distToStandXZ = Math.hypot(standSpot.x - pos.x, standSpot.z - pos.z)
    const distToStandY = Math.abs(standSpot.y - pos.y)
    const distToStand3D = Math.hypot(standSpot.x - pos.x, standSpot.y - pos.y, standSpot.z - pos.z)
    if (distToOre < (companion.tpMineBestDist || 9999) - 0.8 || distToStand3D < 2.2) {
      companion.tpMineBestDist = Math.min(companion.tpMineBestDist || 9999, distToOre)
      companion.tpMineMoveStartedAt = now
    }

    const oreHasLos = world.hasLineOfSight(pos, { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 })
    const arrivedAtStand = distToStandXZ <= 0.42 && distToStandY <= 0.65
    const closeAndClear = distToOre <= 3.2 && oreHasLos && world.isPassableColumn(pos.x, pos.y, pos.z)

    if ((arrivedAtStand || closeAndClear) && !world.isHazardAround(target.x, target.y, target.z)) {
      const candidateHold = closeAndClear && !arrivedAtStand
        ? { x: Math.floor(pos.x) + 0.5, y: pos.y, z: Math.floor(pos.z) + 0.5, bx: Math.floor(pos.x), by: Math.floor(pos.y), bz: Math.floor(pos.z) }
        : standSpot
      const holdSpot = (candidateHold === standSpot || world.isPassableColumn(candidateHold.x, candidateHold.y, candidateHold.z))
        ? candidateHold
        : { x: pos.x, y: pos.y, z: pos.z, bx: Math.floor(pos.x), by: Math.floor(pos.y), bz: Math.floor(pos.z) }
      const centerXZ = Math.hypot(holdSpot.x - pos.x, holdSpot.z - pos.z)
      const centerY = Math.abs(holdSpot.y - pos.y)
      const holdIsPassable = world.isPassableColumn(holdSpot.x, holdSpot.y, holdSpot.z)
      if (!companion.tpMineBreakJob && holdIsPassable && (centerXZ > 0.16 || centerY > 0.35)) {
        companion.walkTarget = {
          x: holdSpot.x,
          y: holdSpot.y,
          z: holdSpot.z,
          tpMine: true,
          tpMineDirect: canDirectTp,
          tpMineCentering: true,
          tpMineHold: true
        }
        companion.lookTarget = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5, eyeOffset: 0 }
        companion.tpMineState = 'centering'
        state.lastAction = 'TP-Mine: Centrandose junto a ' + target.name
        return
      }

      companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }

      const orePatternsNow = world.expandOrePatterns(companion.tpMineOres)

      // Fase 1: Cabeza (como Paradox: head -> feet -> ore)
      const headInfo = world.getBlockInfo(holdSpot.bx, holdSpot.by + 1, holdSpot.bz)
      const headKey = headInfo ? (headInfo.x + ',' + headInfo.y + ',' + headInfo.z) : ''
      if (headInfo && headInfo.solid && (!mergedSkipKeys || !mergedSkipKeys.has(headKey)) && isBreakableTunnelBlock(headInfo) && !(headInfo.x === target.x && headInfo.y === target.y && headInfo.z === target.z)) {
        const headIsOre = orePatternsNow.has(headInfo.name)
        companion.tpMineState = 'mining'
        state.lastAction = 'TP-Mine: Despejando cabeza (' + headInfo.name + ')'
        const hRes = tickBlockBreak(headInfo, headIsOre, { allowNearHazard: true })
        if (hRes === 'done') {
          companion.tpMineProtectedHits = 0
          if (headIsOre) {
            companion.tpMineMinedCount += 1
            queuePickupSpot(headInfo.x, headInfo.y, headInfo.z, pos)
            companion.tpMineSkipUntil.set(headKey, now + 6000)
          }
        } else if (hRes === 'protected') handleProtectedBlock(headInfo.x, headInfo.y, headInfo.z, false, headInfo.name)
        return
      }

      // Fase 2: Pies
      const feetInfo = world.getBlockInfo(holdSpot.bx, holdSpot.by, holdSpot.bz)
      const feetKey = feetInfo ? (feetInfo.x + ',' + feetInfo.y + ',' + feetInfo.z) : ''
      if (feetInfo && feetInfo.solid && (!mergedSkipKeys || !mergedSkipKeys.has(feetKey)) && isBreakableTunnelBlock(feetInfo) && !(feetInfo.x === target.x && feetInfo.y === target.y && feetInfo.z === target.z)) {
        const feetIsOre = orePatternsNow.has(feetInfo.name)
        companion.tpMineState = 'mining'
        state.lastAction = 'TP-Mine: Despejando pies (' + feetInfo.name + ')'
        const fRes = tickBlockBreak(feetInfo, feetIsOre, { allowNearHazard: true })
        if (fRes === 'done') {
          companion.tpMineProtectedHits = 0
          if (feetIsOre) {
            companion.tpMineMinedCount += 1
            queuePickupSpot(feetInfo.x, feetInfo.y, feetInfo.z, pos)
            companion.tpMineSkipUntil.set(feetKey, now + 6000)
          }
        } else if (fRes === 'protected') handleProtectedBlock(feetInfo.x, feetInfo.y, feetInfo.z, false, feetInfo.name)
        return
      }

      // Fase 3: Despejar raycast exacto entre ojo y mena (evita quedar "besando una pared")
      const directWall = findDirectObstructionBetween(
        { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z },
        { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 },
        mergedSkipKeys,
        target
      )
      if (directWall) {
        if (directWall.blockedProtected) {
          companion.tpMineSkipUntil.set(target.key, now + 30000)
          abortBreakJob()
          releaseMyOreClaims()
          companion.tpMineTarget = null
          companion.tpMineStandTarget = null
          state.lastAction = 'TP-Mine: Mena bloqueada por pared protegida; cambiando objetivo'
          return
        }
        companion.tpMineState = 'mining'
        state.lastAction = 'TP-Mine: Abriendo pared (' + directWall.name + ') hacia ' + target.name
        const oRes = tickBlockBreak(directWall, false)
        if (oRes === 'done') companion.tpMineProtectedHits = 0
        else if (oRes === 'protected') handleProtectedBlock(directWall.x, directWall.y, directWall.z, false, directWall.name)
        else if (oRes === 'abort') {
          companion.tpMineSkipUntil.set(directWall.x + ',' + directWall.y + ',' + directWall.z, now + 20000)
          companion.tpMineSkipUntil.set(target.key, now + 15000)
          companion.tpMineTarget = null
          companion.tpMineStandTarget = null
        }
        return
      }

      // Minar diamante objetivo (con holdMiningLook durante MINE_COOLDOWN_MS entre bloques de veta)
      companion.lookTarget = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5, eyeOffset: 0 }
      if (!companion.tpMineBreakJob && companion.tpMineCooldownUntil && now < companion.tpMineCooldownUntil) {
        state.lastAction = 'TP-Mine: Apuntando siguiente mena (' + target.name + ')'
        return
      }
      companion.tpMineState = 'mining'
      state.lastAction = 'TP-Mine: Minando ' + target.name + ' (' + target.x + ',' + target.y + ',' + target.z + ')'
      const res = tickBlockBreak(target, true)
      if (res === 'done') {
        companion.tpMineProtectedHits = 0
        companion.tpMineMinedCount += 1
        queuePickupSpot(target.x, target.y, target.z, pos)
        companion.tpMineSkipUntil.set(target.key, now + 6000)
        addLog('info', 'Minado ' + target.name + ' (total sesion: ' + companion.tpMineMinedCount + ')')
        const nextSkipKeys = buildMergedSkipKeys()
        const nextVein = findNextVeinOre(pos, target, orePatternsNow, nextSkipKeys) || takeNextQueuedVeinOre(orePatternsNow, nextSkipKeys)
        if (nextVein) {
          companion.tpMineTarget = nextVein
          companion.tpMineStandTarget = pickMineStandCell(nextVein.x, nextVein.y, nextVein.z, pos, nextSkipKeys)
          companion.tpMineMoveStartedAt = now
          companion.tpMineBestDist = nextVein.dist || 9999
          claimOreKey(nextVein.key)
        } else {
          releaseMyOreClaims()
          companion.tpMineTarget = null
          companion.tpMineStandTarget = null
          companion.tpMineVeinQueue = []
        }
      } else if (res === 'protected') {
        handleProtectedBlock(target.x, target.y, target.z, true, target.name)
      } else if (res === 'abort') {
        companion.tpMineSkipUntil.set(target.key, now + 20000)
        releaseMyOreClaims()
        companion.tpMineTarget = null
        companion.tpMineStandTarget = null
      }
      return
    }

    // Timeout si no hay progreso ni ruptura de bloques en 16s
    if (now - companion.tpMineMoveStartedAt > 16000) {
      abortBreakJob()
      companion.tpMineSkipUntil.set(target.key, now + 30000)
      companion.tpMineTarget = null
      companion.tpMineStandTarget = null
      companion.walkTarget = null
      return
    }

    // Pre-despeje de standSpot cuando esta dentro del alcance para no entrar a bloque solido
    const standIsOpen = world.isPassableColumn(standSpot.x, standSpot.y, standSpot.z)
    const dStandHead = Math.hypot((standSpot.bx + 0.5) - pos.x, (standSpot.by + 1.5) - (pos.y + EYE_HEIGHT), (standSpot.bz + 0.5) - pos.z)
    const dStandFeet = Math.hypot((standSpot.bx + 0.5) - pos.x, (standSpot.by + 0.5) - (pos.y + EYE_HEIGHT), (standSpot.bz + 0.5) - pos.z)
    if (!standIsOpen && dStandHead <= 4.6 && dStandFeet <= 4.6) {
      const prePatterns = world.expandOrePatterns(companion.tpMineOres)
      const preHead = world.getBlockInfo(standSpot.bx, standSpot.by + 1, standSpot.bz)
      const preHeadKey = preHead ? (preHead.x + ',' + preHead.y + ',' + preHead.z) : ''
      if (preHead && preHead.solid && (!mergedSkipKeys || !mergedSkipKeys.has(preHeadKey)) && isBreakableTunnelBlock(preHead) && !(preHead.x === target.x && preHead.y === target.y && preHead.z === target.z)) {
        companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
        companion.tpMineState = 'mining'
        const preHeadOre = prePatterns.has(preHead.name)
        state.lastAction = 'TP-Mine: Despejando cabeza antes de TP (' + preHead.name + ')'
        const phRes = tickBlockBreak(preHead, preHeadOre, { allowNearHazard: true })
        if (phRes === 'done') {
          companion.tpMineProtectedHits = 0
          companion.tpMineMoveStartedAt = now
          if (preHeadOre) {
            companion.tpMineMinedCount += 1
            queuePickupSpot(preHead.x, preHead.y, preHead.z, pos)
            companion.tpMineSkipUntil.set(preHeadKey, now + 6000)
          }
        } else if (phRes === 'protected') handleProtectedBlock(preHead.x, preHead.y, preHead.z, false, preHead.name)
        return
      }
      const preFeet = world.getBlockInfo(standSpot.bx, standSpot.by, standSpot.bz)
      const preFeetKey = preFeet ? (preFeet.x + ',' + preFeet.y + ',' + preFeet.z) : ''
      if (preFeet && preFeet.solid && (!mergedSkipKeys || !mergedSkipKeys.has(preFeetKey)) && isBreakableTunnelBlock(preFeet) && !(preFeet.x === target.x && preFeet.y === target.y && preFeet.z === target.z)) {
        companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
        companion.tpMineState = 'mining'
        const preFeetOre = prePatterns.has(preFeet.name)
        state.lastAction = 'TP-Mine: Despejando pies antes de TP (' + preFeet.name + ')'
        const pfRes = tickBlockBreak(preFeet, preFeetOre, { allowNearHazard: true })
        if (pfRes === 'done') {
          companion.tpMineProtectedHits = 0
          companion.tpMineMoveStartedAt = now
          if (preFeetOre) {
            companion.tpMineMinedCount += 1
            queuePickupSpot(preFeet.x, preFeet.y, preFeet.z, pos)
            companion.tpMineSkipUntil.set(preFeetKey, now + 6000)
          }
        } else if (pfRes === 'protected') handleProtectedBlock(preFeet.x, preFeet.y, preFeet.z, false, preFeet.name)
        return
      }
      if ((preHead && preHead.solid && !isBreakableTunnelBlock(preHead)) ||
          (preFeet && preFeet.solid && !isBreakableTunnelBlock(preFeet))) {
        const blk = (preHead && preHead.solid && !isBreakableTunnelBlock(preHead)) ? preHead : preFeet
        companion.tpMineSkipUntil.set(blk.x + ',' + blk.y + ',' + blk.z, now + 60000)
        companion.tpMineStandTarget = pickMineStandCell(target.x, target.y, target.z, pos, buildMergedSkipKeys())
      }
    }

    const pathBlockedByRock = false
    const forcedDigRecovery = !companion.disabler && now < (companion.tpMineForceDigUntil || 0)
    if (canDirectTp && (!forcedDigRecovery || standIsOpen)) {
      abortBreakJob()
      companion.tpMinePathBlockedAt = 0
      companion.walkTarget = {
        x: standSpot.x,
        y: standSpot.y,
        z: standSpot.z,
        tpMine: true,
        tpMineDirect: true,
        tpMineHold: true,
        tpMineOreEntry: false,
        tpMineOreX: target.x,
        tpMineOreY: target.y,
        tpMineOreZ: target.z
      }
      companion.lookTarget = { x: standSpot.x, y: standSpot.y + 0.5, z: standSpot.z, eyeOffset: 0 }
      companion.tpMineState = 'moving'
      state.lastAction = 'TP-Mine: TP directo -> ' + target.name + ' (' + distToOre.toFixed(1) + 'b)'
      return
    }

    const distXZToDest = Math.hypot(standSpot.x - pos.x, standSpot.z - pos.z)
    const forceDescend = (standSpot.y - pos.y < -3) && (distXZToDest < 10 || companion.stallMs > 350)
    let obstacle = findObstructingBlockToward(pos, standSpot, mergedSkipKeys, forceDescend)
    if (!obstacle && pathBlockedByRock) {
      const rayDx = standSpot.x - pos.x
      const rayDy = standSpot.y - pos.y
      const rayDz = standSpot.z - pos.z
      const rayDist = Math.hypot(rayDx, rayDy, rayDz)
      if (rayDist > 0.2) {
        const ux = rayDx / rayDist
        const uy = rayDy / rayDist
        const uz = rayDz / rayDist
        for (let sd = 1.0; sd <= Math.min(3.5, rayDist); sd += 0.5) {
          const rx = pos.x + ux * sd
          const ry = pos.y + uy * sd
          const rz = pos.z + uz * sd
          for (const cyOff of [1.2, 0.2]) {
            const b = world.getBlockInfo(rx, ry + cyOff, rz)
            if (!b || !b.solid || (b.x === target.x && b.y === target.y && b.z === target.z)) continue
            const k = b.x + ',' + b.y + ',' + b.z
            if (mergedSkipKeys && mergedSkipKeys.has(k)) continue
            if (isBreakableTunnelBlock(b) && !world.isHazardAround(b.x, b.y, b.z)) {
              obstacle = b
              break
            }
          }
          if (obstacle) break
        }
      }
    }
    if (obstacle && !obstacle.blockedProtected) {
      companion.walkTarget = { x: pos.x, y: pos.y, z: pos.z, tpMine: true, tpMineHold: true }
      companion.tpMineState = 'moving'
      state.lastAction = 'TP-Mine: Abriendo paso (' + obstacle.name + ')'
      const obsRes = tickBlockBreak(obstacle, false)
      if (obsRes === 'done') {
        companion.tpMineProtectedHits = 0
        companion.tpMineMoveStartedAt = now
        companion.tpMinePathBlockedAt = 0
        companion.stallMs = 0
      } else if (obsRes === 'protected') {
        handleProtectedBlock(obstacle.x, obstacle.y, obstacle.z, false, obstacle.name)
      }
      return
    }

    abortBreakJob()
    if ((obstacle && obstacle.blockedProtected) || companion.stallMs > 1200) {
      companion.detourDir = -companion.detourDir
      companion.stallMs = 0
      const baseAng = Math.atan2(standSpot.z - pos.z, standSpot.x - pos.x)
      const ang = baseAng + companion.detourDir * 1.2
      const dxDet = pos.x + Math.cos(ang) * 7
      const dzDet = pos.z + Math.sin(ang) * 7
      companion.walkTarget = { x: dxDet, y: pos.y, z: dzDet, tpMine: true, fly: false }
      companion.lookTarget = { x: dxDet, y: pos.y + 0.5, z: dzDet, eyeOffset: 0 }
      companion.tpMineState = 'moving'
      state.lastAction = 'TP-Mine: Rodeando obstaculo (' + (obstacle ? obstacle.name : 'desvio') + ')'
      return
    }

    const canDirectFly = !!(companion.tpAuraFly && world.hasLineOfSight(pos, standSpot))
    companion.walkTarget = { x: standSpot.x, y: standSpot.y, z: standSpot.z, tpMine: true, fly: canDirectFly }
    companion.lookTarget = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5, eyeOffset: 0 }
    companion.tpMineState = 'moving'
    state.lastAction = 'TP-Mine -> ' + target.name + ' (' + distToOre.toFixed(1) + 'b)'
  }

  function scanStashesNow (includeRareOres = true) {
    if (!client || client._closed || !companion.feetPos || !isInDestWorld()) {
      return { added: 0, totalClusters: 0 }
    }
    if (!world.isReady) world.verifyAt(companion.feetPos)
    if (!world.isReady && world.chunkCount === 0 && world.blockEntityCount === 0) {
      return { added: 0, totalClusters: 0 }
    }
    const serverLabel = state.server || state.transferTarget || DEFAULT_SOURCE_HOST
    const finderName = (state.profile && state.profile.name) || botName
    let added = 0
    const clusters = world.findStashesInLoadedChunks(companion.feetPos, 180, 70)
    for (const cl of clusters) {
      const res = upsertStashFinding({
        id: cl.id,
        category: cl.category,
        x: cl.x,
        y: cl.y,
        z: cl.z,
        counts: cl.counts,
        totalBlocks: cl.totalBlocks,
        score: cl.score,
        foundBy: account,
        foundByName: finderName,
        server: serverLabel
      })
      if (res.isNew) {
        added += 1
        addLog('info', `[SMStashFinder] ${res.item.title} en (${cl.x}, ${cl.y}, ${cl.z})`)
      }
    }
    if (includeRareOres && world.chunkCount > 0) {
      const rareOres = world.findNearestOres(companion.feetPos, ['diamond_ore', 'deepslate_diamond_ore', 'ancient_debris', 'emerald_ore', 'deepslate_emerald_ore'], 48, null, 14)
      const oreClusters = new Map()
      for (const o of rareOres) {
        const cellId = `ore:${Math.floor(o.x / 10)},${Math.floor(o.y / 10)},${Math.floor(o.z / 10)}`
        let oc = oreClusters.get(cellId)
        if (!oc) {
          oc = { id: cellId, x: o.x, y: o.y, z: o.z, counts: {}, totalBlocks: 0, score: 15 }
          oreClusters.set(cellId, oc)
        }
        oc.counts[o.name] = (oc.counts[o.name] || 0) + 1
        oc.totalBlocks += 1
      }
      for (const oc of oreClusters.values()) {
        const res = upsertStashFinding({
          id: oc.id,
          category: 'ore',
          x: oc.x,
          y: oc.y,
          z: oc.z,
          counts: oc.counts,
          totalBlocks: oc.totalBlocks,
          score: oc.score + oc.totalBlocks * 2,
          foundBy: account,
          foundByName: finderName,
          server: serverLabel
        })
        if (res.isNew) added += 1
      }
    }
    companion.lastStashScanAt = Date.now()
    return { added, totalClusters: clusters.length }
  }

  function smStashFinderTick () {
    if (!companion.smStashFinder) return
    if (!client || client._closed || !['joined', 'teleporting'].includes(state.status) || !isInDestWorld()) return
    if (!companion.feetPos) return
    if (companion.smStashFinderPatrol && Date.now() - (companion.huntLastSubchunkAt || 0) > 2200) {
      companion.huntLastSubchunkAt = Date.now()
      requestNearbySubchunks(client, true)
    }
    scanStashesNow(true)
  }

  const startupTokenTimer = setTimeout(() => {
    if (hasLiveCache()) proactiveTokenKeepAlive(false).catch(() => {})
  }, 8000)
  const botIntervals = [
    setInterval(followTick, 100),
    setInterval(attackTick, 50),
    setInterval(tpMineTick, 50),
    setInterval(autoArmorTick, 900),
    setInterval(autoEff5Tick, 1200),
    setInterval(smStashFinderTick, 1600),
    setInterval(autoEatTick, 250),
    setInterval(() => { proactiveTokenKeepAlive(false).catch(() => {}) }, 15 * 60 * 1000)
  ]

  function configureCompanion (cfg = {}) {
    if (cfg.master != null) {
      companion.master = String(cfg.master).trim()
      state.teleportPlayer = companion.master
    }
    if (cfg.teleportCommand != null && String(cfg.teleportCommand).trim()) companion.teleportCommand = String(cfg.teleportCommand).trim()
    for (const k of ['follow', 'wander', 'attack', 'attackMobs', 'autoEscape', 'autoTpa', 'autoCaveRescue', 'followFormation', 'constructorFormation', 'autoArmor', 'autoP4', 'autoEff5', 'useSword', 'autoEat', 'tpAura', 'tpAuraFly', 'beastMode', 'noFall', 'tpMine', 'tpMineTp', 'tpMineLifeboatSafeWalk', 'tpMineLifeboatTest', 'huntFly', 'disabler', 'smStashFinder', 'smStashFinderPatrol', 'cleanPackets', 'tpMineRequireDiamond', 'tpMinePostStepBelow', 'killauraReach']) {
      if (cfg[k] != null) {
        companion[k] = !!cfg[k]
        addLog('info', `Config [${account}] ${k} -> ${companion[k]}`)
      }
    }
    if (cfg.beastMode === true) {
      companion.attack = true
      companion.tpAura = true
      companion.tpAuraFly = true
      companion.huntFly = true
      companion.useSword = true
      companion.beastSpeedBoost = 1.65
      companion.beastSafeHorizCap = 2.8
      companion.beastSafeVertCap = 1.4
      companion.flyCooldownUntil = 0
      companion.beastReturning = false
      companion.beastOrbitDir = 1
    } else if (cfg.beastMode === false) {
      companion.beastReturning = false
      companion.beastTargetRid = null
      companion.beastTargetName = ''
      companion.beastTargetLastPos = null
    }
    if (cfg.autoP4) {
      companion.autoArmor = true
    }
    if (cfg.smStashFinder === false && companion.huntBoundsKey && companion.huntBoundsKey.startsWith('stashpatrol|')) {
      companion.huntWaypoints = []
      companion.huntBoundsKey = ''
      if (companion.walkTarget && companion.walkTarget.hunt && !companion.huntPlayer) companion.walkTarget = null
    }
    if (cfg.tpMine === false) {
      abortBreakJob()
      companion.tpMineTarget = null
      companion.tpMineStandTarget = null
      companion.tpMinePickupQueue = []
      companion.walkTarget = null
      companion.tpMineState = 'idle'
    }
    if (companion.constructorFormation) {
      companion.attackTarget = null
      squadCombatIntel.delete(account)
      if (companion.walkTarget && companion.walkTarget.tpAura) companion.walkTarget = null
    }
    if (!companion.attackMobs && companion.attackTarget && !companion.players.has(String(companion.attackTarget))) {
      companion.attackTarget = null
    }
    if (cfg.lifeboatMode != null && cfg.disabler == null) {
      companion.disabler = !!cfg.lifeboatMode
      addLog('info', `Config [${account}] disabler (LifeboatMode) -> ${companion.disabler}`)
    }
    if (cfg.killauraReachSpeed != null) companion.killauraReachSpeed = Math.max(1.0, Math.min(3.5, parseFloat(cfg.killauraReachSpeed) || 1.6))
    if (cfg.killauraReachMode != null) companion.killauraReachMode = Math.max(0, Math.min(2, parseInt(cfg.killauraReachMode, 10) || 0))
    if (cfg.killauraReachRange != null) companion.killauraReachRange = Math.max(5.0, Math.min(14.0, parseFloat(cfg.killauraReachRange) || 10.5))
    if (cfg.tpMineTpHop != null) companion.tpMineTpHop = Math.max(2, Math.min(6, Number(cfg.tpMineTpHop) || 4.5))
    if (cfg.flyHorizontalSpeed != null) companion.flyHorizontalSpeed = Math.max(0.2, Math.min(11, Number(cfg.flyHorizontalSpeed) || 1.0))
    if (cfg.flyVerticalSpeed != null) companion.flyVerticalSpeed = Math.max(0.2, Math.min(5, Number(cfg.flyVerticalSpeed) || 0.5))
    if (cfg.flyGlide != null) companion.flyGlide = Math.max(-0.75, Math.min(0, Number(cfg.flyGlide) || -0.02))
    if (cfg.disablerMode != null && ['lifeboat', 'sml', 'sm'].includes(String(cfg.disablerMode).toLowerCase())) {
      companion.disablerMode = String(cfg.disablerMode).toLowerCase()
    }
    if (cfg.noFallMode && ['lifeboat', 'vanilla', 'noground', 'nukkit'].includes(String(cfg.noFallMode).toLowerCase())) {
      companion.noFallMode = String(cfg.noFallMode).toLowerCase()
      addLog('info', `Config [${account}] noFallMode -> ${companion.noFallMode}`)
    }
    if (cfg.keepDistance != null) companion.keepDistance = Math.max(1, parseFloat(cfg.keepDistance) || 2.5)
    if (cfg.attackRadius != null) companion.attackRadius = Math.max(1, Math.min(32, parseInt(cfg.attackRadius, 10) || 6))
    if (cfg.tpAuraRange != null) companion.tpAuraRange = Math.max(3.5, Math.min(35, parseFloat(cfg.tpAuraRange) || 24))
    if (cfg.aggression != null) companion.aggression = Math.max(1, Math.min(5, Math.round(Number(cfg.aggression) || 4)))
    if (cfg.tpMineRadius != null) companion.tpMineRadius = Math.max(12, Math.min(80, parseInt(cfg.tpMineRadius, 10) || 48))
    if (cfg.tpMineDeliverThreshold != null) companion.tpMineDeliverThreshold = Math.max(1, Math.min(256, parseInt(cfg.tpMineDeliverThreshold, 10) || 16))
    if (cfg.huntMapSize != null) {
      const nextSize = Math.max(200, Math.min(4000, parseInt(cfg.huntMapSize, 10) || 1100))
      if (nextSize !== companion.huntMapSize) {
        companion.huntMapSize = nextSize
        companion.huntWaypoints = []
        companion.huntBoundsKey = ''
      }
    }
    if (cfg.tpMineOres != null) {
      const list = Array.isArray(cfg.tpMineOres)
        ? cfg.tpMineOres
        : String(cfg.tpMineOres).split(',')
      const cleaned = list.map(s => String(s).trim().toLowerCase().replace(/^minecraft:/, '')).filter(Boolean)
      if (cleaned.length) companion.tpMineOres = cleaned
    }
    if (cfg.escapeHp != null) companion.escapeHp = Math.max(1, Math.min(10, parseInt(cfg.escapeHp, 10) || 3))
    if (cfg.escapeCommand != null) companion.escapeCommand = String(cfg.escapeCommand).trim() || '/hub'
    if (cfg.huntPlayer !== undefined) {
      const prevHunt = String(companion.huntPlayer || '').trim().toLowerCase()
      const nextHunt = String(cfg.huntPlayer || '').trim()
      companion.huntPlayer = nextHunt
      if (prevHunt !== nextHunt.toLowerCase()) {
        companion.huntWaypoints = []
        companion.huntWaypointIdx = 0
        companion.huntBoundsKey = ''
        companion.huntCompletedLoops = 0
        if (companion.walkTarget && companion.walkTarget.hunt) companion.walkTarget = null
      }
      if (!nextHunt) {
        companion.attackTarget = null
        if (companion.walkTarget && companion.walkTarget.hunt) companion.walkTarget = null
      }
    }
    if (cfg.exclude != null) {
      const rawArr = Array.isArray(cfg.exclude)
        ? cfg.exclude
        : String(cfg.exclude).split(',')
      companion.exclude = sanitizeExcludeList(rawArr)
      if (companion.attackTarget) {
        const tName = companion.players.get(companion.attackTarget)
        if (isExcluded(tName, companion.attackTarget)) companion.attackTarget = null
      }
    }
    if (cfg.deviceProfile != null) {
      companion.deviceProfile = String(cfg.deviceProfile).trim() || 'auto'
      companion.deviceInfo = resolveDeviceProfile(account, companion.deviceProfile)
    }
    if (cfg.tpMine && client && !client._closed) {
      companion.requestedSubchunks.clear()
      requestNearbySubchunks(client, true)
    }
    saveConfig()
    return getCompanionStatus()
  }

  function normItemId (it) {
    return it ? resolveItemName(it).toLowerCase().replace(/^minecraft:/, '') : ''
  }

  function countInventoryBlock (blockName) {
    let total = 0
    for (let s = 0; s <= 35; s++) {
      const it = companion.inventory.get(s)
      if (!it || !it.network_id) continue
      if (normItemId(it) === blockName) total += Math.max(0, Number(it.count) || 0)
    }
    return total
  }

  const PRECIOUS_BLOCK_NAMES = new Set([
    'diamond_block', 'emerald_block', 'netherite_block', 'gold_block',
    'iron_block', 'raw_diamond_block', 'ancient_debris', 'beacon'
  ])

  const NON_SCAFFOLD_EXACT = new Set([
    'air', 'water', 'flowing_water', 'lava', 'flowing_lava', 'fire',
    'stick', 'bone', 'coal', 'charcoal', 'diamond', 'emerald', 'lapis_lazuli',
    'quartz', 'amethyst_shard', 'flint', 'feather', 'leather', 'rabbit_hide',
    'string', 'gunpowder', 'redstone', 'glowstone_dust', 'sugar', 'slime_ball',
    'clay_ball', 'brick', 'netherbrick', 'nether_brick', 'snowball', 'ender_pearl',
    'ender_eye', 'blaze_rod', 'blaze_powder', 'ghast_tear', 'magma_cream',
    'nether_star', 'nether_wart', 'ink_sac', 'glow_ink_sac', 'honeycomb',
    'paper', 'book', 'writable_book', 'written_book', 'map', 'filled_map',
    'compass', 'clock', 'recovery_compass', 'spyglass', 'shears',
    'flint_and_steel', 'fishing_rod', 'lead', 'name_tag', 'saddle',
    'totem_of_undying', 'elytra', 'shield', 'bow', 'crossbow', 'trident', 'mace',
    'arrow', 'firework_rocket', 'firework_star', 'experience_bottle',
    'glass_bottle', 'potion', 'splash_potion', 'lingering_potion',
    'bucket', 'water_bucket', 'lava_bucket', 'milk_bucket', 'powder_snow_bucket',
    'egg', 'wheat', 'sugar_cane', 'reeds', 'bamboo', 'kelp', 'seagrass',
    'scaffolding', 'ladder', 'vine', 'cobweb', 'web', 'snow_layer',
    'sand', 'red_sand', 'gravel', 'anvil', 'chipped_anvil', 'damaged_anvil',
    'dragon_egg', 'tnt', 'cactus', 'torch', 'soul_torch', 'redstone_torch',
    'lever', 'tripwire_hook', 'repeater', 'comparator', 'chest', 'trapped_chest',
    'ender_chest', 'barrel', 'furnace', 'blast_furnace', 'smoker',
    'crafting_table', 'enchanting_table', 'brewing_stand', 'cauldron',
    'hopper', 'dropper', 'dispenser', 'observer', 'piston', 'sticky_piston',
    'beacon', 'lectern', 'bell', 'campfire', 'soul_campfire', 'cake', 'bed',
    'flower_pot', 'painting', 'item_frame', 'glow_item_frame', 'armor_stand'
  ])

  const NON_SCAFFOLD_SUFFIX_OR_PART = [
    '_sword', '_pickaxe', '_axe', '_shovel', '_hoe',
    '_helmet', '_chestplate', '_leggings', '_boots',
    '_ingot', '_nugget', '_shard', '_dye', '_seeds', '_spawn_egg',
    '_bucket', '_potion', '_boat', '_raft', '_minecart', '_horse_armor',
    '_disc', '_banner', '_pattern', '_sign', '_hanging_sign',
    '_door', '_trapdoor', '_fence', '_gate', '_wall', '_stairs', '_slab',
    '_button', '_pressure_plate', '_carpet', '_pane', '_bars', '_rail',
    '_sapling', '_flower', '_tulip', '_mushroom', '_coral', '_candle',
    '_lantern', '_torch', '_bed', '_head', '_skull', '_shulker_box',
    '_concrete_powder', 'raw_', '_stew', '_soup', '_bottle',
    'banner', 'glass_pane', 'iron_bars', 'amethyst_cluster', 'amethyst_bud',
    'dripstone', 'fern', 'tallgrass', 'tall_grass', 'deadbush', 'dead_bush'
  ]

  function isPreciousBlockName (rawName) {
    const n = String(rawName || '').toLowerCase().replace(/^minecraft:/, '')
    return PRECIOUS_BLOCK_NAMES.has(n)
  }

  function isPlaceableScaffoldBlockName (rawName) {
    const n = String(rawName || '').toLowerCase().replace(/^minecraft:/, '')
    if (!n || n.startsWith('item_')) return false
    if (weaponScore(n) > 0 || pickaxeScore(n) > 0 || armorRank(n) > 0 || foodScore(n, true) > 0) return false
    if (NON_SCAFFOLD_EXACT.has(n)) return false
    if (NON_SCAFFOLD_SUFFIX_OR_PART.some(part => n.includes(part))) return false
    return true
  }

  function scaffoldBlockPriority (name, count) {
    if (isPreciousBlockName(name)) return 10 + Math.min(64, count) * 0.01
    if (
      name.includes('cobblestone') || name.includes('dirt') || name.includes('netherrack') ||
      name === 'stone' || name === 'deepslate' || name.includes('cobbled_deepslate') ||
      name.includes('planks') || name.includes('andesite') || name.includes('granite') ||
      name.includes('diorite') || name.includes('sandstone') || name.includes('terracotta') ||
      name.includes('stone_bricks') || name.includes('stonebrick') || name.includes('tuff') ||
      name.includes('basalt') || name.includes('blackstone') || name.includes('end_stone') ||
      name.includes('mud') || name.includes('wool') || name.includes('concrete') ||
      name.includes('log') || name.includes('wood') || name.includes('bricks')
    ) {
      return 500 + Math.min(256, count)
    }
    return 200 + Math.min(256, count)
  }

  function pickAutoScaffoldBlock (excludeBlockName = '', allowSameAsExclude = false) {
    const counts = new Map()
    for (let s = 0; s <= 35; s++) {
      const it = companion.inventory.get(s)
      if (!it || !it.network_id) continue
      const n = normItemId(it)
      if (!n || !isPlaceableScaffoldBlockName(n)) continue
      counts.set(n, (counts.get(n) || 0) + Math.max(1, Number(it.count) || 1))
    }
    let bestNonPrecious = null
    let bestNonPreciousScore = -1
    for (const [name, count] of counts) {
      if (excludeBlockName && name === excludeBlockName) continue
      if (isPreciousBlockName(name)) continue
      const sc = scaffoldBlockPriority(name, count)
      if (sc > bestNonPreciousScore) {
        bestNonPreciousScore = sc
        bestNonPrecious = name
      }
    }
    if (bestNonPrecious) return bestNonPrecious
    if (allowSameAsExclude && excludeBlockName && !isPreciousBlockName(excludeBlockName) && (counts.get(excludeBlockName) || 0) > 0) {
      return excludeBlockName
    }
    return null
  }

  function countOtherScaffoldBlocks (excludeBlockName = '') {
    let total = 0
    for (let s = 0; s <= 35; s++) {
      const it = companion.inventory.get(s)
      if (!it || !it.network_id) continue
      const n = normItemId(it)
      if (!n || (excludeBlockName && n === excludeBlockName)) continue
      if (isPreciousBlockName(n) || !isPlaceableScaffoldBlockName(n)) continue
      total += Math.max(1, Number(it.count) || 1)
    }
    return total
  }

  function ensureBuildBlockSlot (blockName, preferredSlot = null, avoidSlots = []) {
    const avoidSet = new Set(Array.isArray(avoidSlots) ? avoidSlots.filter(s => s != null) : [])
    if (preferredSlot != null && preferredSlot >= 0 && preferredSlot <= 8 && !avoidSet.has(preferredSlot)) {
      const pref = companion.inventory.get(preferredSlot)
      if (pref && pref.network_id && normItemId(pref) === blockName && (pref.count || 1) > 0) {
        return { status: 'ready', slot: preferredSlot, item: pref }
      }
    }
    for (let s = 0; s <= 8; s++) {
      if (avoidSet.has(s)) continue
      const it = companion.inventory.get(s)
      if (it && it.network_id && normItemId(it) === blockName && (it.count || 1) > 0) {
        return { status: 'ready', slot: s, item: it }
      }
    }
    for (let s = 9; s <= 35; s++) {
      const it = companion.inventory.get(s)
      if (it && it.network_id && normItemId(it) === blockName && (it.count || 1) > 0) {
        const free = (preferredSlot != null && preferredSlot >= 0 && preferredSlot <= 8 && !avoidSet.has(preferredSlot))
          ? preferredSlot
          : (findFreeHotbarSlot(Array.from(avoidSet)) ?? 8)
        const moved = moveSlotToHotbar(s, free)
        return { status: 'moving', slot: free, moved }
      }
    }
    return { status: 'empty' }
  }

  function getPixelBuildSnapshot () {
    if (pixelBuildQueue) {
      const q = pixelBuildQueue
      return {
        active: true,
        mode: q.mode,
        phase: q.phase,
        block: q.block,
        scaffoldBlock: q.scaffoldBlock || null,
        placed: q.placedCount || 0,
        total: q.total || 0,
        climbed: q.climbed || 0,
        targetClimb: q.targetClimb || 0,
        scaffoldPlaced: q.scaffoldPlaced || 0,
        yBottom: q.yBottom,
        yTop: q.yTop,
        error: null
      }
    }
    return companion.lastPixelBuildSummary || null
  }

  function companionAction (action, params = {}) {
    if (!client || !['joined', 'teleporting', 'transferring'].includes(state.status)) return { ok: false, error: 'El bot no esta conectado' }
    const master = companion.master || state.teleportPlayer
    if (action === 'cancelPixelBuild') {
      const remaining = pixelBuildQueue ? Math.max(0, (pixelBuildQueue.total || 0) - (pixelBuildQueue.placedCount || 0)) : 0
      if (pixelBuildTimer) { clearTimeout(pixelBuildTimer); pixelBuildTimer = null }
      if (companion.tpMineBreakJob && pixelBuildQueue && pixelBuildQueue.breakingForBuild) abortBreakJob()
      if (pixelBuildQueue) {
        companion.lastPixelBuildSummary = {
          active: false,
          mode: pixelBuildQueue.mode,
          phase: 'cancelled',
          block: pixelBuildQueue.block,
          scaffoldBlock: pixelBuildQueue.scaffoldBlock || null,
          placed: pixelBuildQueue.placedCount || 0,
          total: pixelBuildQueue.total || 0,
          climbed: pixelBuildQueue.climbed || 0,
          targetClimb: pixelBuildQueue.targetClimb || 0,
          scaffoldPlaced: pixelBuildQueue.scaffoldPlaced || 0,
          yBottom: pixelBuildQueue.yBottom,
          yTop: pixelBuildQueue.yTop,
          error: 'Cancelado por el usuario'
        }
      }
      pixelBuildQueue = null
      companion.walkTarget = null
      companion.predictedBlocks.clear()
      state.lastAction = 'Constructor: cancelado'
      addLog('info', 'Constructor cancelado (' + remaining + ' bloques pendientes)')
      return { ok: true, remaining }
    }
    if (action === 'buildPixels' || action === 'scaffoldClimb') {
      if (pixelBuildQueue) return { ok: false, error: 'Ya hay una construccion en curso' }
      const isClimbOnly = action === 'scaffoldClimb'
      const cells = isClimbOnly ? [] : (Array.isArray(params.cells) ? params.cells : [])
      const width = isClimbOnly ? 1 : Math.floor(Number(params.width) || 0)
      const height = isClimbOnly ? 1 : Math.floor(Number(params.height) || 0)
      const block = String(params.block || 'cobblestone').trim().toLowerCase().replace(/^minecraft:/, '')
      const rawScaffoldParam = String(params.scaffoldBlock || 'auto').trim().toLowerCase().replace(/^minecraft:/, '')
      const explicitScaffold = (rawScaffoldParam && rawScaffoldParam !== 'auto') ? rawScaffoldParam : null
      const defaultOffset = isClimbOnly ? 4 : 4
      const rawOffset = params.heightOffset != null ? Number(params.heightOffset) : defaultOffset
      const heightOffset = Math.max(isClimbOnly ? 1 : 0, Math.min(96, Math.floor(Number.isFinite(rawOffset) ? rawOffset : defaultOffset)))
      const clearObstacles = params.clearObstacles === true
      const useScaffold = isClimbOnly ? true : (params.useScaffold !== false)
      const intervalMs = Math.max(120, Math.min(700, Math.floor(Number(params.intervalMs) || 220)))

      if (!companion.feetPos) return { ok: false, error: 'El bot aun no tiene posicion en el mundo' }
      if (!/^[a-z0-9_]+$/.test(block)) return { ok: false, error: 'Bloque invalido; usa un ID simple como cobblestone, stone o oak_planks' }
      if (explicitScaffold && !/^[a-z0-9_]+$/.test(explicitScaffold)) {
        return { ok: false, error: 'Bloque scaffold invalido; usa "auto" o un ID como cobblestone, dirt o oak_planks' }
      }
      if (!isClimbOnly && (width < 1 || width > 128 || height < 1 || height > 48 || !cells.length || cells.length > 1500)) {
        return { ok: false, error: 'Lienzo invalido: maximo 128 x 48 y 1500 pixeles encendidos' }
      }

      const startPos = { ...companion.feetPos }
      world.verifyAt(startPos)
      if (!world.isReady) return { ok: false, error: 'Espera a que cargue el terreno alrededor del bot' }

      let initialScaffoldBlock = null
      if (useScaffold) {
        if (explicitScaffold) {
          if (countInventoryBlock(explicitScaffold) === 0) {
            return { ok: false, error: 'El bot no tiene ' + explicitScaffold + ' en inventario para usar de scaffold' }
          }
          initialScaffoldBlock = explicitScaffold
        } else {
          initialScaffoldBlock = pickAutoScaffoldBlock(block, false)
          if (!initialScaffoldBlock && !isPreciousBlockName(block) && countInventoryBlock(block) > 0) {
            initialScaffoldBlock = block
          }
          if (!initialScaffoldBlock) {
            return {
              ok: false,
              error: 'No hay otro bloque en inventario (ej. piedra, tierra, madera) para subir/scaffold sin gastar ' + block
            }
          }
        }
      }

      const totalBlockCount = countInventoryBlock(block)
      if (!isClimbOnly && totalBlockCount === 0) {
        return { ok: false, error: 'Inventario actualizado: el bot no tiene ' + block + ' en ninguna ranura (0-35)' }
      }

      const cleanCells = []
      const seenCells = new Set()
      if (!isClimbOnly) {
        for (const cell of cells) {
          const col = Math.floor(Number(Array.isArray(cell) ? cell[0] : cell && cell.col))
          const row = Math.floor(Number(Array.isArray(cell) ? cell[1] : cell && cell.row))
          if (!Number.isFinite(col) || !Number.isFinite(row) || col < 0 || col >= width || row < 0 || row >= height) continue
          const key = col + ',' + row
          if (seenCells.has(key)) continue
          seenCells.add(key)
          cleanCells.push({ col, row })
        }
        if (!cleanCells.length) return { ok: false, error: 'El lienzo no tiene pixeles encendidos' }
      }

      const yawDeg = Math.round((Number(companion.botYaw) || 0) / 90) * 90
      const yawRad = yawDeg * Math.PI / 180
      const fwdX = Math.round(-Math.sin(yawRad))
      const fwdZ = Math.round(Math.cos(yawRad))
      const rightX = -fwdZ
      const rightZ = fwdX

      const startFeetY = Math.floor(startPos.y + 0.05)
      const towerX = Math.floor(startPos.x)
      const towerZ = Math.floor(startPos.z)
      const yBottom = startFeetY + heightOffset
      const yTop = isClimbOnly ? yBottom : (yBottom + height - 1)
      if (yTop > 319 || yBottom < -64) return { ok: false, error: 'La altura queda fuera del limite vertical del mundo' }

      const centerOffset = Math.floor((width - 1) / 2)
      const buildCells = cleanCells
        .map(({ col, row }) => ({
          x: towerX + fwdX * 2 + rightX * (col - centerOffset),
          y: yTop - row,
          z: towerZ + fwdZ * 2 + rightZ * (col - centerOffset),
          col,
          row,
          done: false
        }))
        .sort((a, b) => (a.y - b.y) || (Math.abs(a.col - centerOffset) - Math.abs(b.col - centerOffset)))

      const uniquePositions = new Set()
      for (const cell of buildCells) {
        const key = cell.x + ',' + cell.y + ',' + cell.z
        if (uniquePositions.has(key)) return { ok: false, error: 'La orientacion del mural junta dos pixeles en el mismo bloque' }
        uniquePositions.add(key)
      }

      if (isClimbOnly) {
        const totalScaffoldAvail = explicitScaffold ? countInventoryBlock(explicitScaffold) : countOtherScaffoldBlocks(block)
        const avail = Math.max(totalScaffoldAvail, countInventoryBlock(initialScaffoldBlock))
        if (avail < heightOffset) {
          return { ok: false, error: 'El bot necesita al menos ' + heightOffset + ' bloques de scaffold (' + initialScaffoldBlock + '); tiene ' + avail }
        }
      } else {
        if (totalBlockCount < buildCells.length) {
          return { ok: false, error: 'El bot necesita al menos ' + buildCells.length + ' bloques ' + block + ' para escribir; tiene ' + totalBlockCount }
        }
        if (useScaffold) {
          const otherCount = explicitScaffold ? countInventoryBlock(explicitScaffold) : countOtherScaffoldBlocks(block)
          if (otherCount < heightOffset) {
            addLog('info', 'Constructor aviso: tiene ' + otherCount + ' bloques para scaffold (' + initialScaffoldBlock + '); subir ' + heightOffset + 'b + pasarela podria pedir mas')
          }
        }
      }

      const directions = [
        { dx: 0, dy: 1, dz: 0, face: 1, click: { x: 0.5, y: 1, z: 0.5 } },
        { dx: 0, dy: -1, dz: 0, face: 0, click: { x: 0.5, y: 0, z: 0.5 } },
        { dx: 1, dy: 0, dz: 0, face: 5, click: { x: 1, y: 0.5, z: 0.5 } },
        { dx: -1, dy: 0, dz: 0, face: 4, click: { x: 0, y: 0.5, z: 0.5 } },
        { dx: 0, dy: 0, dz: 1, face: 3, click: { x: 0.5, y: 0.5, z: 1 } },
        { dx: 0, dy: 0, dz: -1, face: 2, click: { x: 0.5, y: 0.5, z: 0 } }
      ]

      // En modo sin scaffold, verificar terreno y apoyo estatico desde la posicion actual
      if (!isClimbOnly && !useScaffold) {
        const pendingCheck = buildCells.slice()
        const reachableSet = new Set()
        while (pendingCheck.length) {
          let plannedAt = -1
          for (let i = 0; i < pendingCheck.length && plannedAt < 0; i++) {
            const target = pendingCheck[i]
            for (const dir of directions) {
              const sx = target.x - dir.dx
              const sy = target.y - dir.dy
              const sz = target.z - dir.dz
              const supportKey = sx + ',' + sy + ',' + sz
              const reach = Math.hypot((sx + 0.5) - startPos.x, (sy + 0.5) - (startPos.y + EYE_HEIGHT), (sz + 0.5) - startPos.z)
              if (reach > 6.5) continue
              if (reachableSet.has(supportKey)) { plannedAt = i; break }
              const supportInfo = world.getBlockInfo(sx, sy, sz)
              const supportWillBeCleared = clearObstacles && uniquePositions.has(supportKey)
              if (!supportWillBeCleared && supportInfo && supportInfo.solid && !world.isHazardAt(sx, sy, sz)) {
                plannedAt = i
                break
              }
            }
          }
          if (plannedAt < 0) {
            return { ok: false, error: 'Sin scaffold activo no se pueden apoyar/alcanzar los pixeles desde aqui. Activa "Subir con scaffold en los pies".' }
          }
          const planned = pendingCheck.splice(plannedAt, 1)[0]
          reachableSet.add(planned.x + ',' + planned.y + ',' + planned.z)
        }
      }

      if (companion.tpMineBreakJob) {
        return { ok: false, error: 'El bot ya esta minando otro bloque; espera a que termine antes de construir' }
      }

      const job = {
        mode: isClimbOnly ? 'climb' : 'pixels',
        phase: (useScaffold && heightOffset > 0) ? 'climbing' : 'building',
        block,
        scaffoldBlock: initialScaffoldBlock,
        explicitScaffold,
        preferredSlot: null,
        scaffoldPreferredSlot: null,
        cells: buildCells,
        total: buildCells.length,
        placedCount: 0,
        climbed: 0,
        targetClimb: useScaffold ? heightOffset : 0,
        scaffoldPlaced: 0,
        startFeetY,
        yBottom,
        yTop,
        towerX,
        towerZ,
        fwdX,
        fwdZ,
        rightX,
        rightZ,
        useScaffold,
        clearObstacles,
        pillarTask: (useScaffold && heightOffset > 0)
          ? { colX: towerX, colZ: towerZ, targetY: yBottom, placedAtY: null, awaitUntil: 0, retries: 0, startStandY: startFeetY }
          : null,
        breakingTarget: null,
        breakingForBuild: false,
        awaiting: null,
        awaitUntil: 0,
        awaitRetries: 0,
        moveWaitUntil: 0,
        lastStepAt: 0,
        aimedKey: null,
        skippedCount: 0,
        blockedScaffold: new Map()
      }

      pixelBuildQueue = job
      companion.lastPixelBuildSummary = null
      companion.attackTarget = null
      squadCombatIntel.delete(account)

      const finishJob = (phase, errorMsg = null) => {
        if (pixelBuildQueue !== job) return
        if (pixelBuildTimer) { clearTimeout(pixelBuildTimer); pixelBuildTimer = null }
        pixelBuildQueue = null
        companion.walkTarget = null
        companion.predictedBlocks.clear()
        if (!companion.constructorFormation) {
          companion.attackPausedUntil = Math.max(companion.attackPausedUntil || 0, Date.now() + 15000)
        }
        if (job.breakingForBuild && companion.tpMineBreakJob) abortBreakJob()
        companion.lastPixelBuildSummary = {
          active: false,
          mode: job.mode,
          phase,
          block: job.block,
          scaffoldBlock: job.scaffoldBlock || null,
          placed: job.placedCount,
          total: job.total,
          climbed: job.climbed,
          targetClimb: job.targetClimb,
          scaffoldPlaced: job.scaffoldPlaced,
          yBottom: job.yBottom,
          yTop: job.yTop,
          error: errorMsg
        }
        if (errorMsg) {
          state.lastAction = 'Constructor: ' + errorMsg
          addLog('error', 'Constructor detenido: ' + errorMsg)
        } else if (job.mode === 'climb') {
          state.lastAction = 'Scaffold completado: +' + job.climbed + ' bloques (Y=' + Math.floor((companion.feetPos && companion.feetPos.y) || job.yBottom) + ')'
          addLog('info', 'Scaffold completado: subio ' + job.climbed + '/' + job.targetClimb + ' bloques con ' + (job.scaffoldBlock || job.block))
        } else {
          const skipTxt = job.skippedCount > 0 ? (', ' + job.skippedCount + ' saltados') : ''
          state.lastAction = 'Constructor: completado ' + job.placedCount + '/' + job.total + ' (scaffold +' + job.scaffoldPlaced + ')'
          addLog('info', 'Constructor completado: ' + job.placedCount + '/' + job.total + ' bloques ' + job.block + skipTxt + ' (subida ' + job.climbed + 'b, scaffold ' + job.scaffoldPlaced + 'b con ' + (job.scaffoldBlock || job.block) + ')')
        }
      }

      const ensureScaffoldBlockSlot = () => {
        const avoidBuild = job.preferredSlot != null ? [job.preferredSlot] : []
        if (job.scaffoldBlock) {
          const curCheck = ensureBuildBlockSlot(job.scaffoldBlock, job.scaffoldPreferredSlot, avoidBuild)
          if (curCheck.status === 'ready' || curCheck.status === 'moving') {
            if (curCheck.status === 'ready') job.scaffoldPreferredSlot = curCheck.slot
            return curCheck
          }
        }
        if (!job.explicitScaffold) {
          const nextAuto = pickAutoScaffoldBlock(job.block, !isPreciousBlockName(job.block))
          if (nextAuto) {
            if (nextAuto !== job.scaffoldBlock) {
              job.scaffoldBlock = nextAuto
              job.scaffoldPreferredSlot = null
              addLog('info', 'Constructor: usando ' + nextAuto + ' del inventario para scaffold (reservando ' + job.block + ')')
            }
            const nextCheck = ensureBuildBlockSlot(nextAuto, job.scaffoldPreferredSlot, avoidBuild)
            if (nextCheck.status === 'ready') job.scaffoldPreferredSlot = nextCheck.slot
            return nextCheck
          }
        }
        return { status: 'empty' }
      }

      const ensureAimedAt = (sx, sy, sz, curBx, curStandY, curBz, delayMs = 65) => {
        const key = sx + ',' + sy + ',' + sz
        if (job.aimedKey === key) return true
        job.aimedKey = key
        companion.lookTarget = { x: sx + 0.5, y: sy + 0.5, z: sz + 0.5, eyeOffset: 0 }
        companion.walkTarget = { x: curBx + 0.5, y: curStandY, z: curBz + 0.5, scaffoldHold: true, sneak: true }
        pixelBuildTimer = setTimeout(sendNext, delayMs)
        return false
      }

      const sendPlacePacket = (sx, sy, sz, tx, ty, tz, dir, itemSlot, itemObj, supportInfo, predictSolid = false) => {
        const curPos = companion.feetPos || startPos
        companion.selectedSlot = itemSlot
        companion.weaponSlot = null
        companion.lookTarget = { x: sx + 0.5, y: sy + 0.5, z: sz + 0.5, eyeOffset: 0 }
        job.aimedKey = null
        try {
          client.queue('mob_equipment', {
            runtime_entity_id: BigInt(companion.botRuntimeId || 0),
            item: toWireItem(itemObj),
            slot: itemSlot,
            selected_slot: itemSlot,
            window_id: 'inventory'
          })
          client.queue('inventory_transaction', {
            transaction: {
              legacy: { legacy_request_id: 0 },
              transaction_type: 'item_use',
              actions: [],
              transaction_data: {
                action_type: 'click_block',
                trigger_type: 'player_input',
                block_position: { x: sx, y: sy, z: sz },
                face: dir.face,
                hotbar_slot: itemSlot,
                hand: 'main_hand',
                held_item: toWireItem(itemObj),
                player_pos: { x: curPos.x, y: curPos.y + EYE_HEIGHT, z: curPos.z },
                click_pos: dir.click,
                block_runtime_id: (supportInfo && supportInfo.stateId) || 0,
                client_prediction: 'success',
                client_cooldown_state: 'off'
              }
            }
          })
          if (predictSolid) {
            companion.predictedBlocks.set(tx + ',' + ty + ',' + tz, Date.now() + 2800)
          }
          return true
        } catch (e) {
          finishJob('error', 'Fallo al enviar paquete de bloque: ' + String(e && e.message ? e.message : e))
          return false
        }
      }

      const isBlockSolidOrPredicted = (bx, by, bz) => {
        const info = world.getBlockInfo(bx, by, bz)
        if (info && info.solid) return { solid: true, info }
        const pExp = companion.predictedBlocks.get(bx + ',' + by + ',' + bz)
        if (pExp && Date.now() <= pExp) return { solid: true, info: info || { name: job.scaffoldBlock || job.block, stateId: 0, solid: true } }
        return { solid: false, info }
      }

      const stepPillarTask = (task) => {
        const curPos = companion.feetPos
        const curStandY = Math.floor(curPos.y + 0.05)

        // Si ya termino de esperar confirmacion de bloque puesto debajo de los pies
        if (task.placedAtY != null) {
          const placedInfo = world.getBlockInfo(task.colX, task.placedAtY, task.colZ)
          if (placedInfo && placedInfo.solid) {
            const confirmedY = task.placedAtY
            task.placedAtY = null
            task.jumpBaseY = null
            task.retries = 0
            if (job.mode === 'climb' || job.phase === 'climbing') {
              job.climbed = Math.min(job.targetClimb, Math.max(job.climbed + 1, (confirmedY + 1) - job.startFeetY))
            }
            job.scaffoldPlaced += 1
            if (Math.floor(companion.feetPos.y + 0.05) >= task.targetY) {
              companion.walkTarget = { x: task.colX + 0.5, y: task.targetY, z: task.colZ + 0.5, scaffoldHold: true, sneak: true }
              return 'done'
            }
            pixelBuildTimer = setTimeout(sendNext, 90)
            return 'wait'
          }
          if (Date.now() < task.awaitUntil) {
            companion.predictedBlocks.set(task.colX + ',' + task.placedAtY + ',' + task.colZ, Date.now() + 2200)
            companion.walkTarget = { x: task.colX + 0.5, y: task.placedAtY + 1, z: task.colZ + 0.5, scaffoldHold: true, sneak: true }
            pixelBuildTimer = setTimeout(sendNext, 60)
            return 'wait'
          }
          // Timeout sin confirmacion del servidor: liberar suelo predicho y esperar aterrizar antes de reintentar
          task.retries += 1
          companion.predictedBlocks.delete(task.colX + ',' + task.placedAtY + ',' + task.colZ)
          task.placedAtY = null
          task.jumpBaseY = null
          task.waitLandUntil = Date.now() + 350
          if (task.retries > 4) {
            finishJob('error', 'Servidor no confirmo el scaffold bajo los pies en (' + task.colX + ',' + curStandY + ',' + task.colZ + ')')
            return 'abort'
          }
        }

        // Guard anti-asfixia: si el bot quedo con los pies dentro de un bloque solido, subir al tope si arriba esta libre
        const feetInsideBlock = world.getBlockInfo(task.colX, curStandY, task.colZ)
        if (feetInsideBlock && feetInsideBlock.solid) {
          const up1 = world.getBlockInfo(task.colX, curStandY + 1, task.colZ)
          const up2 = world.getBlockInfo(task.colX, curStandY + 2, task.colZ)
          if (up1 && !up1.solid && up2 && !up2.solid) {
            companion.feetPos.y = curStandY + 1
            companion.velY = 0
            companion.onGround = true
            task.jumpBaseY = null
            companion.walkTarget = { x: task.colX + 0.5, y: curStandY + 1, z: task.colZ + 0.5, scaffoldHold: true, sneak: true }
            pixelBuildTimer = setTimeout(sendNext, 90)
            return 'wait'
          }
          finishJob('error', 'El bot quedo dentro de ' + feetInsideBlock.name + ' sin espacio arriba en (' + task.colX + ',' + curStandY + ',' + task.colZ + ')')
          return 'abort'
        }

        if (curStandY >= task.targetY && companion.onGround) {
          companion.walkTarget = { x: task.colX + 0.5, y: curStandY, z: task.colZ + 0.5, scaffoldHold: true, sneak: true }
          return 'done'
        }

        if (task.waitLandUntil && Date.now() < task.waitLandUntil) {
          companion.walkTarget = { x: task.colX + 0.5, y: curStandY, z: task.colZ + 0.5, scaffoldHold: true, sneak: true }
          pixelBuildTimer = setTimeout(sendNext, 50)
          return 'wait'
        }

        // Verificar que haya espacio libre para saltar (+1 y +2 arriba)
        const bodyClearY = curStandY + 1
        const headClearY = curStandY + 2
        const bodyInfo = world.getBlockInfo(task.colX, bodyClearY, task.colZ)
        const headInfo = world.getBlockInfo(task.colX, headClearY, task.colZ)
        if (!headInfo || !bodyInfo) {
          finishJob('error', 'Terreno no cargado sobre el bot en (' + task.colX + ',' + headClearY + ',' + task.colZ + ')')
          return 'abort'
        }
        const obstacleInfo = bodyInfo.solid ? { ...bodyInfo, oy: bodyClearY } : (headInfo.solid ? { ...headInfo, oy: headClearY } : null)
        if (obstacleInfo) {
          if (!job.clearObstacles) {
            finishJob('error', 'Hay un bloque arriba (' + obstacleInfo.name + ') en (' + task.colX + ',' + obstacleInfo.oy + ',' + task.colZ + '); activa "Quitar bloques que estorban"')
            return 'abort'
          }
          if (!isBreakableTunnelBlock(obstacleInfo) || world.isHazardAround(task.colX, obstacleInfo.oy, task.colZ)) {
            finishJob('error', 'Bloque protegido o peligroso sobre el bot en (' + task.colX + ',' + obstacleInfo.oy + ',' + task.colZ + ')')
            return 'abort'
          }
          job.breakingForBuild = true
          companion.walkTarget = { x: task.colX + 0.5, y: curStandY, z: task.colZ + 0.5, scaffoldHold: true, sneak: true }
          const br = tickBlockBreak({ x: task.colX, y: obstacleInfo.oy, z: task.colZ, stateId: obstacleInfo.stateId || 0 }, false)
          if (br === 'done') {
            job.breakingForBuild = false
            pixelBuildTimer = setTimeout(sendNext, 80)
            return 'wait'
          }
          if (br === 'abort' || br === 'protected') {
            finishJob('error', 'No se pudo romper el techo ' + obstacleInfo.name + ' sobre el scaffold')
            return 'abort'
          }
          pixelBuildTimer = setTimeout(sendNext, 80)
          return 'wait'
        }

        const scaffoldSlotCheck = ensureScaffoldBlockSlot()
        if (scaffoldSlotCheck.status === 'moving') {
          pixelBuildTimer = setTimeout(sendNext, scaffoldSlotCheck.moved === false ? 320 : 220)
          return 'wait'
        }
        if (scaffoldSlotCheck.status === 'empty') {
          finishJob('error', 'Se agotaron los bloques de scaffold en inventario (se protegio ' + job.block + ')')
          return 'abort'
        }
        job.scaffoldPreferredSlot = scaffoldSlotCheck.slot

        const centerX = task.colX + 0.5
        const centerZ = task.colZ + 0.5
        const horizDist = Math.hypot(centerX - curPos.x, centerZ - curPos.z)
        if (horizDist > 0.22) {
          companion.walkTarget = { x: centerX, y: curStandY, z: centerZ, scaffoldHold: true, sneak: true }
          companion.lookTarget = { x: centerX, y: curStandY - 0.5, z: centerZ, eyeOffset: 0 }
          state.lastAction = 'Constructor: centrando para subir scaffold (' + job.climbed + '/' + job.targetClimb + ')'
          pixelBuildTimer = setTimeout(sendNext, 60)
          return 'wait'
        }

        // Saltar cuando este en el suelo y fijar jumpBaseY para colocar exactamente 1 bloque por salto
        if (companion.onGround) {
          task.jumpBaseY = curStandY
          companion.walkTarget = { x: centerX, y: curStandY, z: centerZ, scaffoldHold: true, wantJump: true }
          companion.lookTarget = { x: centerX, y: curStandY - 1, z: centerZ, eyeOffset: 0 }
          pixelBuildTimer = setTimeout(sendNext, 45)
          return 'wait'
        }

        if (task.jumpBaseY == null) {
          pixelBuildTimer = setTimeout(sendNext, 45)
          return 'wait'
        }

        const placeY = task.jumpBaseY
        const supportY = placeY - 1
        if (curPos.y >= placeY + 1.12 && placeY < task.targetY && Date.now() >= (task.placeCooldownUntil || 0)) {
          const targetInfo = world.getBlockInfo(task.colX, placeY, task.colZ)
          const supportCheck = isBlockSolidOrPredicted(task.colX, supportY, task.colZ)
          if (targetInfo && !targetInfo.solid && supportCheck.solid) {
            const topDir = directions[0] // face: 1 (+Y)
            const sent = sendPlacePacket(
              task.colX, supportY, task.colZ,
              task.colX, placeY, task.colZ,
              topDir, scaffoldSlotCheck.slot, scaffoldSlotCheck.item, supportCheck.info, true
            )
            if (!sent) return 'abort'
            task.placedAtY = placeY
            task.jumpBaseY = null
            task.awaitUntil = Date.now() + 1500
            task.placeCooldownUntil = Date.now() + 340
            companion.walkTarget = { x: centerX, y: placeY + 1, z: centerZ, scaffoldHold: true, sneak: true }
            state.lastAction = 'Constructor: subiendo scaffold ' + Math.min(job.targetClimb, job.climbed + 1) + '/' + job.targetClimb
            pixelBuildTimer = setTimeout(sendNext, 70)
            return 'wait'
          }
        }

        pixelBuildTimer = setTimeout(sendNext, 45)
        return 'wait'
      }

      const sendNext = () => {
        if (pixelBuildQueue !== job) return
        if (!client || client._closed || !['joined', 'teleporting', 'transferring'].includes(state.status)) {
          finishJob('error', 'Bot desconectado durante la construccion')
          return
        }
        const curPos = companion.feetPos
        if (!curPos) {
          finishJob('error', 'El bot perdio su posicion en el mundo')
          return
        }

        // 1. Si hay un bloque obstaculo siendo minado
        if (job.breakingTarget) {
          job.breakingForBuild = true
          const br = tickBlockBreak(job.breakingTarget, false)
          if (br === 'done') {
            job.breakingTarget = null
            job.breakingForBuild = false
            pixelBuildTimer = setTimeout(sendNext, 90)
            return
          }
          if (br === 'abort' || br === 'protected') {
            const obs = job.breakingTarget
            job.breakingTarget = null
            job.breakingForBuild = false
            finishJob('error', 'No se pudo despejar el bloque en (' + obs.x + ',' + obs.y + ',' + obs.z + ')')
            return
          }
          pixelBuildTimer = setTimeout(sendNext, 90)
          return
        }

        // 2. Si estamos esperando confirmacion de bloque colocado (mural o scaffold lateral)
        if (job.awaiting) {
          const aw = job.awaiting
          const placedInfo = world.getBlockInfo(aw.x, aw.y, aw.z)
          const confirmed = placedInfo && (aw.isScaffold ? placedInfo.solid : (placedInfo.name === job.block || placedInfo.solid))
          if (confirmed) {
            job.awaiting = null
            job.awaitRetries = 0
            if (aw.isScaffold) {
              job.scaffoldPlaced += 1
              state.lastAction = 'Constructor: scaffold en pies (' + job.placedCount + '/' + job.total + ')'
            } else {
              if (aw.cell) aw.cell.done = true
              job.placedCount += 1
              state.lastAction = 'Constructor: ' + job.placedCount + '/' + job.total + ' bloques'
            }
          } else if (Date.now() < job.awaitUntil) {
            pixelBuildTimer = setTimeout(sendNext, 90)
            return
          } else {
            job.awaitRetries = (job.awaitRetries || 0) + 1
            companion.predictedBlocks.delete(aw.x + ',' + aw.y + ',' + aw.z)
            if (!aw.refreshedSubchunk) {
              aw.refreshedSubchunk = true
              try {
                const scKey = (aw.x >> 4) + ',' + (aw.y >> 4) + ',' + (aw.z >> 4)
                companion.requestedSubchunks.delete(scKey)
                requestNearbySubchunks(client, false)
              } catch (e) {}
            }
            if (job.awaitRetries <= 1) {
              job.awaiting = null
              pixelBuildTimer = setTimeout(sendNext, 180)
              return
            }
            // No abortar toda la obra por 1 bloque: enfriar este bloque/ruta y seguir con el de al lado
            job.awaiting = null
            job.awaitRetries = 0
            if (aw.isScaffold) {
              job.blockedScaffold.set(aw.x + ',' + aw.y + ',' + aw.z, Date.now() + 5000)
              if (aw.targetCell) {
                aw.targetCell.failCount = (aw.targetCell.failCount || 0) + 1
                if (aw.targetCell.failCount >= 4) {
                  aw.targetCell.skipped = true
                  job.skippedCount += 1
                } else {
                  aw.targetCell.retryAfter = Date.now() + 5500
                }
              }
              addLog('info', 'Constructor: bloque (' + aw.x + ',' + aw.y + ',' + aw.z + ') sin confirmacion, avanzando al lado')
            } else if (aw.cell) {
              aw.cell.failCount = (aw.cell.failCount || 0) + 1
              if (aw.cell.failCount >= 3) {
                aw.cell.skipped = true
                job.skippedCount += 1
              } else {
                aw.cell.retryAfter = Date.now() + 6000
              }
              addLog('info', 'Constructor: saltando pixel (' + aw.x + ',' + aw.y + ',' + aw.z + ') para seguir al lado')
            }
            pixelBuildTimer = setTimeout(sendNext, 110)
            return
          }
        }

        // 3. Fase de subida inicial (pillar bajo los pies hasta altura pedida)
        if (job.pillarTask) {
          const pRes = stepPillarTask(job.pillarTask)
          if (pRes === 'wait' || pRes === 'abort') return
          if (pRes === 'done') {
            job.pillarTask = null
            if (job.mode === 'climb') {
              finishJob('done', null)
              return
            }
            job.phase = 'building'
            addLog('info', 'Constructor: altura alcanzada (Y=' + Math.floor(curPos.y + 0.05) + '), iniciando construccion con scaffold')
          }
        }

        // 4. Sincronizar celdas ya existentes en el mundo
        for (const c of job.cells) {
          if (c.done) continue
          const info = world.getBlockInfo(c.x, c.y, c.z)
          if (info && info.name === job.block) {
            c.done = true
            c.skipped = false
            job.placedCount += 1
          }
        }
        const pendingCells = job.cells.filter(c => !c.done && !c.skipped)
        if (!pendingCells.length) {
          finishJob('done', null)
          return
        }

        const nowMs = Date.now()
        const readyPendingCells = pendingCells.filter(c => !c.retryAfter || nowMs >= c.retryAfter)
        const activeCells = readyPendingCells.length ? readyPendingCells : pendingCells

        // 5. Buscar un pixel inmediatamente colocable desde la posicion viva actual
        const curBx = Math.floor(curPos.x)
        const curStandY = Math.floor(curPos.y + 0.05)
        const curBz = Math.floor(curPos.z)
        const maxReach = job.useScaffold ? 4.8 : 6.5

        let placement = null
        let obstacleToBreak = null
        for (const target of activeCells) {
          const targetInfo = world.getBlockInfo(target.x, target.y, target.z)
          if (!targetInfo) continue
          if (targetInfo.solid) {
            if (targetInfo.name === job.block) {
              target.done = true
              job.placedCount += 1
              continue
            }
            if (!job.clearObstacles) {
              target.skipped = true
              job.skippedCount += 1
              addLog('info', 'Constructor: obstaculo ' + targetInfo.name + ' en (' + target.x + ',' + target.y + ',' + target.z + '), siguiendo al lado')
              continue
            }
            if (!isBreakableTunnelBlock(targetInfo) || world.isHazardAround(target.x, target.y, target.z)) {
              target.skipped = true
              job.skippedCount += 1
              continue
            }
            const breakReach = Math.hypot((target.x + 0.5) - curPos.x, (target.y + 0.5) - (curPos.y + EYE_HEIGHT), (target.z + 0.5) - curPos.z)
            if (breakReach <= 4.8) {
              obstacleToBreak = { x: target.x, y: target.y, z: target.z, stateId: targetInfo.stateId || 0 }
              break
            }
            continue
          }
          // Evitar encerrarse colocando un bloque dentro de los propios pies o cabeza
          if (target.x === curBx && target.z === curBz && (target.y === curStandY || target.y === curStandY + 1)) {
            continue
          }
          for (const dir of directions) {
            const sx = target.x - dir.dx
            const sy = target.y - dir.dy
            const sz = target.z - dir.dz
            const supportInfo = world.getBlockInfo(sx, sy, sz)
            if (!supportInfo || !supportInfo.solid || world.isHazardAt(sx, sy, sz)) continue
            const reach = Math.hypot((sx + 0.5) - curPos.x, (sy + 0.5) - (curPos.y + EYE_HEIGHT), (sz + 0.5) - curPos.z)
            if (reach > maxReach) continue
            placement = { target, supportInfo, sx, sy, sz, dir, isScaffold: false }
            break
          }
          if (placement) break
        }

        if (obstacleToBreak) {
          job.breakingTarget = obstacleToBreak
          pixelBuildTimer = setTimeout(sendNext, 80)
          return
        }

        if (placement) {
          const avoidScaffoldSlot = job.scaffoldPreferredSlot != null ? [job.scaffoldPreferredSlot] : []
          const buildSlotCheck = ensureBuildBlockSlot(job.block, job.preferredSlot, avoidScaffoldSlot)
          if (buildSlotCheck.status === 'moving') {
            pixelBuildTimer = setTimeout(sendNext, buildSlotCheck.moved === false ? 320 : 220)
            return
          }
          if (buildSlotCheck.status === 'empty') {
            finishJob('error', 'Se agotaron los bloques ' + job.block + ' (' + job.placedCount + '/' + job.total + ' colocados)')
            return
          }
          job.preferredSlot = buildSlotCheck.slot
          job.phase = 'building'
          if (!ensureAimedAt(placement.sx, placement.sy, placement.sz, curBx, curStandY, curBz, 65)) return
          companion.walkTarget = { x: curBx + 0.5, y: curStandY, z: curBz + 0.5, scaffoldHold: true, sneak: true }
          const sent = sendPlacePacket(
            placement.sx, placement.sy, placement.sz,
            placement.target.x, placement.target.y, placement.target.z,
            placement.dir, buildSlotCheck.slot, buildSlotCheck.item, placement.supportInfo, false
          )
          if (!sent) return
          job.awaiting = { x: placement.target.x, y: placement.target.y, z: placement.target.z, cell: placement.target, isScaffold: false }
          job.awaitUntil = Date.now() + 2600
          state.lastAction = 'Constructor: escribiendo ' + (job.placedCount + 1) + '/' + job.total + ' (' + job.block + ')'
          pixelBuildTimer = setTimeout(sendNext, intervalMs)
          return
        }

        if (!job.useScaffold) {
          finishJob('error', 'Quedan ' + pendingCells.length + ' pixeles fuera de alcance o sin apoyo')
          return
        }

        // 7. Mecanica Scaffold bajo los pies para alcanzar pixeles altos, lejanos o sin pared de apoyo
        job.phase = 'scaffolding'
        const isScaffoldBlocked = (bx, by, bz) => {
          const until = job.blockedScaffold.get(bx + ',' + by + ',' + bz)
          return !!(until && Date.now() < until)
        }

        const nextTarget = activeCells.slice().sort((a, b) => {
          if (a.y !== b.y) return a.y - b.y
          const da = Math.hypot(a.x - curPos.x, a.z - curPos.z)
          const db = Math.hypot(b.x - curPos.x, b.z - curPos.z)
          return da - db
        })[0]

        // Posicion ideal en la pasarela scaffold (1 bloque detras del mural)
        const goalCatX = nextTarget.x - job.fwdX
        const goalCatZ = nextTarget.z - job.fwdZ

        // Si el bot sigue sobre la columna de inicio (0 pasos adelante) o lejos horizontalmente, caminar/extender pasarela en los pies
        if (curBx !== goalCatX || curBz !== goalCatZ) {
          // Calcular siguiente paso hacia goalCatX, goalCatZ (priorizar salir al eje de pasarela forward=1)
          const catLineAnchorX = job.towerX + job.fwdX
          const catLineAnchorZ = job.towerZ + job.fwdZ
          const curFwdProj = (curBx - job.towerX) * job.fwdX + (curBz - job.towerZ) * job.fwdZ
          let stepX = curBx
          let stepZ = curBz
          if (curFwdProj < 1) {
            stepX = catLineAnchorX
            stepZ = catLineAnchorZ
          } else {
            const dxGoal = goalCatX - curBx
            const dzGoal = goalCatZ - curBz
            if (Math.abs(dxGoal) >= Math.abs(dzGoal) && dxGoal !== 0) {
              stepX = curBx + Math.sign(dxGoal)
            } else if (dzGoal !== 0) {
              stepZ = curBz + Math.sign(dzGoal)
            }
          }

          // Verificar si el espacio en stepX, stepZ esta libre para caminar
          const stepBody1 = world.getBlockInfo(stepX, curStandY, stepZ)
          const stepBody2 = world.getBlockInfo(stepX, curStandY + 1, stepZ)
          if ((stepBody1 && stepBody1.solid) || (stepBody2 && stepBody2.solid)) {
            if (job.clearObstacles) {
              const blk = (stepBody2 && stepBody2.solid) ? stepBody2 : stepBody1
              if (isBreakableTunnelBlock(blk) && !world.isHazardAround(stepX, blk.y, stepZ)) {
                job.breakingTarget = { x: stepX, y: blk.y, z: stepZ, stateId: blk.stateId || 0 }
                pixelBuildTimer = setTimeout(sendNext, 80)
                return
              }
            }
          }

          const floorCheck = isBlockSolidOrPredicted(stepX, curStandY - 1, stepZ)
          if (!floorCheck.solid) {
            const scSlotCheck = ensureScaffoldBlockSlot()
            if (scSlotCheck.status === 'moving') {
              pixelBuildTimer = setTimeout(sendNext, scSlotCheck.moved === false ? 320 : 220)
              return
            }
            if (scSlotCheck.status === 'empty') {
              finishJob('error', 'Se agotaron los bloques para scaffold en los pies (se protegio ' + job.block + ')')
              return
            }
            // Colocar bloque scaffold bajo los pies en (stepX, curStandY - 1, stepZ)
            let placedFloor = false
            if (!isScaffoldBlocked(stepX, curStandY - 1, stepZ)) {
              for (const dir of directions) {
                const sx = stepX - dir.dx
                const sy = (curStandY - 1) - dir.dy
                const sz = stepZ - dir.dz
                const sup = isBlockSolidOrPredicted(sx, sy, sz)
                if (!sup.solid) continue
                const reach = Math.hypot((sx + 0.5) - curPos.x, (sy + 0.5) - (curPos.y + EYE_HEIGHT), (sz + 0.5) - curPos.z)
                if (reach > 4.8) continue
                if (!ensureAimedAt(sx, sy, sz, curBx, curStandY, curBz, 65)) return
                companion.walkTarget = { x: curBx + 0.5, y: curStandY, z: curBz + 0.5, scaffoldHold: true, sneak: true }
                const sent = sendPlacePacket(sx, sy, sz, stepX, curStandY - 1, stepZ, dir, scSlotCheck.slot, scSlotCheck.item, sup.info, true)
                if (!sent) return
                job.awaiting = { x: stepX, y: curStandY - 1, z: stepZ, isScaffold: true, targetCell: nextTarget }
                job.awaitUntil = Date.now() + 2400
                state.lastAction = 'Constructor: puente scaffold (' + job.scaffoldBlock + ')'
                placedFloor = true
                break
              }
            }
            if (placedFloor) {
              pixelBuildTimer = setTimeout(sendNext, intervalMs)
              return
            }
          } else {
            // Caminar sobre el scaffold recien puesto hacia (stepX + 0.5, curStandY, stepZ + 0.5)
            companion.walkTarget = { x: stepX + 0.5, y: curStandY, z: stepZ + 0.5, scaffoldHold: true, sneak: true }
            companion.lookTarget = { x: stepX + 0.5, y: curStandY, z: stepZ + 0.5, eyeOffset: 0.4 }
            if (!job.moveWaitUntil) job.moveWaitUntil = Date.now() + 2200
            if (Date.now() < job.moveWaitUntil) {
              state.lastAction = 'Constructor: avanzando sobre scaffold'
              pixelBuildTimer = setTimeout(sendNext, 75)
              return
            }
            job.moveWaitUntil = 0
          }
        }
        job.moveWaitUntil = 0

        // Centrar sobre el bloque actual antes de colocar apoyo lateral si acaba de pisar el borde
        if (curBx === goalCatX && curBz === goalCatZ) {
          const distFromCenter = Math.hypot((curBx + 0.5) - curPos.x, (curBz + 0.5) - curPos.z)
          if (distFromCenter > 0.34) {
            companion.walkTarget = { x: curBx + 0.5, y: curStandY, z: curBz + 0.5, scaffoldHold: true, sneak: true }
            pixelBuildTimer = setTimeout(sendNext, 65)
            return
          }
        }

        // Ya estamos cerca de la columna objetivo en la pasarela (goalCatX, goalCatZ)
        // Si el pixel queda muy alto (> curStandY + 3), subir mas con scaffold bajo los pies
        if (nextTarget.y > curStandY + 3) {
          const climbToY = Math.min(nextTarget.y - 1, curStandY + 3)
          job.pillarTask = { colX: curBx, colZ: curBz, targetY: climbToY, placedAtY: null, awaitUntil: 0, retries: 0, startStandY: curStandY }
          state.lastAction = 'Constructor: subiendo scaffold hacia fila superior'
          pixelBuildTimer = setTimeout(sendNext, 60)
          return
        }

        // Si nextTarget esta flotando sin bloque debajo (ej. primera fila a altura o pixel aislado), colocar bloque de apoyo scaffold debajo de nextTarget
        if (nextTarget.y > curStandY) {
          // Subir hasta nivel nextTarget.y para poder apoyar justo debajo en nextTarget.y - 1
          job.pillarTask = { colX: curBx, colZ: curBz, targetY: nextTarget.y, placedAtY: null, awaitUntil: 0, retries: 0, startStandY: curStandY }
          pixelBuildTimer = setTimeout(sendNext, 60)
          return
        }

        const underTargetY = nextTarget.y - 1
        const underInfo = world.getBlockInfo(nextTarget.x, underTargetY, nextTarget.z)
        if (underInfo && !underInfo.solid && !isScaffoldBlocked(nextTarget.x, underTargetY, nextTarget.z)) {
          const scSlotCheck = ensureScaffoldBlockSlot()
          if (scSlotCheck.status === 'moving') {
            pixelBuildTimer = setTimeout(sendNext, scSlotCheck.moved === false ? 320 : 220)
            return
          }
          if (scSlotCheck.status === 'empty') {
            finishJob('error', 'Se agotaron los bloques de apoyo scaffold (se protegio ' + job.block + ')')
            return
          }
          for (const dir of directions) {
            const sx = nextTarget.x - dir.dx
            const sy = underTargetY - dir.dy
            const sz = nextTarget.z - dir.dz
            const sup = isBlockSolidOrPredicted(sx, sy, sz)
            if (!sup.solid) continue
            const reach = Math.hypot((sx + 0.5) - curPos.x, (sy + 0.5) - (curPos.y + EYE_HEIGHT), (sz + 0.5) - curPos.z)
            if (reach > 4.8) continue
            if (!ensureAimedAt(sx, sy, sz, curBx, curStandY, curBz, 65)) return
            companion.walkTarget = { x: curBx + 0.5, y: curStandY, z: curBz + 0.5, scaffoldHold: true, sneak: true }
            const sent = sendPlacePacket(sx, sy, sz, nextTarget.x, underTargetY, nextTarget.z, dir, scSlotCheck.slot, scSlotCheck.item, sup.info, true)
            if (!sent) return
            job.awaiting = { x: nextTarget.x, y: underTargetY, z: nextTarget.z, isScaffold: true, targetCell: nextTarget }
            job.awaitUntil = Date.now() + 2400
            state.lastAction = 'Constructor: apoyo scaffold (' + job.scaffoldBlock + ')'
            pixelBuildTimer = setTimeout(sendNext, intervalMs)
            return
          }
        }

        // Si este pixel quedo sin ruta/apoyo temporal, enfriarlo y avanzar al de al lado
        nextTarget.failCount = (nextTarget.failCount || 0) + 1
        if (nextTarget.failCount >= 4) {
          nextTarget.skipped = true
          job.skippedCount += 1
          addLog('info', 'Constructor: omitiendo pixel sin ruta (' + nextTarget.x + ',' + nextTarget.y + ',' + nextTarget.z + ')')
        } else {
          nextTarget.retryAfter = Date.now() + 5000
          addLog('info', 'Constructor: moviendo al lado para continuar (' + job.placedCount + '/' + job.total + ')')
        }
        pixelBuildTimer = setTimeout(sendNext, 140)
      }

      state.lastAction = isClimbOnly
        ? ('Constructor: subiendo ' + heightOffset + ' bloques con ' + initialScaffoldBlock)
        : ('Constructor: iniciando (' + (heightOffset > 0 && useScaffold ? ('subir ' + heightOffset + 'b con ' + initialScaffoldBlock + ' + ') : '') + buildCells.length + ' ' + block + ')')
      addLog('info', isClimbOnly
        ? ('Scaffold: subiendo ' + heightOffset + ' bloques con ' + initialScaffoldBlock + ' (reservando ' + block + ')')
        : ('Constructor: ' + buildCells.length + ' bloques ' + block + ' desde Y=' + yBottom + ' hasta Y=' + yTop + (useScaffold ? (' (scaffold en pies con ' + initialScaffoldBlock + ')') : '')))
      sendNext()
      return {
        ok: true,
        mode: job.mode,
        queuedBlocks: buildCells.length,
        targetClimb: job.targetClimb,
        yBottom,
        yTop,
        block,
        scaffoldBlock: initialScaffoldBlock
      }
    }
    if (action === 'teleport') {
      const cmd = buildTeleportCommand(master)
      sendCommand(client, cmd)
      return { ok: true, command: cmd }
    }
    if (action === 'attackOnce') {
      attackTick()
      return { ok: true }
    }
    if (action === 'deliverOres') {
      const drops = countMinedDrops()
      companion.dropAllRequested = false
      companion.tpMineDeliverRequested = true
      companion.tpMineState = 'returning'
      addLog('info', 'TP-Mine: Solicitada entrega de ' + drops.totalCount + ' minerales a ' + (master || 'amo'))
      return { ok: true, pendingCount: drops.totalCount }
    }
    if (action === 'dropAll') {
      const inv = getInventorySnapshot().items
      companion.tpMineDeliverRequested = false
      companion.dropAllSkipSlots.clear()
      companion.dropSlotAttempts.clear()
      companion.dropAllLastAt = 0
      if (inv.length === 0) {
        companion.dropAllRequested = false
        return { ok: true, pendingStacks: 0 }
      }
      companion.dropAllRequested = true
      addLog('info', 'Inventario: Soltando ' + inv.length + ' stacks hacia ' + (master || 'amo'))
      return { ok: true, pendingStacks: inv.length }
    }
    if (action === 'cancelDropAll') {
      companion.dropAllRequested = false
      companion.walkTarget = null
      addLog('info', 'Inventario: Entrega cancelada')
      return { ok: true }
    }
    if (action === 'dropSlot') {
      const slot = parseInt(params && params.slot, 10)
      if (!Number.isInteger(slot) || slot < 0 || slot > 35) return { ok: false, error: 'Slot invalido' }
      const item = companion.inventory.get(slot)
      if (!item || !item.network_id) return { ok: false, error: 'Slot vacio' }
      const name = resolveItemName(item) || ('item_' + item.network_id)
      const count = Math.max(1, Number(item.count) || 1)
      const masterRid = findMasterRuntimeId()
      const masterPos = masterRid ? companion.positions.get(masterRid) : null
      const masterAt = masterRid ? (companion.posAt.get(masterRid) || 0) : 0
      const hasFreshMaster = !!(masterPos && (Date.now() - masterAt) < 7000)
      if (hasFreshMaster) {
        companion.lookTarget = { x: masterPos.x, y: masterPos.y + 0.4, z: masterPos.z, eyeOffset: 0 }
        setTimeout(() => { dropSlotItem(slot) }, 75)
      } else {
        dropSlotItem(slot)
      }
      addLog('info', 'Soltando ' + count + 'x ' + name + ' (slot ' + slot + ')' + (hasFreshMaster ? (' hacia ' + master) : ''))
      return { ok: true, slot, name, count }
    }
    if (action === 'scanOres') {
      if (companion.feetPos) world.verifyAt(companion.feetPos)
      const sent = requestNearbySubchunks(client, true)
      const found = companion.feetPos
        ? world.findNearestOres(companion.feetPos, companion.tpMineOres, companion.tpMineRadius, null, 8)
        : []
      const st = world.lastScanStats || { columns: 0, sections: 0, matches: 0 }
      const paletteSummary = world.getPaletteSummary(companion.feetPos, companion.tpMineRadius)
      addLog(
        'info',
        'Escaneo [' + companion.tpMineOres.join(',') + ']: ' + found.length + ' menas (' +
        world.chunkCount + ' chunks, ' + world.subchunkCount + ' subchunks, req+' + sent + ', hashed=' + paletteSummary.hashedBlockIds + ', custom=' + paletteSummary.customCount + ')' +
        (found[0] ? ' -> ' + found[0].name + ' (' + found[0].x + ',' + found[0].y + ',' + found[0].z + ')' : '')
      )
      return {
        ok: true,
        foundCount: found.length,
        ores: found,
        chunkCount: world.chunkCount,
        subchunkCount: world.subchunkCount,
        scanStats: st,
        paletteSummary
      }
    }
    if (action === 'scanStashes') {
      if (companion.feetPos) world.verifyAt(companion.feetPos)
      const sent = requestNearbySubchunks(client, true)
      const res = scanStashesNow(true)
      return {
        ok: true,
        added: res.added,
        totalClusters: res.totalClusters,
        requestedSubchunks: sent,
        chunkCount: world.chunkCount,
        subchunkCount: world.subchunkCount
      }
    }
    if (action === 'goToCoords') {
      if (!client || client._closed || !['joined', 'teleporting'].includes(state.status)) {
        return { ok: false, error: 'El bot ' + account + ' no esta conectado' }
      }
      const gx = Number(params && params.x)
      const gy = Number(params && params.y)
      const gz = Number(params && params.z)
      if (!Number.isFinite(gx) || !Number.isFinite(gz)) return { ok: false, error: 'Coordenadas invalidas' }
      companion.manualGoto = {
        x: gx,
        y: Number.isFinite(gy) ? gy : (companion.feetPos ? companion.feetPos.y : 64),
        z: gz,
        fly: !!(params && params.fly),
        startedAt: Date.now()
      }
      addLog('info', `Navegando hacia (${Math.round(gx)}, ${Math.round(companion.manualGoto.y)}, ${Math.round(gz)})`)
      return { ok: true, target: companion.manualGoto }
    }
    if (action === 'cancelGoTo') {
      companion.manualGoto = null
      companion.walkTarget = null
      return { ok: true }
    }
    if (action === 'manualControl') {
      const enabled = !!(params && params.enabled)
      companion.manualControl = enabled
      companion.walkTarget = null
      companion.lookTarget = null
      if (enabled) {
        companion.manualInput = {
          forward: 0,
          strafe: 0,
          jump: false,
          sprint: false,
          sneak: false,
          yaw: companion.botYaw || 0,
          pitch: companion.botPitch || 0,
          fly: !!(params && params.fly),
          updatedAt: Date.now()
        }
        state.lastAction = 'Piloto manual desde navegador'
      } else {
        state.lastAction = 'IA autonoma reactivada'
      }
      addLog('info', enabled ? 'Modo piloto manual ACTIVADO desde el navegador' : 'Modo piloto manual desactivado')
      return { ok: true, manualControl: companion.manualControl }
    }
    if (action === 'selectSlot') {
      const slot = Math.max(0, Math.min(8, parseInt(params && params.slot, 10) || 0))
      companion.selectedSlot = slot
      companion.weaponSlot = slot
      const it = companion.inventory.get(slot)
      try {
        client.queue('mob_equipment', {
          runtime_entity_id: BigInt(companion.botRuntimeId || 0),
          item: toWireItem(it),
          slot,
          selected_slot: slot,
          window_id: 'inventory'
        })
      } catch {}
      return { ok: true, selectedSlot: slot }
    }
    if (action === 'manualAttack') {
      const pos = companion.feetPos
      if (!pos || !companion.botRuntimeId) return { ok: false, error: 'Sin posicion activa' }
      const yRad = (companion.botYaw || 0) * Math.PI / 180
      const pRad = (companion.botPitch || 0) * Math.PI / 180
      const lookX = -Math.sin(yRad) * Math.cos(pRad)
      const lookY = -Math.sin(pRad)
      const lookZ = Math.cos(yRad) * Math.cos(pRad)
      const maxReach = companion.tpAura ? Math.max(4.5, Number(companion.tpAuraRange) || 24) : 4.2
      const botRid = String(companion.botRuntimeId)
      let bestTarget = null
      let bestScore = Infinity
      const nowA = Date.now()
      for (const [rid, tPos] of companion.positions) {
        if (!tPos || rid === botRid) continue
        const pAt = companion.posAt.get(rid) || 0
        if (nowA - pAt > 6000) continue
        const pname = companion.players.get(rid)
        if (pname && (isMaster(pname, rid) || isFellowBot(pname) || isExcluded(pname, rid))) continue
        const dx = tPos.x - pos.x
        const dy = (tPos.y + 0.9) - (pos.y + EYE_HEIGHT)
        const dz = tPos.z - pos.z
        const dist = Math.hypot(dx, dy, dz)
        if (dist > maxReach || dist < 0.05) continue
        const dot = (dx * lookX + dy * lookY + dz * lookZ) / dist
        if (dot < 0.55) continue
        const sc = dist - dot * 2.5
        if (sc < bestScore) {
          bestScore = sc
          bestTarget = { rid, position: tPos, tipo: pname ? ('jugador ' + pname) : 'entidad' }
        }
      }
      if (bestTarget) {
        sendAttackHit(bestTarget, bestTarget.position, 1)
        state.lastAction = 'Golpe manual -> ' + bestTarget.tipo
        return { ok: true, hit: true, target: bestTarget.tipo }
      }
      try {
        client.queue('animate', {
          action_id: 'swing_arm',
          runtime_entity_id: BigInt(companion.botRuntimeId),
          data: 0,
          has_swing_source: false,
          hand: 0
        })
      } catch {}
      return { ok: true, hit: false }
    }
    if (action === 'manualUse') {
      const slot = Math.max(0, Math.min(8, Number(companion.selectedSlot) || 0))
      const item = companion.inventory.get(slot)
      const pos = companion.feetPos || { x: 0, y: 64, z: 0 }
      try {
        client.queue('inventory_transaction', {
          transaction: {
            legacy: { legacy_request_id: 0 },
            transaction_type: 'item_use',
            actions: [],
            transaction_data: {
              action_type: 'click_air',
              trigger_type: 'player_input',
              block_position: { x: 0, y: 0, z: 0 },
              face: 255,
              hotbar_slot: slot,
              hand: 'main_hand',
              held_item: toWireItem(item),
              player_pos: { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z },
              click_pos: { x: 0, y: 0, z: 0 },
              block_runtime_id: 0,
              client_prediction: 'success',
              client_cooldown_state: 'off'
            }
          }
        })
      } catch {}
      return { ok: true }
    }
    return { ok: false, error: 'Accion desconocida' }
  }

  function setManualInput (input = {}) {
    if (!companion.manualControl) {
      companion.manualControl = true
      companion.walkTarget = null
      companion.lookTarget = null
    }
    companion.manualInput = {
      forward: Math.max(-1, Math.min(1, Number(input.forward) || 0)),
      strafe: Math.max(-1, Math.min(1, Number(input.strafe) || 0)),
      jump: !!input.jump,
      sprint: !!input.sprint,
      sneak: !!input.sneak,
      yaw: Number.isFinite(Number(input.yaw)) ? Number(input.yaw) : (companion.botYaw || 0),
      pitch: Math.max(-89, Math.min(89, Number.isFinite(Number(input.pitch)) ? Number(input.pitch) : (companion.botPitch || 0))),
      fly: !!input.fly,
      updatedAt: Date.now()
    }
    return { ok: true }
  }

  function getCameraSnapshot () {
    const now = Date.now()
    const invSnap = getInventorySnapshot()
    const pos = companion.feetPos ? { x: companion.feetPos.x, y: companion.feetPos.y, z: companion.feetPos.z } : null
    const voxels = pos ? world.getVoxelSnapshot(pos, 11, 4, 7) : null
    const botRid = companion.botRuntimeId != null ? String(companion.botRuntimeId) : null
    const players = []
    for (const [rid, name] of companion.players) {
      if (rid === botRid) continue
      const pPos = companion.positions.get(rid)
      const pAt = companion.posAt.get(rid) || 0
      if (!pPos || now - pAt > 12000) continue
      const ent = companion.entities.get(rid)
      players.push({
        rid,
        name: String(name || 'Jugador'),
        pos: pPos,
        yaw: companion.rotations.get(String(rid)) ?? 0,
        hp: ent && ent.hp != null ? ent.hp : null,
        isMaster: isMaster(name),
        isBot: isFellowBot(name),
        isTarget: companion.attackTarget === rid
      })
    }
    const mobs = []
    for (const [rid, info] of companion.entities) {
      if (rid === botRid || companion.players.has(rid)) continue
      const mPos = companion.positions.get(rid) || info.position
      const mAt = companion.posAt.get(rid) || 0
      if (!mPos || now - mAt > 12000) continue
      const tipo = String(info.tipo || 'mob').replace(/^minecraft:/, '')
      if (NON_LIVING_TYPES.some(x => tipo.includes(x))) continue
      mobs.push({
        rid,
        tipo,
        pos: mPos,
        hp: info.hp != null ? info.hp : null,
        isTarget: companion.attackTarget === rid
      })
      if (mobs.length >= 24) break
    }
    const selSlot = Math.max(0, Math.min(8, Number(companion.selectedSlot) || 0))
    const heldItem = companion.inventory.get(selSlot)
    return {
      ok: true,
      account,
      botName: (state.profile && state.profile.name) || botName,
      status: state.status,
      phase: state.phase,
      lastAction: state.lastAction,
      manualControl: !!companion.manualControl,
      botPos: pos,
      botYaw: companion.botYaw || 0,
      botPitch: companion.botPitch || 0,
      botHealth: companion.botHealth ?? 20,
      botHunger: companion.botHunger ?? 20,
      selectedSlot: selSlot,
      heldItemName: heldItem ? resolveItemName(heldItem) : '',
      worldReady: world.isReady,
      chunkCount: world.chunkCount,
      subchunkCount: world.subchunkCount,
      inventorySlots: invSnap.items.filter(it => it.slot <= 8),
      players,
      mobs,
      voxels
    }
  }

  function getCompanionStatus () {
    const masterRid = findMasterRuntimeId()
    const masterPos = masterRid ? (companion.positions.get(masterRid) || null) : null
    const masterYaw = masterRid ? (companion.rotations.get(String(masterRid)) ?? companion.masterStableYaw) : companion.masterStableYaw
    const drops = countMinedDrops()
    const invSnap = getInventorySnapshot()
    return {
      master: companion.master,
      teleportCommand: companion.teleportCommand,
      follow: companion.follow,
      attack: companion.attack,
      attackMobs: companion.attackMobs,
      killauraReach: companion.killauraReach,
      killauraReachMode: companion.killauraReachMode,
      killauraReachSpeed: companion.killauraReachSpeed,
      killauraReachRange: companion.killauraReachRange,
      followFormation: companion.followFormation,
      constructorFormation: !!companion.constructorFormation,
      pixelBuild: getPixelBuildSnapshot(),
      autoArmor: companion.autoArmor,
      autoP4: companion.autoP4,
      autoEff5: companion.autoEff5,
      useSword: companion.useSword,
      autoEat: companion.autoEat,
      tpAura: companion.tpAura,
      tpAuraFly: companion.tpAuraFly,
      beastMode: !!companion.beastMode,
      beastReturning: !!companion.beastReturning,
      tpAuraRange: companion.tpAuraRange,
      flyHorizontalSpeed: companion.flyHorizontalSpeed,
      flyVerticalSpeed: companion.flyVerticalSpeed,
      flyGlide: companion.flyGlide,
      noFall: companion.noFall,
      noFallMode: companion.noFallMode,
      disabler: companion.disabler,
      disablerMode: companion.disablerMode,
      smStashFinder: companion.smStashFinder,
      smStashFinderPatrol: companion.smStashFinderPatrol,
      manualGoto: companion.manualGoto,
      aggression: companion.aggression,
      tpMine: companion.tpMine,
      tpMineTp: companion.tpMineTp,
      tpMineLifeboatSafeWalk: companion.tpMineLifeboatSafeWalk,
      tpMineLifeboatTest: companion.tpMineLifeboatTest,
      tpMineTpHop: companion.tpMineTpHop,
      tpMineOres: companion.tpMineOres,
      tpMineRadius: companion.tpMineRadius,
      tpMineDeliverThreshold: companion.tpMineDeliverThreshold,
      tpMineState: companion.tpMineState,
      isSuffocatingNow: !!companion.isSuffocatingNow,
      tpMineMinedCount: companion.tpMineMinedCount,
      tpMineStoredCount: drops.totalCount,
      dropAllRequested: !!companion.dropAllRequested,
      selectedSlot: companion.selectedSlot,
      keepDistance: companion.keepDistance,
      attackRadius: companion.attackRadius,
      exclude: companion.exclude,
      huntPlayer: companion.huntPlayer,
      huntFly: companion.huntFly,
      huntMapSize: companion.huntMapSize,
      huntProgress: companion.huntPlayer && companion.huntWaypoints.length
        ? {
            waypoint: Math.min(companion.huntWaypointIdx + 1, companion.huntWaypoints.length),
            total: companion.huntWaypoints.length,
            loops: companion.huntCompletedLoops
          }
        : null,
      botHealth: companion.botHealth,
      botHunger: companion.botHunger,
      autoEscape: companion.autoEscape,
      escapeHp: companion.escapeHp,
      escapeCommand: companion.escapeCommand,
      autoTpa: companion.autoTpa,
      autoCaveRescue: companion.autoCaveRescue,
      confirmedDestWorld: isInDestWorld(),
      worldReady: world.isReady,
      chunkCount: world.chunkCount,
      subchunkCount: world.subchunkCount,
      botPos: companion.feetPos,
      botYaw: companion.botYaw,
      masterPos,
      masterYaw,
      walkTarget: companion.walkTarget,
      attackTarget: companion.attackTarget,
      slotIndex: slotIndexForAccount(account),
      corrections: companion.correctionsCount,
      deviceProfile: companion.deviceProfile || 'auto',
      deviceInfo: companion.deviceInfo || resolveDeviceProfile(account, companion.deviceProfile),
      lastTokenRefreshAt: companion.lastTokenRefreshAt || 0,
      knownPlayers: Array.from(companion.players.entries()).slice(0, 30).map(([rid, name]) => ({
        rid,
        name,
        pos: companion.positions.get(rid) || null
      })),
      serverPlayers: getFoundPlayersSnapshot(),
      nearbyEntities: Array.from(companion.entities.entries()).slice(0, 20).map(([rid, e]) => ({
        rid,
        tipo: e.tipo,
        pos: companion.positions.get(rid) || e.position || null
      })),
      inventorySlots: invSnap.items,
      armorSlots: invSnap.armor
    }
  }

  function getFoundPlayersSnapshot () {
    if (!isInDestWorld()) return []
    const byName = new Map()
    const myPos = companion.feetPos
    const now = Date.now()
    for (const sp of companion.serverPlayers.values()) {
      if (!sp || !sp.name) continue
      if (isNpcLikeName(sp.name, sp.inServerList, sp.xuid)) continue
      const low = sp.name.toLowerCase()
      const intel = getFreshSquadHuntIntel(sp.name, 25000)
      byName.set(low, {
        name: sp.name,
        xuid: sp.xuid || '',
        inRange: false,
        pos: intel ? intel.pos : null,
        spottedBy: intel ? intel.byAccount : null,
        dist: null,
        hp: null,
        rid: null,
        isMaster: isMaster(sp.name),
        isFellowBot: isFellowBot(sp.name),
        excluded: isExcluded(sp.name)
      })
    }
    for (const [rid, rawName] of companion.players) {
      if (!rawName || String(rawName).includes('§') || String(rawName).includes('\n')) continue
      const name = String(rawName).trim()
      if (!name) continue
      const low = name.toLowerCase()
      const existingSp = byName.get(low)
      if (!existingSp && isNpcLikeName(name, false, '')) continue
      const pos = companion.positions.get(rid) || null
      const pAt = companion.posAt.get(rid) || 0
      const freshPos = pos && (now - pAt <= 15000) ? pos : null
      if (freshPos) recordSquadHuntIntel(name, freshPos)
      const intel = !freshPos ? getFreshSquadHuntIntel(name, 25000) : null
      const ent = companion.entities.get(rid)
      const dist = (freshPos && myPos) ? Math.hypot(freshPos.x - myPos.x, freshPos.y - myPos.y, freshPos.z - myPos.z) : null
      const prev = existingSp || { name, xuid: '', isMaster: isMaster(name), isFellowBot: isFellowBot(name), excluded: isExcluded(name) }
      byName.set(low, {
        ...prev,
        name,
        rid,
        inRange: !!freshPos,
        pos: freshPos || (intel ? intel.pos : null),
        spottedBy: freshPos ? account : (intel ? intel.byAccount : null),
        dist,
        hp: ent && ent.hp != null ? ent.hp : null
      })
    }
    return Array.from(byName.values()).sort((a, b) => {
      if (a.inRange !== b.inRange) return a.inRange ? -1 : 1
      if (a.dist != null && b.dist != null) return a.dist - b.dist
      return a.name.localeCompare(b.name)
    })
  }

  function getStatus () {
    return {
      account,
      botName,
      slotIndex: slotIndexForAccount(account),
      status: state.status,
      phase: state.phase,
      server: state.server,
      lastSource: state.lastSource,
      transferTarget: state.transferTarget,
      teleportPlayer: state.teleportPlayer,
      lastAction: state.lastAction,
      profile: state.profile,
      authCode: state.authCode,
      hasCachedAuth: hasCachedAuth(),
      authHandshakeInProgress,
      authRetries,
      logs: logs.slice(-50),
      companion: getCompanionStatus()
    }
  }

  function sendCommandRaw (command) {
    if (!client) return false
    sendCommand(client, command)
    return true
  }

  function sendChat (message) {
    const text = String(message || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 256)
    if (!text) return { ok: false, error: 'Mensaje vacio' }
    if (!client || client._closed || !['joined', 'teleporting', 'transferring'].includes(state.status)) {
      return { ok: false, error: 'El bot no esta conectado' }
    }
    const now = Date.now()
    if (now - lastChatSentAt < 3000) return { ok: false, error: 'Espera 3 segundos antes de enviar otro mensaje' }
    try {
      client.queue('text', {
        type: 'chat',
        needs_translation: false,
        source_name: client.username || botName,
        xuid: '',
        platform_chat_id: '',
        filtered_message: '',
        message: text
      })
      lastChatSentAt = now
      addLog('chat', 'Chat enviado')
      return { ok: true }
    } catch (e) {
      return { ok: false, error: 'No se pudo enviar el chat: ' + String(e && e.message ? e.message : e) }
    }
  }

  function resetAuth () {
    stop()
    authflow = null
    state.profile = null
    state.authCode = null
    const localDir = path.join(DATA_DIR, 'auth', account)
    const oldDir = path.join(os.homedir(), '.minecraft-bot', 'Vanish', account)
    for (const dir of [localDir, oldDir]) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
      } catch (e) { /* ignorar */ }
    }
    addLog('auth', 'Cache Microsoft limpiada para ' + account)
    return true
  }

  function reloadAuthFromDisk () {
    stop()
    authflow = null
    state.profile = null
    state.authCode = null
    loadConfig()
    loadCachedProfileFromDisk()
    if (hasCachedAuth()) {
      setStatus('offline', 'Cookies restauradas (' + (state.profile?.name || account) + ')')
    } else {
      setStatus('offline', 'Sin sesion Xbox')
    }
    return true
  }

  function destroy () {
    clearTimeout(startupTokenTimer)
    stop()
    for (const h of botIntervals) {
      try { clearInterval(h) } catch (e) {}
    }
    squadBots.delete(account)
    botRegistry.delete(account)
    squadCombatIntel.delete(account)
    return true
  }

  const api = {
    account,
    get slotIndex () { return slotIndexForAccount(account) },
    isOnline: () => !!(client && !client._closed && ['joined', 'teleporting', 'transferring'].includes(state.status)),
    start,
    stop,
    destroy,
    transfer,
    tpa,
    getStatus,
    configureCompanion,
    companionAction,
    setManualInput,
    getCameraSnapshot,
    sendCommandRaw,
    sendChat,
    resetAuth,
    reloadAuthFromDisk,
    proactiveTokenKeepAlive,
    rotateDeviceProfile,
    verifyXboxHandshake: () => verifyXboxHandshake(++authSessionId, true)
  }
  squadBots.set(account, api)
  return api
}

function triggerSquadTpaWave (player, force = false) {
  const now = Date.now()
  if (!force && now - squadTpaState.lastWaveAt < 14000) return false
  squadTpaState.lastWaveAt = now
  const active = Array.from(squadBots.values())
    .filter(b => {
      if (!b.isOnline()) return false
      const st = b.getStatus()
      return !st.transferTarget || !!(st.companion && st.companion.confirmedDestWorld)
    })
    .sort((a, b) => a.slotIndex - b.slotIndex)
  active.forEach((b, idx) => {
    setTimeout(() => {
      if (b.isOnline()) b.tpa(player, force)
    }, idx * 320)
  })
  return active.length > 0
}

function getSquadPlayers () {
  const merged = new Map()
  for (const b of squadBots.values()) {
    const st = b.getStatus()
    if (st && st.transferTarget && !(st.companion && st.companion.confirmedDestWorld)) continue
    const list = (st && st.companion && Array.isArray(st.companion.serverPlayers)) ? st.companion.serverPlayers : []
    for (const p of list) {
      if (!p || !p.name) continue
      const low = p.name.toLowerCase()
      const existing = merged.get(low)
      if (!existing) {
        merged.set(low, { ...p, seenBy: [b.account] })
      } else {
        if (!existing.seenBy.includes(b.account)) existing.seenBy.push(b.account)
        if (!existing.inRange && p.inRange) {
          existing.inRange = true
          existing.pos = p.pos
          existing.dist = p.dist
          existing.rid = p.rid
        } else if (existing.dist != null && p.dist != null && p.dist < existing.dist) {
          existing.pos = p.pos
          existing.dist = p.dist
        }
        if (existing.hp == null && p.hp != null) existing.hp = p.hp
        if (!existing.xuid && p.xuid) existing.xuid = p.xuid
      }
    }
  }
  return Array.from(merged.values()).sort((a, b) => {
    if (a.inRange !== b.inRange) return a.inRange ? -1 : 1
    if (a.dist != null && b.dist != null) return a.dist - b.dist
    return a.name.localeCompare(b.name)
  })
}

async function pingServer (host, port) {
  return bedrock.ping({ host: host || DEFAULT_SOURCE_HOST, port: Number(port) || DEFAULT_SOURCE_PORT })
}

module.exports = {
  createBot,
  pingServer,
  U_SLOTS,
  DEVICE_PROFILES,
  triggerSquadTpaWave,
  getSquadPlayers,
  getStashFindings,
  clearStashFindings,
  deleteStashFinding
}
