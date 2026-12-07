'use strict'

const fs = require('fs')
const path = require('path')
const { Relay } = require('bedrock-protocol')
const { Authflow, Titles } = require('prismarine-auth')
const { Config } = require('./core/config')
const { createLogger } = require('./core/logger')
const { loadModules, ensurePlayerModules, getLoadedModules } = require('./modules/loader')
const { executeCommand } = require('./modules/chat-commands')
const { activeModuleNames } = require('./modules/arraylist')
const { EYE_HEIGHT, bindAuthPipeline } = require('./core/auth-pipeline.cjs')
const { hasVerifiedAccount, requireVerifiedAccount } = require('./core/account-link')
const { attachUpstreamDiagnostics } = require('./core/upstream-diagnostics')
const { instrumentRelayPlayer, instrumentUpstreamQueue } = require('./core/packet-diagnostics')

const DATA_DIR = path.resolve(__dirname, '..', '.bot-data')
const PROXY_CONFIG_FILE = path.join(DATA_DIR, 'proxy-config.json')
const PROXY_AUTH_DIR = path.join(DATA_DIR, 'proxy-auth')

function ensureDirs () {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
  if (!fs.existsSync(PROXY_AUTH_DIR)) fs.mkdirSync(PROXY_AUTH_DIR, { recursive: true })
}

function createVanishProxyManager () {
  ensureDirs()
  const config = new Config(PROXY_CONFIG_FILE)
  const diagnosticMode = process.env.VANISH_PROXY_RELAY_DIAGNOSTICS === '1'
  const tracePackets = diagnosticMode || process.env.VANISH_PROXY_PACKET_TRACE === '1'
  // Force sensible Bedrock defaults for embedded UI
  if (!config.data.proxy.version) config.data.proxy.version = '1.26.60'
  if (!config.data.proxy.motd) config.data.proxy.motd = '§1§lVanish Proxy'
  if (!config.data.proxy.levelName) config.data.proxy.levelName = '§4§lVanish §8| §fProxy'
  if (/paradox/i.test(String(config.data.proxy.levelName))) config.data.proxy.levelName = '§4§lVanish §8| §fProxy'
  config.data.features = { ...(config.data.features || {}), enableModules: true, enablePackInjection: false }
  // Vanish Proxy never silently downgrades a Microsoft/Xbox session to offline mode.
  config.data.destination.offline = false
  if (config.data.destination.host === config.data.proxy.host && Number(config.data.destination.port) === Number(config.data.proxy.port)) {
    config.data.destination.port = 19133
  }
  config.save()

  const logger = createLogger('Vanish Proxy')
  let relay = null
  let nethernetTransport = null
  let nethernetActive = false
  let nethernetError = null
  let status = 'stopped' // stopped | starting | running | error
  let lastError = null
  let msaCode = null
  let startedAt = 0
  let xboxLinking = false
  let linkedGamertag = null
  const connectedPlayers = new Map() // key -> RelayPlayer
  const logs = []

  function hasXboxCache () {
    try {
      const files = fs.readdirSync(PROXY_AUTH_DIR)
      return files.some(f => f.endsWith('_bed-cache.json') || f.endsWith('_live-cache.json') || f.endsWith('_xbl-cache.json'))
    } catch (_) {
      return false
    }
  }

  function addLog (level, text) {
    const entry = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      ts: new Date().toLocaleTimeString('es-MX', { hour12: false }),
      level,
      text: String(text || '')
    }
    logs.push(entry)
    if (logs.length > 250) logs.splice(0, logs.length - 250)
  }

  function playerKey (player) {
    return String(player?.connection?.address?.hash || player?.connection?.address || player?.profile?.name || 'player')
  }

  function serializePlayer (key, p) {
    const pos = p._proxyServerPos || p._proxyClientPos || null
    const world = p._proxyWorld
    const trackedOres = []
    if (world && pos) {
      if (p._tpmineTarget) trackedOres.push(p._tpmineTarget)
      else if (!p._tpmineEnabled && !p._amEnabled) {
        try {
          const ores = world.findNearestOres(pos, p._tpmineOres || ['all'], Math.min(48, p._tpmineRadius || 48), null, 1)
          if (Array.isArray(ores) && ores[0]) trackedOres.push(ores[0])
        } catch (_) {}
      }
    }
    const entities = []
    if (p._proxyEntities && pos) {
      const myRid = String(p._runtimeId ?? '')
      for (const [rid, ent] of p._proxyEntities) {
        if (rid === myRid) continue
        const dist = Math.hypot(ent.x - pos.x, ent.y - pos.y, ent.z - pos.z)
        if (dist <= 96) {
          entities.push({
            rid,
            name: ent.name || ent.tipo || 'entity',
            tipo: ent.tipo || 'player',
            dist: Number(dist.toFixed(1)),
            x: Number(ent.x.toFixed(1)),
            y: Number(ent.y.toFixed(1)),
            z: Number(ent.z.toFixed(1))
          })
        }
      }
      entities.sort((a, b) => a.dist - b.dist)
    }

    return {
      key,
      name: p.profile?.name || 'Conectando...',
      xuid: p.profile?.xuid || '',
      accountLinked: hasVerifiedAccount(p),
      hasUpstream: !!p.upstream,
      pos: pos ? { x: Number(pos.x.toFixed(1)), y: Number(pos.y.toFixed(1)), z: Number(pos.z.toFixed(1)) } : null,
      health: p._proxyHealth ?? 20,
      hunger: p._proxyHunger ?? 20,
      worldReady: !!world?.isReady,
      chunkCount: world ? (world.chunkCount || 0) : 0,
      subchunkCount: world ? (world.subchunkCount || 0) : 0,
      subchunkPacketsReceived: p._proxySubchunkPacketsReceived || 0,
      subchunkRequestsQueued: p._proxySubchunkRequestsQueued || 0,
      subchunkRequestsInFlight: p._proxyRequestedSubchunks?.size || 0,
      subchunkRequestError: p._proxySubchunkRequestError || null,
      worldDecodeError: world?.lastDecodeError || null,
      oreCount: p._oreTracker?.map ? p._oreTracker.map.size : 0,
      corrections: p._proxyCorrectionCount || 0,
      activeModules: activeModuleNames(p),
      modules: {
        killaura: !!p._kaEnabled,
        beastMode: !!p._kaBeastMode,
        beastOrbit: p._kaBeastOrbit !== false,
        kaRange: Number(p._kaRange) || 6,
        beastRange: Number(p._kaBeastRange) || 12,
        kaCps: Number(p._kaCps) || 12,
        kaMobs: !!p._kaTargetMobs,
        kaCrit: p._kaAutoCrit !== false,
        tpaura: !!p._tpauraEnabled,
        activeTarget: p._kaActiveTarget || null,
        tpMine: !!p._tpmineEnabled && !p._amEnabled,
        tpMineTp: p._tpmineTpEnabled !== false,
        tpMineHop: Math.max(1, Math.min(3, Number(p._tpmineTpHop) || 3.0)),
        tpMineRadius: Number(p._tpmineRadius) || 128,
        tpMineOres: Array.isArray(p._tpmineOres) ? p._tpmineOres : ['all'],
        tpMineMinVein: Number(p._tpmineMinVein) || 1,
        tpMineDistance: Number(p._tpmineMiningDistance) || 4.2,
        tpMineMinHealth: Number(p._tpmineMinHealth) || 8,
        tpMineAutoCollect: p._tpmineAutoCollect !== false,
        tpMineState: p._tpmineState || 'idle',
        tpMineMinedCount: p._tpmineMinedCount || 0,
        tpMineLastAction: p._tpmineLastAction || 'Inactivo',
        tpMineTarget: p._tpmineTarget || null,
        tpMineScanStats: p._tpmineScanStats || world?.lastScanStats || null,
        autoMine: !!p._amEnabled,
        autoMineTypes: p._amTypes || { diamond: true, iron: true },
        autoMineMinVein: Math.max(1, Number(p._amMinVein) || 1),
        autoMineRadius: Number(p._amRadius) || 48,
        autoMineWalkSpeed: Number(p._amWalkSpeed) || 0.38,
        autoMineTpSpeed: Number(p._amTpSpeed) || 4,
        autoMineDistance: Number(p._amMiningDistance) || 4.2,
        autoMineAutoEat: p._amAutoEat !== false,
        autoMineAutoCollect: p._amAutoCollect !== false,
        autoMineMinHealth: Number(p._amMinHealth) || 8,
        autoMineState: p._amEnabled ? (p._tpmineState || 'scanning') : (p._amState || 'idle'),
        autoMineMinedCount: p._amEnabled ? (p._tpmineMinedCount || 0) : (p._amMinedCount || 0),
        autoMineLastAction: p._amEnabled ? (p._tpmineLastAction || 'Buscando vetas') : (p._amLastAction || 'Inactivo'),
        autoMineTarget: p._amEnabled ? (p._tpmineTarget || null) : (p._amTarget || null),
        nearestOre: p._tpmineTarget || trackedOres[0] || null,
        tpMineScanStats: world?.lastScanStats || null,
        fly: !!p._flyEnabled,
        flyHSpeed: Number(p._flyHSpeed) || 2.0,
        flyVSpeed: Number(p._flyVSpeed) || 1.5,
        flyMotion: p._flyMotionEnabled !== false,
        flyAscendSpeed: Number(p._flyAscendSpeed ?? p._flyVSpeed) || 1.5,
        flyDescendSpeed: Number(p._flyDescendSpeed ?? p._flyVSpeed) || 1.5,
        flyAntiborder: !!p._flyAntiborder,
        creativeFly: !!p._cflyEnabled,
        disabler: !!(p._disablerEnabled || p._lifeboatModeEnabled),
        disablerMode: p._disablerMode || 'lifeboat',
        noFall: !!p._nofallEnabled,
        fullbright: !!p._fbEnabled,
        arraylist: p._arraylistEnabled !== false,
        oreEsp: !!p._oeEnabled,
        storageEsp: !!p._seEnabled,
        tracers: !!p._tracersEnabled,
        radar: !!p._radarEnabled,
        infinitereach: !!p._infinitereachEnabled,
        aimbot: !!p._aimbotEnabled,
        noclip: !!p._noclipEnabled,
        joinMessage: !!p._joinMessageEnabled,
        clickGuiSneak: !!p._clickGuiSneakTrigger
      },
      nearbyEntities: entities.slice(0, 20),
      excluded: p._proxyExcluded ? Array.from(p._proxyExcluded) : []
    }
  }

  function getConfigSummary () {
    return {
      proxyHost: config.get('proxy.host', '127.0.0.1'),
      proxyPort: Number(config.get('proxy.port', 19132)),
      nethernetUdpPort: Number(config.get('proxy.nethernetUdpPort', 19134)),
      version: config.get('proxy.version', '1.26.60'),
      motd: config.get('proxy.motd', '§1§lVanish Proxy'),
      destHost: config.get('destination.host', '127.0.0.1'),
      destPort: Number(config.get('destination.port', 19133)),
      offline: !!config.get('destination.offline', false)
    }
  }

  function updateConfig (patch = {}) {
    if (patch.proxyHost != null) config.data.proxy.host = String(patch.proxyHost).trim() || '127.0.0.1'
    if (patch.proxyPort != null) config.data.proxy.port = Math.max(1024, Math.min(65535, Number(patch.proxyPort) || 19132))
    if (patch.nethernetUdpPort != null) config.data.proxy.nethernetUdpPort = Math.max(1024, Math.min(65535, Number(patch.nethernetUdpPort) || 19134))
    if (patch.version != null) config.data.proxy.version = String(patch.version).trim() || '1.26.60'
    if (patch.motd != null) config.data.proxy.motd = String(patch.motd)
    if (patch.destHost != null) config.data.destination.host = String(patch.destHost).trim() || '127.0.0.1'
    if (patch.destPort != null) config.data.destination.port = Math.max(1, Math.min(65535, Number(patch.destPort) || 19133))
    if (patch.offline === true) throw new Error('Offline mode is disabled; authenticated Xbox connections are required.')
    config.data.destination.offline = false
    config.save()
    return getConfigSummary()
  }

  async function start (override = {}) {
    if (override && Object.keys(override).length) updateConfig(override)
    if (relay && (status === 'running' || status === 'starting')) {
      return getStatus()
    }
    const cfg = getConfigSummary()
    if (cfg.proxyHost === cfg.destHost && cfg.proxyPort === cfg.destPort) {
      throw new Error('The destination cannot be the proxy listener. Configure the host and port of your authorized private Bedrock world first.')
    }
    ensureDirs()
    status = 'starting'
    lastError = null
    msaCode = null
    nethernetActive = false
    nethernetError = null

    addLog('info', `Iniciando Vanish Proxy en ${cfg.proxyHost}:${cfg.proxyPort} (v${cfg.version}) → ${cfg.destHost}:${cfg.destPort} (${cfg.offline ? 'Offline' : 'Xbox Auth + NetherNet'})`)

    try {
      require('./core/managed-bedrock').verifyLibrary()
      // minecraft-data 3.117.0 contains the 1.26.60 packet schema. Mojang's
      // 1.26.65 release keeps protocol 2225 and has no packet changes.
      const relayVersion = cfg.version === '1.26.65' ? '1.26.60' : cfg.version
      relay = new Relay({
        version: relayVersion,
        host: cfg.proxyHost,
        port: cfg.proxyPort,
        destination: {
          host: cfg.destHost,
          port: cfg.destPort,
          offline: cfg.offline
        },
        offline: cfg.offline,
        maxPlayers: 100,
        logging: false,
        motd: {
          motd: cfg.motd,
          levelName: config.get('proxy.levelName', '§4§lVanish §8| §fProxy')
        },
        profilesFolder: PROXY_AUTH_DIR,
        onMsaCode (data, player) {
          msaCode = {
            url: data.verification_uri || 'https://www.microsoft.com/link',
            code: data.user_code || '',
            createdAt: Date.now()
          }
          addLog('auth', `Código Xbox MSA: ${msaCode.code} en ${msaCode.url}`)
          if (player && player.disconnect) {
            try {
              player.disconnect(
                '§4Vanish Proxy — Login Xbox requerido\n\n' +
                `§7Abre §f${msaCode.url}\n` +
                `§7Ingresa código §e${msaCode.code}\n` +
                '§7Inicia sesión y vuelve a entrar.'
              )
            } catch (_) {}
          }
        }
      })

      relay.RelayPlayer = instrumentRelayPlayer(relay.RelayPlayer, {
        tracePackets,
        log: (level, message) => addLog(level, message)
      })
      if (diagnosticMode) {
        addLog('warn', 'Diagnóstico limpio activo: módulos opcionales, hooks de jugador y resource packs desactivados; autenticación y cifrado siguen activos.')
      } else {
        loadModules(relay, config, logger)
      }

      relay.on('error', (err) => {
        const msg = err?.message || String(err)
        lastError = msg
        addLog('error', `Relay error: ${msg}`)
      })

      relay.on('connect', (player) => {
        const key = playerKey(player)
        connectedPlayers.set(key, player)
        if (!diagnosticMode) {
          bindAuthPipeline(player)
          ensurePlayerModules(player, relay, config, logger)
        }
        addLog('info', `Cliente conectado al proxy (${key})`)

        player.once('join', () => {
          msaCode = null
          addLog('info', `Jugador autenticado en proxy: ${player.profile?.name || key}`)
        })
        player.on('close', () => {
          connectedPlayers.delete(key)
          addLog('info', `Jugador desconectado: ${player.profile?.name || key}`)
        })
        player.on('clientbound', (packet) => {
          if (packet?.name !== 'disconnect') return
          const params = packet.params || {}
          const reason = params.message || params.reason || 'Motivo no incluido'
          addLog('warn', `El servidor destino desconectó a ${player.profile?.name || key}: ${String(reason).slice(0, 180)}`)
        })
      })

      relay.on('join', (player, upstream) => {
        msaCode = null
        const playerName = player.profile?.name || playerKey(player)
        instrumentUpstreamQueue(upstream, {
          tracePackets,
          log: (level, message) => addLog(level, message)
        })
        attachUpstreamDiagnostics(upstream, {
          playerName,
          log: (level, message) => addLog(level, message)
        })
        addLog('info', `Upstream listo para ${playerName} → ${cfg.destHost}:${cfg.destPort}`)
      })

      await relay.listen()
      addLog('info', `RakNet UDP escuchando en ${cfg.proxyHost}:${cfg.proxyPort}`)

      try {
        const { startNetherNetRelay } = require('./core/nethernet-relay-transport')
        nethernetTransport = await startNetherNetRelay(relay, {
          host: cfg.proxyHost,
          port: cfg.proxyPort,
          udpPort: cfg.nethernetUdpPort || 19134,
          version: cfg.version,
          identityFile: path.join(DATA_DIR, 'nethernet-identity.pem'),
          log: (msg) => addLog('info', `[NetherNet] ${msg}`)
        })
        nethernetActive = true
      } catch (nnErr) {
        nethernetActive = false
        nethernetError = nnErr?.message || String(nnErr)
        addLog('error', `[NetherNet] No disponible en este entorno: ${nethernetError}`)
      }

      status = 'running'
      addLog('info', `Vanish Proxy activo (RakNet UDP ${cfg.proxyPort}${nethernetActive ? ` + NetherNet TCP ${cfg.proxyPort} / WebRTC UDP ${cfg.nethernetUdpPort}` : ''})`)
    } catch (err) {
      status = 'error'
      lastError = err?.message || String(err)
      addLog('error', `Error iniciando proxy: ${lastError}`)
      try { nethernetTransport?.close() } catch (_) {}
      nethernetTransport = null
      nethernetActive = false
      try { if (relay?.raknet) await relay.close() } catch (_) {}
      relay = null
    }
    return getStatus()
  }

  async function stop () {
    if (!relay && !nethernetTransport) {
      status = 'stopped'
      return getStatus()
    }
    addLog('info', 'Deteniendo Vanish Proxy...')
    for (const p of connectedPlayers.values()) {
      try { p.disconnect('Vanish Proxy detenido') } catch (_) {}
    }
    connectedPlayers.clear()
    try { nethernetTransport?.close() } catch (_) {}
    nethernetTransport = null
    nethernetActive = false
    try {
      if (relay) await relay.close()
    } catch (_) {}
    relay = null
    status = 'stopped'
    msaCode = null
    addLog('info', 'Vanish Proxy detenido')
    return getStatus()
  }

  function resolveTargetPlayer (key) {
    if (key && connectedPlayers.has(key)) return connectedPlayers.get(key)
    const first = connectedPlayers.values().next()
    return first.done ? null : first.value
  }

  function applyModuleUpdate (playerKeyInput, body = {}) {
    const p = resolveTargetPlayer(playerKeyInput)
    if (!p) throw new Error('No hay ningún jugador conectado al Vanish Proxy todavía')
    requireVerifiedAccount(p)

    if (body.kaEnabled != null) p._kaEnabled = !!body.kaEnabled
    if (body.beastMode != null) {
      p._kaBeastMode = !!body.beastMode
      if (p._kaBeastMode) p._kaEnabled = true
    }
    if (body.beastOrbit != null) p._kaBeastOrbit = !!body.beastOrbit
    if (body.kaRange != null) p._kaRange = Math.max(3, Math.min(24, Number(body.kaRange) || 6))
    if (body.beastRange != null) p._kaBeastRange = Math.max(4, Math.min(28, Number(body.beastRange) || 12))
    if (body.kaCps != null) p._kaCps = Math.max(1, Math.min(20, Number(body.kaCps) || 12))
    if (body.kaMobs != null) p._kaTargetMobs = !!body.kaMobs
    if (body.kaCrit != null) p._kaAutoCrit = !!body.kaCrit
    if (body.tpaura != null) {
      p._tpauraEnabled = !!body.tpaura
      if (p._tpauraEnabled) p._kaEnabled = true
    }

    if (body.tpMine != null) {
      require('./modules/tpmine').setTPMineEnabled(p, !!body.tpMine)
      if (!p._tpmineEnabled) {
        p._tpmineActiveHijack = false
        p._tpmineTarget = null
        p._tpmineBreakJob = null
        p._tpmineState = 'idle'
      }
    }
    const automine = require('./modules/automine')
    if (body.autoMine != null) {
      if (body.autoMine && p._tpmineEnabled) {
        p._tpmineEnabled = false
        p._tpmineActiveHijack = false
        p._tpmineTarget = null
        require('./modules/tpmine').cancelProxyBlockBreak(p)
      }
      if (body.autoMine) automine.setAutoMineEnabled(p, true)
      else automine.setAutoMineEnabled(p, false)
    }
    if (body.autoMineTypes && typeof body.autoMineTypes === 'object' && !Array.isArray(body.autoMineTypes)) {
      const options = new Set(automine.typeOptions.map(option => option.id))
      p._amTypes = Object.fromEntries(Object.entries(body.autoMineTypes).filter(([id, value]) => options.has(id) && typeof value === 'boolean'))
      p._amTarget = null
      automine.syncMiningSettings(p)
      require('./modules/tpmine').cancelProxyBlockBreak(p)
    }
    if (body.autoMineMinVein != null) p._amMinVein = Math.max(1, Math.min(64, Math.floor(Number(body.autoMineMinVein) || 1)))
    if (body.autoMineRadius != null) p._amRadius = Math.max(8, Math.min(128, Number(body.autoMineRadius) || 48))
    if (body.autoMineWalkSpeed != null) p._amWalkSpeed = Math.max(0.12, Math.min(0.6, Number(body.autoMineWalkSpeed) || 0.38))
    if (body.autoMineTpSpeed != null) p._amTpSpeed = Math.max(1, Math.min(6, Number(body.autoMineTpSpeed) || 4))
    if (body.autoMineDistance != null) p._amMiningDistance = Math.max(2.5, Math.min(5, Number(body.autoMineDistance) || 4.2))
    if (body.autoMineAutoEat != null) p._amAutoEat = !!body.autoMineAutoEat
    if (body.autoMineAutoCollect != null) p._amAutoCollect = !!body.autoMineAutoCollect
    if (body.autoMineMinHealth != null) p._amMinHealth = Math.max(1, Math.min(20, Number(body.autoMineMinHealth) || 8))
    if (body.autoMineMinVein != null || body.autoMineRadius != null || body.autoMineWalkSpeed != null || body.autoMineTpSpeed != null || body.autoMineDistance != null || body.autoMineAutoEat != null || body.autoMineAutoCollect != null || body.autoMineMinHealth != null) automine.syncMiningSettings(p)
    if (body.tpMineTp != null) p._tpmineTpEnabled = !!body.tpMineTp
    if (body.tpMineHop != null) p._tpmineTpHop = Math.max(1, Math.min(3, Number(body.tpMineHop) || 3))
    if (body.tpMineRadius != null) p._tpmineRadius = Math.max(8, Math.min(128, Number(body.tpMineRadius) || 128))
    if (Array.isArray(body.tpMineOres)) {
      p._tpmineOres = body.tpMineOres.map(String).filter(id => require('./modules/tpmine').typeOptions.some(option => option.id === id))
      p._tpmineTarget = null
    }
    if (body.tpMineMinVein != null) p._tpmineMinVein = Math.max(1, Math.min(64, Number(body.tpMineMinVein) || 1))
    if (body.tpMineDistance != null) p._tpmineMiningDistance = Math.max(2.5, Math.min(5, Number(body.tpMineDistance) || 4.2))
    if (body.tpMineMinHealth != null) p._tpmineMinHealth = Math.max(1, Math.min(20, Number(body.tpMineMinHealth) || 8))
    if (body.tpMineAutoCollect != null) p._tpmineAutoCollect = !!body.tpMineAutoCollect

    if (body.fly != null) {
      const flyMod = require('./modules/fly')
      flyMod.setFlyState(p, !!body.fly)
    }
    if (body.flyHSpeed != null) {
      p._flyHSpeed = Math.max(0.2, Math.min(10, Number(body.flyHSpeed) || 2))
    }
    if (body.flyVSpeed != null) {
      p._flyVSpeed = Math.max(0.2, Math.min(10, Number(body.flyVSpeed) || 1.5))
      p._flyAscendSpeed = p._flyVSpeed
      p._flyDescendSpeed = p._flyVSpeed
    }
    if (body.flyMotion != null) p._flyMotionEnabled = !!body.flyMotion
    if (body.flyAscendSpeed != null) {
      p._flyAscendSpeed = Math.max(0.2, Math.min(10, Number(body.flyAscendSpeed) || 1.5))
      p._flyVSpeed = p._flyAscendSpeed
    }
    if (body.flyDescendSpeed != null) p._flyDescendSpeed = Math.max(0.2, Math.min(10, Number(body.flyDescendSpeed) || 1.5))
    if (p._flyEnabled && ['flyHSpeed', 'flyVSpeed', 'flyAscendSpeed', 'flyDescendSpeed'].some(key => body[key] != null)) {
      require('./modules/fly').sendFlyAbilities(p, true)
    }
    if (body.flyAntiborder != null) p._flyAntiborder = !!body.flyAntiborder
    if (body.creativeFly != null) p._cflyEnabled = !!body.creativeFly

    if (body.disabler === true) throw new Error('Disabler is unavailable; use relay diagnostics instead')
    if (body.disabler === false) { p._disablerEnabled = false; p._lifeboatModeEnabled = false }
    if (body.disablerMode && ['lifeboat', 'sml', 'sm'].includes(String(body.disablerMode).toLowerCase())) {
      p._disablerMode = String(body.disablerMode).toLowerCase()
    }

    if (body.noFall != null) p._nofallEnabled = !!body.noFall
    if (body.fullbright != null) p._fbEnabled = !!body.fullbright
    if (body.arraylist != null) p._arraylistEnabled = !!body.arraylist
    if (body.oreEsp != null) p._oeEnabled = !!body.oreEsp
    if (body.storageEsp != null) p._seEnabled = !!body.storageEsp
    if (body.tracers != null) p._tracersEnabled = !!body.tracers
    if (body.radar != null) p._radarEnabled = !!body.radar
    if (body.infinitereach != null) p._infinitereachEnabled = !!body.infinitereach
    if (body.aimbot != null) p._aimbotEnabled = !!body.aimbot
    if (body.noclip != null) p._noclipEnabled = !!body.noclip
    if (body.joinMessage != null) p._joinMessageEnabled = !!body.joinMessage
    if (body.clickGuiSneak != null) p._clickGuiSneakTrigger = !!body.clickGuiSneak
    if (body.openInGameGui) {
      try { require('./modules/clickgui').openMainMenu(p) } catch (_) {}
    }

    if (Array.isArray(body.excluded)) {
      p._proxyExcluded = new Set(body.excluded.map(s => String(s).trim().toLowerCase()).filter(Boolean))
    }

    addLog('info', `Módulos actualizados para ${p.profile?.name || 'jugador'}`)
    return serializePlayer(playerKey(p), p)
  }

  function runCommand (playerKeyInput, rawCmd) {
    const p = resolveTargetPlayer(playerKeyInput)
    if (!p) throw new Error('No hay ningún jugador conectado al Vanish Proxy todavía')
    const clean = String(rawCmd || '').trim().replace(/^\./, '')
    if (!clean) throw new Error('Comando vacío')
    const parts = clean.split(/\s+/)
    const cmd = parts.shift().toLowerCase()
    const { executeCommand: runLiveCommand } = require('./modules/chat-commands')
    const ok = runLiveCommand(p, cmd, parts)
    addLog('info', `Comando ejecutado (.${clean}) → ${ok ? 'OK' : 'No reconocido'}`)
    return { executed: ok, player: serializePlayer(playerKey(p), p) }
  }

  async function startXboxLogin (gamertagInput) {
    ensureDirs()
    const cleanName = String(gamertagInput || '').trim()
    if (!cleanName) {
      throw new Error('Escribe tu Gamertag exacto de Minecraft Bedrock antes de vincular Xbox.')
    }
    if (xboxLinking && msaCode) {
      return getStatus()
    }
    xboxLinking = true
    lastError = null
    msaCode = null
    addLog('auth', `Iniciando vinculación Xbox Live para "${cleanName}"...`)

    let resolvedInitial = false
    return await new Promise((resolve, reject) => {
      const flow = new Authflow(
        cleanName,
        PROXY_AUTH_DIR,
        {
          flow: 'live',
          authTitle: Titles.MinecraftNintendoSwitch,
          deviceType: 'Nintendo'
        },
        (data) => {
          msaCode = {
            url: data?.verification_uri || data?.verificationUri || 'https://www.microsoft.com/link',
            code: data?.user_code || data?.userCode || '',
            createdAt: Date.now()
          }
          addLog('auth', `Código Xbox MSA (${cleanName}): ${msaCode.code} en ${msaCode.url}`)
          if (!resolvedInitial) {
            resolvedInitial = true
            resolve(getStatus())
          }
        }
      )

      flow.getXboxToken().then(() => {
        xboxLinking = false
        msaCode = null
        linkedGamertag = cleanName
        addLog('info', `Sesión Xbox Live vinculada y guardada para "${cleanName}"`)
        if (!resolvedInitial) {
          resolvedInitial = true
          resolve(getStatus())
        }
      }).catch((err) => {
        xboxLinking = false
        const msg = err?.message || String(err)
        lastError = msg
        addLog('error', `Error Xbox Auth: ${msg}`)
        if (!resolvedInitial) {
          resolvedInitial = true
          reject(err)
        }
      })

      setTimeout(() => {
        if (!resolvedInitial) {
          resolvedInitial = true
          resolve(getStatus())
        }
      }, 4500)
    })
  }

  function clearXboxCache () {
    try {
      if (fs.existsSync(PROXY_AUTH_DIR)) {
        for (const f of fs.readdirSync(PROXY_AUTH_DIR)) {
          fs.unlinkSync(path.join(PROXY_AUTH_DIR, f))
        }
      }
      linkedGamertag = null
      msaCode = null
      xboxLinking = false
      addLog('info', 'Caché de sesión Xbox del proxy borrada.')
    } catch (e) {
      throw new Error('No se pudo borrar la caché Xbox: ' + (e.message || e))
    }
    return getStatus()
  }

  function getStatus () {
    const players = []
    for (const [k, p] of connectedPlayers) {
      players.push(serializePlayer(k, p))
    }
    return {
      ok: true,
      status,
      lastError,
      msaCode,
      nethernetActive,
      nethernetError,
      xboxLinking,
      xboxLinked: hasXboxCache(),
      linkedGamertag,
      uptimeMs: status === 'running' && startedAt ? (Date.now() - startedAt) : 0,
      config: getConfigSummary(),
      loadedModules: getLoadedModules().map(m => ({ name: m.name, description: m.description || '', category: m.category || 'General' })),
      players,
      logs: logs.slice(-80),
      diagnosticMode
    }
  }

  const origStart = start
  return {
    getStatus,
    updateConfig,
    start: async (override) => {
      startedAt = Date.now()
      return origStart(override)
    },
    stop,
    applyModuleUpdate,
    runCommand,
    startXboxLogin,
    clearXboxCache
  }
}

module.exports = { createVanishProxyManager }
