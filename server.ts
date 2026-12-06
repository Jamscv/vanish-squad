import 'dotenv/config'
import express from 'express'
import path from 'path'
import fs from 'fs'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import JSZip from 'jszip'
import { GoogleGenAI } from '@google/genai'

const require = createRequire(import.meta.url)
const {
  createBot,
  pingServer,
  triggerSquadTpaWave,
  getSquadPlayers,
  getStashFindings,
  clearStashFindings,
  deleteStashFinding
} = require('./bot/engine.cjs')
const { createVanishProxyManager } = require('./proxy/index.cjs')
const vanishProxy = createVanishProxyManager()

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
app.use(express.json({ limit: '5mb' }))

const bots = new Map<string, ReturnType<typeof createBot>>()
const pendingStartTimers = new Map<string, ReturnType<typeof setTimeout>>()
const DATA_DIR = path.join(__dirname, '.bot-data')
const SQUAD_FILE = path.join(DATA_DIR, 'squad.json')
let squadInitialized = false

function saveSquad () {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(SQUAD_FILE, JSON.stringify(Array.from(bots.keys()), null, 2))
  } catch { /* ignorar error de escritura */ }
}

function getBot (id?: string) {
  const account = String(id || 'bot1').trim() || 'bot1'
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(account)) {
    throw new Error('Nombre de cuenta invalido')
  }
  if (!bots.has(account)) {
    bots.set(account, createBot({ account, name: 'Vanish-' + account }))
    if (squadInitialized) saveSquad()
  }
  return bots.get(account)!
}

function removeBot (id?: string, deleteAuth = true) {
  const account = String(id || '').trim()
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(account)) {
    throw new Error('Nombre de cuenta invalido')
  }
  const pending = pendingStartTimers.get(account)
  if (pending) {
    clearTimeout(pending)
    pendingStartTimers.delete(account)
  }
  const existing = bots.get(account)
  if (existing) {
    if (typeof existing.destroy === 'function') existing.destroy()
    else existing.stop()
    bots.delete(account)
  }
  const cfgPath = path.join(DATA_DIR, 'config-' + account + '.json')
  try {
    if (fs.existsSync(cfgPath)) fs.unlinkSync(cfgPath)
  } catch { /* ignorar */ }
  if (deleteAuth) {
    const authPath = path.join(DATA_DIR, 'auth', account)
    try {
      if (fs.existsSync(authPath)) fs.rmSync(authPath, { recursive: true, force: true })
    } catch { /* ignorar */ }
  }
  saveSquad()
  return account
}

function loadSavedSquad () {
  let savedAccounts: string[] = []
  try {
    if (fs.existsSync(SQUAD_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SQUAD_FILE, 'utf8'))
      if (Array.isArray(parsed)) {
        savedAccounts = parsed
          .map(x => String(x || '').trim())
          .filter(x => /^[A-Za-z0-9_-]{1,24}$/.test(x))
      }
    } else if (fs.existsSync(DATA_DIR)) {
      const discovered = fs.readdirSync(DATA_DIR)
        .map(name => {
          const m = name.match(/^config-([A-Za-z0-9_-]{1,24})\.json$/)
          return m ? m[1] : null
        })
        .filter((x): x is string => Boolean(x))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      savedAccounts = discovered.length ? discovered : ['bot1', 'bot2']
    } else {
      savedAccounts = ['bot1', 'bot2']
    }
  } catch {
    savedAccounts = ['bot1', 'bot2']
  }

  for (const acc of savedAccounts) {
    getBot(acc)
  }
  squadInitialized = true
  saveSquad()
}

loadSavedSquad()

function listBots () {
  return Array.from(bots.keys()).map((id) => {
    const s = bots.get(id)!.getStatus()
    return {
      account: id,
      botName: s.botName,
      slotIndex: s.slotIndex,
      status: s.status,
      phase: s.phase,
      server: s.server,
      transferTarget: s.transferTarget,
      teleportPlayer: s.teleportPlayer,
      lastAction: s.lastAction,
      profile: s.profile,
      authCode: s.authCode,
      hasCachedAuth: s.hasCachedAuth,
      authHandshakeInProgress: (s as any).authHandshakeInProgress || false,
      authRetries: (s as any).authRetries || 0,
      companion: {
        master: s.companion.master,
        follow: s.companion.follow,
        attack: s.companion.attack,
        attackMobs: !!s.companion.attackMobs,
        followFormation: s.companion.followFormation,
        constructorFormation: !!s.companion.constructorFormation,
        pixelBuild: s.companion.pixelBuild || null,
        autoTpa: s.companion.autoTpa,
        autoCaveRescue: s.companion.autoCaveRescue !== false,
        autoArmor: s.companion.autoArmor,
        autoP4: !!s.companion.autoP4,
        autoEff5: !!s.companion.autoEff5,
        useSword: s.companion.useSword,
        autoEat: s.companion.autoEat,
        tpAura: s.companion.tpAura,
        tpAuraFly: s.companion.tpAuraFly,
        beastMode: !!s.companion.beastMode,
        beastReturning: !!s.companion.beastReturning,
        tpAuraRange: s.companion.tpAuraRange,
        killauraReach: !!s.companion.killauraReach,
        killauraReachMode: s.companion.killauraReachMode ?? 0,
        killauraReachSpeed: s.companion.killauraReachSpeed ?? 1.6,
        killauraReachRange: s.companion.killauraReachRange ?? 10.5,
        disabler: !!s.companion.disabler,
        disablerMode: s.companion.disablerMode || 'lifeboat',
        noFall: s.companion.noFall !== false,
        noFallMode: s.companion.noFallMode || 'lifeboat',
        smStashFinder: !!s.companion.smStashFinder,
        smStashFinderPatrol: !!s.companion.smStashFinderPatrol,
        manualGoto: s.companion.manualGoto || null,
        aggression: s.companion.aggression ?? 4,
        tpMine: s.companion.tpMine,
        tpMineTp: s.companion.tpMineTp !== false,
        tpMineOres: s.companion.tpMineOres,
        tpMineRadius: s.companion.tpMineRadius,
        tpMineDeliverThreshold: s.companion.tpMineDeliverThreshold,
        tpMineState: s.companion.tpMineState,
        tpMineMinedCount: s.companion.tpMineMinedCount,
        tpMineStoredCount: s.companion.tpMineStoredCount,
        keepDistance: s.companion.keepDistance,
        attackRadius: s.companion.attackRadius,
        exclude: s.companion.exclude,
        huntPlayer: s.companion.huntPlayer || '',
        huntFly: !!s.companion.huntFly,
        huntMapSize: s.companion.huntMapSize || 1100,
        huntProgress: s.companion.huntProgress || null,
        botHealth: s.companion.botHealth,
        botHunger: s.companion.botHunger,
        worldReady: s.companion.worldReady,
        chunkCount: s.companion.chunkCount,
        subchunkCount: s.companion.subchunkCount ?? 0,
        botPos: s.companion.botPos,
        botYaw: s.companion.botYaw,
        masterPos: s.companion.masterPos,
        masterYaw: s.companion.masterYaw,
        walkTarget: s.companion.walkTarget,
        attackTarget: s.companion.attackTarget,
        corrections: s.companion.corrections,
        deviceProfile: s.companion.deviceProfile || 'auto',
        deviceInfo: s.companion.deviceInfo || null,
        lastTokenRefreshAt: s.companion.lastTokenRefreshAt || 0,
        selectedSlot: s.companion.selectedSlot ?? 0,
        dropAllRequested: !!s.companion.dropAllRequested,
        inventorySlots: s.companion.inventorySlots || [],
        armorSlots: s.companion.armorSlots || []
      }
    }
  })
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

app.get('/api/bots', (_req, res) => {
  res.json({ ok: true, bots: listBots() })
})

app.get('/api/status', (req, res) => {
  try {
    const account = String(req.query.account || '').trim()
    if (!account || !bots.has(account)) {
      res.status(404).json({ ok: false, error: 'Cuenta no encontrada' })
      return
    }
    res.json(bots.get(account)!.getStatus())
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.get('/api/players', (_req, res) => {
  res.json({ ok: true, players: getSquadPlayers() })
})

app.get('/api/findings', (_req, res) => {
  res.json({ ok: true, findings: getStashFindings() })
})

app.post('/api/findings/scan', (_req, res) => {
  let onlineBots = 0
  let added = 0
  let totalClusters = 0
  for (const b of bots.values()) {
    if (!b.isOnline()) continue
    onlineBots += 1
    const r = (b as any).companionAction('scanStashes', {})
    if (r && r.ok) {
      added += Number(r.added || 0)
      totalClusters += Number(r.totalClusters || 0)
    }
  }
  if (onlineBots === 0) {
    res.status(400).json({
      ok: false,
      error: 'Ningun bot esta conectado para escanear',
      onlineBots: 0,
      added: 0,
      totalClusters: 0,
      findings: getStashFindings()
    })
    return
  }
  res.json({ ok: true, onlineBots, added, totalClusters, findings: getStashFindings() })
})

app.post('/api/findings/clear', (_req, res) => {
  res.json({ ok: true, findings: clearStashFindings() })
})

app.post('/api/findings/delete', (req, res) => {
  const id = String(req.body?.id || '').trim()
  if (!id) {
    res.status(400).json({ ok: false, error: 'ID invalido' })
    return
  }
  res.json({ ok: true, findings: deleteStashFinding(id) })
})

app.post('/api/bot/goto', (req, res) => {
  const body = req.body || {}
  const x = Number(body.x)
  const y = Number(body.y)
  const z = Number(body.z)
  const fly = !!body.fly
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    res.status(400).json({ ok: false, error: 'Coordenadas invalidas' })
    return
  }
  if (body.all) {
    let sentCount = 0
    for (const b of bots.values()) {
      if (b.isOnline()) {
        const r = (b as any).companionAction('goToCoords', { x, y, z, fly })
        if (r && r.ok) sentCount += 1
      }
    }
    if (sentCount === 0) {
      res.status(400).json({ ok: false, error: 'Ningun bot conectado para navegar', bots: listBots() })
      return
    }
    res.json({ ok: true, sentCount, bots: listBots() })
    return
  }
  const b = getBot(body.account)
  const result = (b as any).companionAction('goToCoords', { x, y, z, fly })
  if (!result || !result.ok) {
    res.status(400).json({ ...(result || { ok: false, error: 'No se pudo navegar' }), status: b.getStatus() })
    return
  }
  res.json({ ...result, status: b.getStatus() })
})

app.get('/api/server-ping', async (req, res) => {
  const host = String(req.query.host || 'play.lbsg.net').trim()
  const port = parseInt(String(req.query.port || '19132'), 10) || 19132
  try {
    const info = await pingServer(host, port)
    res.json({
      ok: true,
      host,
      port,
      motd: info.motd,
      levelName: info.levelName,
      version: info.version,
      playersOnline: info.playersOnline,
      playersMax: info.playersMax
    })
  } catch (e) {
    res.status(502).json({
      ok: false,
      host,
      port,
      error: e instanceof Error ? e.message : String(e)
    })
  }
})

app.post('/api/bot/add', (req, res) => {
  try {
    const account = String(req.body?.account || '').trim()
    getBot(account)
    res.json({ ok: true, bots: listBots() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/generate', (req, res) => {
  try {
    const body = req.body || {}
    const count = Math.max(1, Math.min(10, parseInt(String(body.count ?? 1), 10) || 1))
    const rawPrefix = String(body.prefix || 'bot').trim().replace(/[^A-Za-z0-9_-]/g, '')
    const prefix = (rawPrefix || 'bot').slice(0, 18)
    const created: string[] = []
    let num = 1
    while (created.length < count && num < 500) {
      const candidate = prefix + num
      num += 1
      if (bots.has(candidate)) continue
      const b = getBot(candidate)
      if (body.companion) b.configureCompanion(body.companion)
      created.push(candidate)
    }
    res.json({ ok: true, created, bots: listBots() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/remove', (req, res) => {
  try {
    const body = req.body || {}
    const deleteAuth = body.deleteAuth !== false
    const removed = removeBot(body.account, deleteAuth)
    res.json({ ok: true, removed, bots: listBots() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/check-auth', async (req, res) => {
  try {
    const account = String(req.body?.account || 'bot1').trim()
    const b = getBot(account)
    const verified = await (b as any).verifyXboxHandshake()
    res.json({ ok: true, verified: !!verified, status: b.getStatus() })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/start', (req, res) => {
  const body = req.body || {}
  try {
    const b = getBot(body.account)
    if (body.companion) b.configureCompanion(body.companion)
    b.start({
      source: body.source,
      target: body.transferTarget || body.target,
      player: body.player
    })
    res.json({ ok: true, status: b.getStatus() })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/start-all', (req, res) => {
  const body = req.body || {}
  const onlyCached = !!body.onlyCached
  let accounts: string[] = Array.isArray(body.accounts) && body.accounts.length
    ? body.accounts.map((a: unknown) => String(a))
    : Array.from(bots.keys())

  if (onlyCached) {
    accounts = accounts.filter((acc) => {
      const b = bots.get(acc)
      return !!(b && b.getStatus().hasCachedAuth)
    })
  }

  accounts.forEach((acc, index) => {
    const b = getBot(acc)
    if (body.companion) b.configureCompanion(body.companion)
    const prevTimer = pendingStartTimers.get(acc)
    if (prevTimer) clearTimeout(prevTimer)
    const timer = setTimeout(() => {
      pendingStartTimers.delete(acc)
      b.start({
        source: body.source,
        target: body.transferTarget || body.target,
        player: body.player
      })
    }, index * 4500)
    pendingStartTimers.set(acc, timer)
  })

  res.json({ ok: true, started: accounts, bots: listBots() })
})

app.post('/api/bot/verify-all', async (_req, res) => {
  const results: Array<{ account: string; verified: boolean; gamertag: string | null }> = []
  for (const [acc, b] of bots.entries()) {
    const st = b.getStatus()
    if (!st.hasCachedAuth) continue
    try {
      const ok = await (b as any).verifyXboxHandshake()
      const after = b.getStatus()
      results.push({
        account: acc,
        verified: !!ok,
        gamertag: after.profile?.name || null
      })
    } catch {
      results.push({ account: acc, verified: false, gamertag: null })
    }
  }
  res.json({ ok: true, results, bots: listBots() })
})

app.post('/api/bot/clean-unlinked', (_req, res) => {
  const removed: string[] = []
  for (const [acc, b] of Array.from(bots.entries())) {
    if (!b.getStatus().hasCachedAuth) {
      removeBot(acc, true)
      removed.push(acc)
    }
  }
  res.json({ ok: true, removed, bots: listBots() })
})

app.post('/api/bot/stop', (req, res) => {
  try {
    const acc = String(req.body?.account || 'bot1').trim() || 'bot1'
    const pending = pendingStartTimers.get(acc)
    if (pending) {
      clearTimeout(pending)
      pendingStartTimers.delete(acc)
    }
    const b = getBot(acc)
    b.stop()
    res.json({ ok: true, status: b.getStatus() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/stop-all', (_req, res) => {
  for (const timer of pendingStartTimers.values()) clearTimeout(timer)
  pendingStartTimers.clear()
  for (const b of bots.values()) b.stop()
  res.json({ ok: true, bots: listBots() })
})

app.post('/api/bot/reset-auth', (req, res) => {
  try {
    const b = getBot(req.body?.account)
    b.resetAuth()
    res.json({ ok: true, bots: listBots(), status: b.getStatus() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/rotate-device', (req, res) => {
  try {
    const body = req.body || {}
    if (body.all) {
      for (const b of bots.values()) {
        (b as any).rotateDeviceProfile(body.deviceProfile ?? null)
      }
      res.json({ ok: true, bots: listBots() })
      return
    }
    const b = getBot(body.account)
    const deviceInfo = (b as any).rotateDeviceProfile(body.deviceProfile ?? null)
    res.json({ ok: true, deviceInfo, bots: listBots(), status: b.getStatus() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/renew-tokens', async (req, res) => {
  try {
    const body = req.body || {}
    if (body.account && !body.all) {
      const b = getBot(body.account)
      const r = await (b as any).proactiveTokenKeepAlive(true)
      res.json({ ok: !!r?.ok, result: r, bots: listBots(), status: b.getStatus() })
      return
    }
    const results: Array<{ account: string; ok: boolean; reason?: string }> = []
    for (const [acc, b] of bots.entries()) {
      const st = b.getStatus()
      if (!st.hasCachedAuth) continue
      const r = await (b as any).proactiveTokenKeepAlive(true)
      results.push({ account: acc, ok: !!r?.ok, reason: r?.reason })
    }
    res.json({ ok: true, results, bots: listBots() })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/transfer', (req, res) => {
  const body = req.body || {}
  if (body.all) {
    for (const b of bots.values()) b.transfer(body.server)
    res.json({ ok: true, bots: listBots() })
    return
  }
  const b = getBot(body.account)
  const ok = b.transfer(body.server)
  res.json({ ok, status: b.getStatus() })
})

app.post('/api/bot/tpa', (req, res) => {
  const body = req.body || {}
  if (body.all) {
    triggerSquadTpaWave(body.player, true)
    res.json({ ok: true, bots: listBots() })
    return
  }
  const b = getBot(body.account)
  const result = b.tpa(body.player, true)
  res.json({ ok: !!result, status: b.getStatus() })
})

app.post('/api/bot/command', (req, res) => {
  const body = req.body || {}
  if (!body.command) {
    res.status(400).json({ ok: false, error: 'Comando vacio' })
    return
  }
  if (body.all) {
    for (const b of bots.values()) b.sendCommandRaw(body.command)
    res.json({ ok: true })
    return
  }
  const b = getBot(body.account)
  const ok = b.sendCommandRaw(body.command)
  res.json({ ok })
})

app.post('/api/companion/config', (req, res) => {
  const body = req.body || {}
  if (body.applyToAll) {
    for (const b of bots.values()) b.configureCompanion(body)
    res.json({ ok: true, bots: listBots() })
    return
  }
  const b = getBot(body.account)
  const cfg = b.configureCompanion(body)
  res.json({ ok: true, companion: cfg, status: b.getStatus() })
})

app.post('/api/companion/action', (req, res) => {
  const body = req.body || {}
  if (body.all) {
    const results = Array.from(bots.values()).map((b) => ({
      account: b.account,
      ...(b as any).companionAction(body.action, body)
    }))
    res.json({ ok: true, results, bots: listBots() })
    return
  }
  const b = getBot(body.account)
  const result = (b as any).companionAction(body.action, body)
  res.json({ ...result, status: b.getStatus() })
})

app.get('/api/bot/camera-view', (req, res) => {
  try {
    const account = String(req.query.account || 'bot1').trim()
    const b = bots.get(account) || Array.from(bots.values())[0]
    if (!b) {
      res.status(404).json({ ok: false, error: 'Sin bots disponibles' })
      return
    }
    res.json((b as any).getCameraSnapshot())
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/bot/manual-input', (req, res) => {
  try {
    const body = req.body || {}
    const account = String(body.account || 'bot1').trim()
    const b = bots.get(account)
    if (!b) {
      res.status(404).json({ ok: false, error: 'Cuenta no encontrada' })
      return
    }
    const result = (b as any).setManualInput(body)
    res.json(result)
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

interface RadioTrackItem {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  previewUrl: string
}

const RADIO_STATION_QUERIES: Record<string, string[]> = {
  cocoteo: [
    'Jimmy Guzman Mienteme',
    'Bad Bunny',
    'Anuel AA',
    'Jimmy Guzman Gramos',
    'Rauw Alejandro',
    'Hermanos Espinoza',
    'Jhayco Holanda',
    'Chuyin',
    'Lunay',
    'Omar Courtz',
    'Blessd Medallo'
  ],
  perreo: [
    'Bad Bunny',
    'Anuel AA',
    'Jhayco',
    'Rauw Alejandro',
    'Lunay',
    'Omar Courtz',
    'Blessd'
  ],
  corridos: [
    'Jimmy Guzman Mienteme',
    'Jimmy Guzman Gramos',
    'Hermanos Espinoza',
    'Chuyin',
    'Jimmy Guzman'
  ]
}

const radioPlaylistCache = new Map<string, { ts: number; tracks: RadioTrackItem[] }>()
const djVoiceCache = new Map<string, { audioBase64: string; script: string }>()

async function fetchDeezerTracks (query: string, limit = 5): Promise<RadioTrackItem[]> {
  const r = await fetch('https://api.deezer.com/search/track?q=' + encodeURIComponent(query) + '&limit=' + limit)
  if (!r.ok) return []
  const d = await r.json() as { data?: Array<any> }
  const out: RadioTrackItem[] = []
  for (const t of (d.data || [])) {
    if (!t?.preview) continue
    out.push({
      id: String(t.id),
      title: String(t.title || 'Sin titulo'),
      artist: String(t.artist?.name || 'Artista'),
      album: String(t.album?.title || ''),
      cover: String(t.album?.cover_medium || t.album?.cover_small || ''),
      duration: Number(t.duration || 30),
      previewUrl: String(t.preview)
    })
  }
  return out
}

app.get('/api/radio/playlist', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim()
    const station = String(req.query.station || 'cocoteo').trim().toLowerCase()
    const refresh = req.query.refresh === '1'

    if (q) {
      const tracks = await fetchDeezerTracks(q, 20)
      res.json({ ok: true, station: 'search', query: q, tracks })
      return
    }

    const cacheKey = station
    const cached = radioPlaylistCache.get(cacheKey)
    if (!refresh && cached && (Date.now() - cached.ts) < 10 * 60 * 1000 && cached.tracks.length > 0) {
      res.json({ ok: true, station, tracks: cached.tracks })
      return
    }

    const queries = RADIO_STATION_QUERIES[station] || RADIO_STATION_QUERIES.cocoteo
    const buckets = await Promise.all(queries.map((term) => fetchDeezerTracks(term, 4).catch(() => [])))

    // Intercalar artistas round-robin y quitar duplicados de titulo+artista
    const seen = new Set<string>()
    const tracks: RadioTrackItem[] = []
    const maxLen = Math.max(0, ...buckets.map(b => b.length))
    for (let i = 0; i < maxLen; i++) {
      for (const bucket of buckets) {
        const item = bucket[i]
        if (!item) continue
        const key = (item.artist + '::' + item.title).toLowerCase().replace(/[^a-z0-9:]/g, '')
        if (seen.has(key)) continue
        seen.add(key)
        tracks.push(item)
      }
    }

    if (tracks.length > 0) {
      radioPlaylistCache.set(cacheKey, { ts: Date.now(), tracks })
    }
    res.json({ ok: true, station, tracks })
  } catch (e) {
    res.status(502).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.get('/api/radio/stream', async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim()
    if (!rawUrl) {
      res.status(400).send('Falta url')
      return
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      res.status(400).send('URL invalida')
      return
    }
    const host = parsed.hostname.toLowerCase()
    const allowed = parsed.protocol === 'https:' && (
      host.endsWith('.dzcdn.net') ||
      host.endsWith('.mzstatic.com')
    )
    if (!allowed) {
      res.status(403).send('Host de audio no permitido')
      return
    }

    const headers: Record<string, string> = {}
    if (typeof req.headers.range === 'string') {
      headers.Range = req.headers.range
    }
    const upstream = await fetch(parsed.toString(), { headers })
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status).send('Audio no disponible')
      return
    }

    res.status(upstream.status)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg')
    const len = upstream.headers.get('content-length')
    if (len) res.setHeader('Content-Length', len)
    const range = upstream.headers.get('content-range')
    if (range) res.setHeader('Content-Range', range)
    const acceptRanges = upstream.headers.get('accept-ranges')
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges)

    const buf = Buffer.from(await upstream.arrayBuffer())
    res.send(buf)
  } catch (e) {
    res.status(502).send(e instanceof Error ? e.message : 'Error de stream')
  }
})

app.post('/api/radio/dj-voice', async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY
    if (!apiKey) {
      res.status(503).json({
        ok: false,
        error: 'Configura GEMINI_API_KEY en Settings > Secrets para activar la voz DJ de Cocoteo FM.'
      })
      return
    }

    const body = req.body || {}
    const kind = String(body.kind || 'intro')
    const artist = String(body.artist || '').trim()
    const title = String(body.title || '').trim()
    const stationName = String(body.stationName || 'Cocoteo FM').trim()

    let script = ''
    if (kind === 'track' && artist && title) {
      script = `Ey... yeah, yeah, yeah. Estás escuchando ${stationName}, la ciento cuatro punto siete... Ahora te soltamos ${title}, de ${artist}. Súbele al volumen que esto está encendido, prrr!`
    } else if (kind === 'drop') {
      script = `Cocoteo FM, ciento cuatro punto siete! Yeah, seguimos activos sin freno, pura vibra de la calle, Anuel, Bad Bunny, Rauw, Jhayco y los corridos bien duros... Dale play!`
    } else {
      script = `Ey, yeah, yeah... Bienvenido a ${stationName}, ciento cuatro punto siete. El conejo en la cabina tirando Anuel, Bad Bunny, Jhayco, Rauw Alejandro, Jimmy Guzman, Hermanos Espinoza, Chuyin, Lunay, Omar Courtz y Blessd. ¡Prrr!`
    }

    const cacheKey = `${kind}:${stationName}:${artist}:${title}`.toLowerCase()
    const cached = djVoiceCache.get(cacheKey)
    if (cached) {
      res.json({ ok: true, mimeType: 'audio/wav', audioBase64: cached.audioBase64, script: cached.script, cached: true })
      return
    }

    const styleDesc = 'Deep, laid-back Puerto Rican urban music radio DJ, warm low baritone voice with relaxed Boricua cadence, subtle vocal fry, confident street charisma'
    const attempts: Array<{ apiVersion?: string; model: string; useSpeechMetadata: boolean; useSpeechConfig: boolean }> = [
      { apiVersion: 'v1alpha', model: 'gemini-3.8-flash-tts', useSpeechMetadata: true, useSpeechConfig: true },
      { model: 'gemini-3.8-flash-tts', useSpeechMetadata: false, useSpeechConfig: true },
      { model: 'gemini-3.8-flash-lite-tts', useSpeechMetadata: false, useSpeechConfig: true },
      { model: 'gemini-2.5-flash-preview-tts', useSpeechMetadata: false, useSpeechConfig: true },
      { model: 'gemini-2.5-flash-preview-tts', useSpeechMetadata: false, useSpeechConfig: false }
    ]

    let base64Audio: string | undefined
    let mimeType = 'audio/wav'
    let lastError = 'No se recibio audio desde Gemini TTS'

    for (const att of attempts) {
      try {
        const ai = new GoogleGenAI({
          apiKey,
          ...(att.apiVersion ? { apiVersion: att.apiVersion } : {}),
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build'
            }
          }
        })

        const part: Record<string, unknown> = att.useSpeechMetadata
          ? { text: script, speechMetadata: { style: styleDesc } }
          : { text: `Habla con voz grave, relajada y con flow boricua de locutor urbano nocturno: ${script}` }

        const config: Record<string, unknown> = {
          responseModalities: ['AUDIO']
        }
        if (att.useSpeechConfig) {
          config.speechConfig = {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Charon' }
            }
          }
        }

        const response = await ai.models.generateContent({
          model: att.model,
          contents: [{ role: 'user', parts: [part as any] }],
          config: config as any
        })

        const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData
        if (inline?.data) {
          base64Audio = inline.data
          if (inline.mimeType) mimeType = inline.mimeType
          break
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      }
    }

    if (!base64Audio) {
      res.status(502).json({ ok: false, error: lastError })
      return
    }

    if (djVoiceCache.size >= 40) {
      const oldest = djVoiceCache.keys().next().value
      if (oldest) djVoiceCache.delete(oldest)
    }
    djVoiceCache.set(cacheKey, { audioBase64: base64Audio, script })

    res.json({ ok: true, mimeType, audioBase64: base64Audio, script })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.get('/api/auth-backup/export', (_req, res) => {
  try {
    const accounts = Array.from(bots.keys())
    const configs: Record<string, unknown> = {}
    const authFiles: Record<string, Record<string, string>> = {}
    const readyProfiles: Array<{ account: string; gamertag: string | null }> = []
    let fileCount = 0

    for (const acc of accounts) {
      const cfgPath = path.join(DATA_DIR, 'config-' + acc + '.json')
      if (fs.existsSync(cfgPath)) {
        try {
          configs[acc] = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
        } catch { /* ignorar */ }
      }
      const accAuthDir = path.join(DATA_DIR, 'auth', acc)
      if (fs.existsSync(accAuthDir)) {
        const filesMap: Record<string, string> = {}
        for (const f of fs.readdirSync(accAuthDir)) {
          if (!/^[A-Za-z0-9_.-]{1,80}\.json$/.test(f)) continue
          const full = path.join(accAuthDir, f)
          try {
            const raw = fs.readFileSync(full, 'utf8')
            if (raw.trim().length <= 4) continue
            JSON.parse(raw)
            filesMap[f] = raw
            fileCount++
          } catch { /* ignorar */ }
        }
        if (Object.keys(filesMap).length > 0) {
          authFiles[acc] = filesMap
        }
      }
      const st = bots.get(acc)?.getStatus()
      if (st?.hasCachedAuth) {
        readyProfiles.push({ account: acc, gamertag: st.profile?.name || null })
      }
    }

    res.json({
      ok: true,
      backup: {
        version: 1,
        exportedAt: new Date().toISOString(),
        squad: accounts,
        configs,
        authFiles,
        summary: {
          totalAccounts: accounts.length,
          readyAccounts: readyProfiles.length,
          readyProfiles,
          fileCount
        }
      }
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/auth-backup/restore', (req, res) => {
  try {
    const raw = req.body?.backup || req.body
    if (!raw || typeof raw !== 'object' || !raw.authFiles || typeof raw.authFiles !== 'object') {
      res.status(400).json({ ok: false, error: 'Archivo de respaldo invalido' })
      return
    }

    for (const timer of pendingStartTimers.values()) clearTimeout(timer)
    pendingStartTimers.clear()
    for (const b of bots.values()) b.stop()

    const accRegex = /^[A-Za-z0-9_-]{1,24}$/
    const fileRegex = /^[A-Za-z0-9_.-]{1,80}\.json$/

    const candidateAccounts = new Set<string>()
    if (Array.isArray(raw.squad)) {
      for (const a of raw.squad) {
        const clean = String(a || '').trim()
        if (accRegex.test(clean)) candidateAccounts.add(clean)
      }
    }
    for (const a of Object.keys(raw.authFiles || {})) {
      if (accRegex.test(a)) candidateAccounts.add(a)
    }
    if (raw.configs && typeof raw.configs === 'object') {
      for (const a of Object.keys(raw.configs)) {
        if (accRegex.test(a)) candidateAccounts.add(a)
      }
    }

    if (candidateAccounts.size === 0) {
      res.status(400).json({ ok: false, error: 'El respaldo no contiene cuentas validas' })
      return
    }

    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })

    let restoredFiles = 0
    for (const acc of candidateAccounts) {
      if (raw.configs && raw.configs[acc] && typeof raw.configs[acc] === 'object') {
        const cfgPath = path.join(DATA_DIR, 'config-' + acc + '.json')
        fs.writeFileSync(cfgPath, JSON.stringify(raw.configs[acc], null, 2))
      }

      const accFiles = raw.authFiles[acc]
      if (accFiles && typeof accFiles === 'object') {
        const accAuthDir = path.join(DATA_DIR, 'auth', acc)
        fs.mkdirSync(accAuthDir, { recursive: true })
        for (const [fname, content] of Object.entries(accFiles)) {
          if (!fileRegex.test(fname) || fname.includes('..') || typeof content !== 'string') continue
          if (content.trim().length <= 4) continue
          try {
            JSON.parse(content)
          } catch { continue }
          fs.writeFileSync(path.join(accAuthDir, fname), content)
          restoredFiles++
        }
      }

      const bot = getBot(acc)
      if (typeof (bot as any).reloadAuthFromDisk === 'function') {
        ;(bot as any).reloadAuthFromDisk()
      }
    }

    saveSquad()
    const currentBots = listBots()
    const readyCount = currentBots.filter(b => b.hasCachedAuth).length
    res.json({
      ok: true,
      restoredAccounts: Array.from(candidateAccounts),
      restoredFiles,
      readyCount,
      bots: currentBots
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.get('/api/export-zip', async (_req, res) => {
  try {
    const zip = new JSZip()
    const engineCode = fs.readFileSync(path.join(__dirname, 'bot', 'engine.cjs'), 'utf8')
      .replace("require('./world.cjs')", "require('./world')")
    const worldCode = fs.readFileSync(path.join(__dirname, 'bot', 'world.cjs'), 'utf8')
    const standalonePkg = {
      name: 'vanish-bedrock-squad',
      version: '2.0.0',
      main: 'server.js',
      scripts: { start: 'node server.js' },
      dependencies: {
        'bedrock-protocol': '^3.61.0',
        express: '^4.21.2',
        'prismarine-auth': '^3.1.1',
        'prismarine-chunk': '^1.41.0',
        'prismarine-nbt': '^2.8.0',
        'prismarine-registry': '^1.12.0',
        vec3: '^0.2.0'
      }
    }
    const standaloneServer = `'use strict'
const express = require('express')
const { createBot } = require('./bot')
const app = express()
app.use(express.json())
const bots = new Map()
const getBot = (id) => {
  const acc = String(id || 'bot1').trim() || 'bot1'
  if (!bots.has(acc)) bots.set(acc, createBot({ account: acc, name: 'Vanish-' + acc }))
  return bots.get(acc)
}
getBot('bot1')
getBot('bot2')
app.get('/api/bots', (_req, res) => res.json({ ok: true, bots: Array.from(bots.keys()).map(k => bots.get(k).getStatus()) }))
app.post('/api/bot/start-all', (req, res) => {
  const body = req.body || {}
  Array.from(bots.values()).forEach((b, i) => setTimeout(() => b.start({ source: body.source, target: body.transferTarget, player: body.player }), i * 700))
  res.json({ ok: true })
})
app.listen(3000, () => console.log('Vanish Squad en http://localhost:3000'))
`
    zip.file('bot.js', engineCode)
    zip.file('world.js', worldCode)
    zip.file('server.js', standaloneServer)
    zip.file('package.json', JSON.stringify(standalonePkg, null, 2))
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', 'attachment; filename="vanish-bedrock-squad.zip"')
    res.send(buf)
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

// ─── Vanish Proxy API ────────────────────────────────────────────────────────
app.get('/api/proxy/status', (_req, res) => {
  res.json(vanishProxy.getStatus())
})

const PROXY_KEYBINDS_FILE = path.join(DATA_DIR, 'proxy-keybinds.json')
const PROXY_KEYBIND_IDS = new Set([
  'automine', 'tpmine', 'arraylist', 'fullbright', 'oreesp', 'storageesp', 'tracers', 'radar',
  'killaura', 'beastmode', 'crit', 'tpaura', 'infreach', 'aimbot', 'fly', 'creativefly',
  'noclip', 'antiborder', 'nofall', 'clickguisneak', 'joinmsg', 'clickgui'
])
const PROXY_KEY_PATTERN = /^(?:(?:CTRL|ALT|SHIFT)\+){0,3}(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|Insert|Home|End|PageUp|PageDown|Space|Tab|Backspace|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal))$/

function readProxyKeybinds () {
  try {
    const value = JSON.parse(fs.readFileSync(PROXY_KEYBINDS_FILE, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return { clickgui: 'Insert', ...Object.fromEntries(Object.entries(value).filter(([id, key]) => PROXY_KEYBIND_IDS.has(id) && typeof key === 'string' && PROXY_KEY_PATTERN.test(key))) }
  } catch { return { clickgui: 'Insert' } }
}

app.get('/api/proxy/keybinds', (_req, res) => {
  res.json({ ok: true, keybinds: readProxyKeybinds() })
})

app.post('/api/proxy/keybinds', (req, res) => {
  try {
    const input = req.body?.keybinds
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 40) {
      return res.status(400).json({ ok: false, error: 'Invalid keybind map' })
    }
    const entries = Object.entries(input)
    if (entries.some(([id, key]) => !PROXY_KEYBIND_IDS.has(id) || typeof key !== 'string' || !PROXY_KEY_PATTERN.test(key) || (key === 'Insert' && id !== 'clickgui'))) {
      return res.status(400).json({ ok: false, error: 'Unsupported module or key combination' })
    }
    if (new Set(entries.map(([, key]) => key)).size !== entries.length) {
      return res.status(400).json({ ok: false, error: 'A key combination can only be assigned once' })
    }
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const temp = `${PROXY_KEYBINDS_FILE}.tmp`
    fs.writeFileSync(temp, JSON.stringify({ clickgui: 'Insert', ...Object.fromEntries(entries) }, null, 2), { mode: 0o600 })
    fs.renameSync(temp, PROXY_KEYBINDS_FILE)
    res.json({ ok: true, keybinds: readProxyKeybinds() })
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/config', (req, res) => {
  try {
    const cfg = vanishProxy.updateConfig(req.body || {})
    res.json({ ok: true, config: cfg, status: vanishProxy.getStatus() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/start', async (req, res) => {
  try {
    const status = await vanishProxy.start(req.body || {})
    res.json(status)
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/stop', async (_req, res) => {
  try {
    const status = await vanishProxy.stop()
    res.json(status)
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/module', (req, res) => {
  try {
    const body = req.body || {}
    const player = vanishProxy.applyModuleUpdate(body.playerKey, body)
    res.json({ ok: true, player, status: vanishProxy.getStatus() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/command', (req, res) => {
  try {
    const body = req.body || {}
    const result = vanishProxy.runCommand(body.playerKey, body.command)
    res.json({ ok: true, ...result, status: vanishProxy.getStatus() })
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/xbox-login', async (req, res) => {
  try {
    const gamertag = req.body?.gamertag
    const status = await vanishProxy.startXboxLogin(gamertag)
    res.json(status)
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

app.post('/api/proxy/xbox-logout', (_req, res) => {
  try {
    const status = vanishProxy.clearXboxCache()
    res.json(status)
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

async function startServer () {
  const port = parseInt(process.env.PORT || '3000', 10)
  const host = process.env.HOST || '127.0.0.1'
  const isProd = process.env.NODE_ENV === 'production'

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    })
    app.use(vite.middlewares)
  } else {
    const distDir = path.join(__dirname, 'dist')
    app.use(express.static(distDir))
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
  }

  app.listen(port, host, () => {
    console.log('Vanish Squad server running on http://' + host + ':' + port)
  })
}

startServer().catch((err) => {
  console.error('Server boot error:', err)
  process.exit(1)
})
