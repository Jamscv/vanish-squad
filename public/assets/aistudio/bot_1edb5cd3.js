'use strict'

// Bot de Minecraft Bedrock Edition
// - Autentica con cuenta Microsoft/Xbox usando flujo de "código de dispositivo" (device code).
// - Se une a un servidor.
// - Envía /transfer <servidor>.
// - Al terminar la transferencia (o 2,5 s después) envía /tpa <jugador>

const bedrock = require('bedrock-protocol')
const { Authflow, Titles } = require('prismarine-auth')
const crypto = require('crypto')
const path = require('path')
const os = require('os')
const fs = require('fs')

const CONFIG_FILE = path.join(__dirname, 'config.json')

const BOT_NAME = process.env.BEDROCK_BOT_NAME || 'VanishBot'
const SOURCE_HOST = process.env.BEDROCK_SOURCE_HOST || 'localhost'
const SOURCE_PORT = parseInt(process.env.BEDROCK_SOURCE_PORT || '19132', 10)
const DEFAULT_TRANSFER_TARGET = process.env.BEDROCK_TRANSFER_TARGET || 'sm39'
const GAME_VERSION = process.env.BEDROCK_VERSION || undefined

// Plantilla de comando de teletransporte. {player} se reemplaza por el jugador elegido en el panel.
const DEFAULT_TELEPORT_COMMAND = process.env.BEDROCK_TELEPORT_COMMAND || '/tpa {player}'

// Registro global de bots propios (cuenta -> gamertag en el juego). Todos los
// bots comparten esta lista para NUNCA atacarse entre ellos.
const botRegistry = new Map()
// Cuentas conectadas ahora mismo (para asignar posiciones de la formacion en U).
const botOnline = new Set()
// Posiciones de la formacion en U DETRAS del amo: b = bloques atras, s = bloques
// al costado (negativo izquierda, positivo derecha). 5 bots cierran la U.
const U_SLOTS = [
  { b: 2.2, s: 0 },
  { b: 2.8, s: -1.6 },
  { b: 2.8, s: 1.6 },
  { b: 1.5, s: -3.2 },
  { b: 1.5, s: 3.2 }
]

// Fabrica de bots multi-cuenta: cada cuenta tiene su propio flujo de Xbox
// (codigo de dispositivo), su propio cache de tokens y su propia conexion.
function createBot (opts = {}) {
const account = String(opts.account || 'bot1')
const botName = String(opts.name || ('Vanish-' + account))
const CONFIG_FILE = path.join(__dirname, 'config-' + account + '.json')

let authflow = null
let authCacheDir = null
let client = null
let connectRetries = 0
let autoRejoins = 0
let autoRejoinTimer = null

function getAuthflow () {
  if (!authflow) {
    // La primera cuenta reusa el cache legacy (tokens de VanishBot) para no
    // pedir login de nuevo; las demas cuentas tienen su propia carpeta.
    const legacyDir = path.join(os.homedir(), '.minecraft-bot', 'VanishBot')
    const isLegacy = account === 'bot1' && fs.existsSync(legacyDir)
    authCacheDir = isLegacy ? legacyDir : path.join(os.homedir(), '.minecraft-bot', 'Vanish', account)
    authflow = new Authflow(isLegacy ? 'VanishBot' : botName, authCacheDir, {
      flow: 'live',
      authTitle: Titles.MinecraftNintendoSwitch,
      deviceType: 'Nintendo'
    }, (data) => {
      console.log('[' + account + '][MS Auth] INICIA SESION para ' + botName + ' con codigo de dispositivo:')
      console.log('[' + account + '][MS Auth] Abre esta URL y escribe el codigo: ' + (data && (data.verification_uri || data.verificationUri)) + '')
      console.log('[' + account + '][MS Auth] CODIGO: ' + (data && (data.user_code || data.userCode)) + '')
      console.log('[' + account + '][MS Auth] Esperando aprobacion... (puede tardar minutos)')
    })
  }
  return authflow
}

const state = {
  status: 'offline', // offline | connecting | joined | transferring | teleporting | done | error
  phase: 'idle', // idle | source | dest
  server: null,
  transferSent: false,
  transferTarget: DEFAULT_TRANSFER_TARGET,
  teleportPlayer: '',
  transferDestination: null,
  lastSource: null,
  lastAction: null,
  profile: null
}

// ---------- Sistema de compañero (seguir / atacar / dar diamantes) ----------
const companion = {
  master: '',
  teleportCommand: DEFAULT_TELEPORT_COMMAND,
  follow: true,
  wander: false,
  attack: true,
  keepDistance: 3,
  attackRadius: 5,
  attackTarget: null,
  circleAngle: 0,
  orbit: true,
  autoArmor: true,
  orbitRadius: 3,
  orbitReach: 4.5,
  orbitBlocked: false,
  orbitBlockedAt: 0,
  orbitBlockCount: 0,
  walkCorrections: [],
  walkSuspendedUntil: 0,
  orbitStuckSince: 0,
  orbitLastPos: null,
  exclude: [],
  attackDamage: 6,
  diamonds: 16,
  botPos: null,
  serverY: null,
  serverYAt: 0,
  botRuntimeId: null,
  inventory: new Map(),
  selectedSlot: 0,
  botHealth: 20,
  autoEscape: false,
  escapeHp: 3,
  escapeCommand: '/hub',
  flyCommand: '',
  flyDuration: 10,
  flyHook: false,
  loggedMaster: false,
  botYaw: 0,
  botPitch: 0,
  authTick: 0,
  authInputOn: true,
  authTeleports: 0,
  flyUntil: 0,
  autoTpa: true,
  missingTicks: 0,
  lastAutoTpa: 0,
  escaped: false,
  players: new Map(), // runtimeId -> nombre
  entities: new Map(), // runtimeId -> { tipo, position }
  positions: new Map(), // runtimeId -> {x,y,z}
  rotations: new Map(), // runtimeId -> yaw
  tick: 0n,
  lastTpa: 0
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
      keepDistance: companion.keepDistance,
      attackRadius: companion.attackRadius,
      attackDamage: companion.attackDamage,
      diamonds: companion.diamonds,
      orbit: companion.orbit,
      orbitRadius: companion.orbitRadius,
      orbitReach: companion.orbitReach,
      exclude: companion.exclude,
      autoEscape: companion.autoEscape,
      escapeHp: companion.escapeHp,
      escapeCommand: companion.escapeCommand,
      flyCommand: companion.flyCommand,
      flyDuration: companion.flyDuration,
      autoTpa: companion.autoTpa,
      autoArmor: companion.autoArmor,
      useSword: companion.useSword,
      followFormation: companion.followFormation
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2))
  } catch (e) { console.log('[config] no se pudo guardar: ' + e) }
}

function loadConfig () {
  try {
    // Cada cuenta tiene su config; la primera cuenta hereda el config.json viejo.
    const file = fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : path.join(__dirname, 'config.json')
    if (!fs.existsSync(file)) return
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (cfg.transferTarget) state.transferTarget = cfg.transferTarget
    if (cfg.teleportPlayer) state.teleportPlayer = cfg.teleportPlayer
    if (cfg.lastSource) state.lastSource = cfg.lastSource
    if (cfg.master != null) companion.master = cfg.master
    if (cfg.teleportCommand) companion.teleportCommand = String(cfg.teleportCommand)
    for (const key of ['follow', 'wander', 'attack', 'autoEscape', 'autoTpa', 'orbit']) {
      if (cfg[key] != null) companion[key] = !!cfg[key]
    }
    for (const key of ['keepDistance', 'attackRadius', 'attackDamage', 'diamonds', 'escapeHp', 'flyDuration', 'orbitRadius', 'orbitReach']) {
      if (cfg[key] != null) companion[key] = Number(cfg[key])
    }
    if (Array.isArray(cfg.exclude)) companion.exclude = cfg.exclude.map(String)
    else if (typeof cfg.exclude === 'string' && cfg.exclude.trim()) companion.exclude = cfg.exclude.split(',').map(s => s.trim()).filter(Boolean)
    for (const key of ['escapeCommand', 'flyCommand']) {
      if (cfg[key] != null) companion[key] = String(cfg[key])
    }
    console.log('[config] configuracion cargada desde config.json')
  } catch (e) { console.log('[config] no se pudo cargar: ' + e) }
}

loadConfig()

function buildTeleportCommand (player) {
  const template = companion.teleportCommand || DEFAULT_TELEPORT_COMMAND
  return template.replace(/\{player\}/g, String(player || ''))
}

function setStatus (status, lastAction) {
  state.status = status
  if (lastAction) state.lastAction = lastAction
}

function parseTarget (target) {
  if (!target) return { host: SOURCE_HOST, port: SOURCE_PORT }
  const value = String(target)
  const idx = value.lastIndexOf(':')
  if (idx === -1) return { host: value, port: 19132 }
  const port = parseInt(value.slice(idx + 1), 10)
  return { host: value.slice(0, idx), port: Number.isNaN(port) ? 19132 : port }
}

// "sm39" es un alias interno del servidor, no un DNS. Si el servidor no nos dio
// una IP en el paquete de transferencia, volvemos al host original (el proxy).
function resolveDestination (target) {
  const value = String(target || '')
  const looksLikeAddress = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(value) ||
    /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?$/.test(value)
  if (!looksLikeAddress && state.lastSource) return { host: state.lastSource.host, port: state.lastSource.port }
  return parseTarget(value || (state.lastSource && state.lastSource.host))
}

// Bedrock convierte lo que escribes en el chat (cuando empieza con /) en un paquete
// 'command_request'. Enviarlo como texto 'text' solo lo muestra en el chat y no se ejecuta.
// Por defecto usamos command_request; con BEDROCK_COMMAND_MODE=chat se fuerza el texto.
const COMMAND_MODE = process.env.BEDROCK_COMMAND_MODE || 'packet'

function sendCommand (c, command) {
  if (COMMAND_MODE === 'chat') {
    const profile = state.profile || {}
    try {
      c.queue('text', {
        needs_translation: false,
        category: 1,
        type: 'chat',
        source_name: profile.name || botName,
        message: command,
        xuid: String(profile.xuid || ''),
        platform_chat_id: '',
        has_filtered_message: false
      })
      console.log('[cmd chat] ' + command)
    } catch (e) {
      console.log('[cmd] error enviando por chat: ' + e)
    }
    return
  }

  const uuid = crypto.randomUUID()
  console.log('[cmd] ' + command)
  c.once('command_output', (packet) => {
    if (packet.origin && packet.origin.uuid === uuid) {
      console.log('[cmd output] ' + command + ' -> ' + JSON.stringify(packet.output) + ' (' + packet.outputType + ')')
    }
  })
  c.queue('command_request', {
    command: command,
    origin: { type: 'player', uuid: uuid, request_id: '', player_entity_id: 0n },
    internal: false,
    version: 'latest'
  })
}

function openClient (host, port) {
  // Limpiar el estado de la conexion anterior: si el bot conservaba la posicion
  // vieja, el timer de player_auth_input disparaba DURANTE el login (el
  // serializador aun no existe) y se apagaba para siempre => bot congelado.
  companion.botPos = null
  companion.botRuntimeId = null
  companion.serverY = null
  companion.serverYAt = 0
  companion.attackTarget = null
  companion.walkTarget = null
  companion.entities.clear()
  companion.positions.clear()
  companion.players.clear()
  companion.rotations.clear()
  companion.loggedMaster = false
  companion.serverSelfPos = null
  companion._srvWalkLast = null
  companion._blockedMs = 0
  companion._wallMs = 0
  companion._detourDir = null
  companion._orbitCenter = null
  companion.suffocatingUntil = 0
  companion.unsafeSpots = []
  companion.jumping = false
  companion.jumpVy = 0
  companion.jumpY = null
  companion.jumpGoalY = null
  companion.climbTo = 0
  companion._progDist = null
  companion._progMs = 0
  companion._wallMs = 0
  companion._wtLast = null
  companion.jumpCooldownUntil = 0
  companion.authInputSuspendUntil = 0
  companion.moveKickCount = 0
  companion.ownMoveCount = 0
  companion.correctionsCount = 0
  companion.lastOwnMoveAt = null
  if (companion.posAt) companion.posAt.clear()
  // Re-armar TODO lo que un kick pudo haber apagado: sin esto, tras un kick
  // por anticheat el bot reconectaba pero quedaba ESTATUA (sin auth input,
  // sin caminar) para siempre.
  companion.authInputOn = true
  companion.authInputErrors = 0
  companion.walkEnabled = true
  companion.walkSuspendedUntil = 0
  companion.walkCorrections = []
  companion.attackPausedUntil = 0
  companion.stallAttackSince = 0
  const c = bedrock.createClient({
    host: host,
    port: port,
    username: botName,
    version: GAME_VERSION,
    authflow: getAuthflow(),
    profilesFolder: authCacheDir,
    // raknet-native trae un prebuild de Windows que funciona con Node 24 y soporta
    // el protocolo RakNet 11 usado por Bedrock 1.19.30+ (jsp-raknet solo soporta 10).
    raknetBackend: 'raknet-native',
    connectTimeout: 30000,
    conLog: (m) => console.log('[conn] ' + m)
  })
  client = c
  c.setMaxListeners(0)

  // Desde Bedrock 1.21.80 el servidor exige player_auth_input cada tick. Sin esto
  // el servidor streamea entidades alrededor de la ultima posicion que "cree" del
  // cliente y el anticheat puede marcar la conexion. Mandamos la posicion
  // EXACTA que el servidor ya nos confirmo (botPos) con input en cero.
  const authTimer = setInterval(() => {
    if (c._closed || !companion.botPos) return
    // Si el anticheat nos pidio pausa, la respetamos 25s y volvemos a mandar
    // input (si no, el bot se quedaba sin auth input para siempre).
    if (!companion.authInputOn && companion.authInputSuspendUntil && Date.now() > companion.authInputSuspendUntil) {
      companion.authInputOn = true
      companion.authInputSuspendUntil = 0
      console.log('[auth-input] reactivado tras la pausa del anticheat')
    }
    if (!companion.authInputOn) return
    if (typeof c.authTick !== 'number' || !Number.isFinite(c.authTick)) c.authTick = 0
    const teleports = Math.max(0, companion.authTeleports | 0)
    if (teleports > 0) companion.authTeleports = teleports - 1

    // Caminar de verdad: un paso de max 0.2 bloques por tick (4 bloques/s),
    // igual que un cliente real en modo autoritativo. Si el anticheat rechaza
    // esto, el handler de kick apaga walkEnabled y volvemos a solo /tpa.
    let pos = { x: companion.botPos.x, y: companion.botPos.y, z: companion.botPos.z }
    let moveVec = { x: 0, y: 0 }
    let yaw = companion.botYaw || 0
    const flags = teleports > 0 ? ['handled_teleport'] : []
    const wt = companion.walkTarget
    // Altura confirmada por el servidor: nuestro "suelo" real.
    const floor = companion.serverY != null ? companion.serverY : pos.y
    let wantJump = false
    let moving = false
    if (companion.walkEnabled !== false && Date.now() >= (companion.walkSuspendedUntil || 0) && wt && wt.x != null) {
      const dx = wt.x - pos.x
      const dz = wt.z - pos.z
      const dist = Math.hypot(dx, dz)
      // SUBIR BLOQUES: el destino puede estar SOLO mas arriba (mismo x/z).
      // Antes esto se calculaba dentro del "si hay que caminar", asi que con
      // el bot ya pegado en X/Z nunca saltaba y se quedaba en el hueco.
      const dyt = (wt.y != null ? wt.y : floor) - floor
      if (dyt > 0.5 && dist < 2.2) wantJump = true
      if (dist > 0.3) {
        moving = true
        // Sprint si el destino queda a mas de 4 bloques (alcanzarte rapido),
        // paso normal de jugador (0.2/tick) cuando ya va en su puesto.
        const sprint = dist > 4
        const step = Math.min(sprint ? 0.27 : 0.2, dist)
        pos.x += (dx / dist) * step
        pos.z += (dz / dist) * step
        moveVec = { x: dx / dist, y: dz / dist }
        yaw = Math.atan2(dx, dz) * 180 / Math.PI
        if (!flags.length) flags.push('up')
        if (sprint) flags.push('sprinting')
        // Anti-asfixia activa: saltar en cada paso para salir de la pared y
        // subir bloques hasta el nivel del enemigo.
        if (companion.suffocatingUntil && Date.now() < companion.suffocatingUntil) wantJump = true
        // ATASCADO (por PROGRESO real, no por eco del servidor): LifeBoat casi
        // nunca nos devuelve nuestra propia posicion, asi que medir
        // serverSelfPos nos marcaba "atascado" SIEMPRE y el bot saltaba en
        // bucle sin avanzar (se quedaba vibrando en el aire). Ahora medimos si
        // la distancia real al destino BAJA: si no baja, salto; si sigue sin
        // bajar, rodeo lateral; si pelea >5s, soltamos y re-apuntamos.
        // IMPORTANTE: si el destino se MUEVE (el amo camina/esquiva) la
        // distancia no baja aunque el bot avance: eso NO es estar atascado.
        const now = Date.now()
        const wtMoved = companion._wtLast
          ? Math.hypot(wt.x - companion._wtLast.x, wt.z - companion._wtLast.z)
          : 99
        companion._wtLast = { x: wt.x, z: wt.z }
        if (dist > 1.2 && wtMoved < 0.4 && !companion.jumping) {
          if (companion._progDist == null || dist < companion._progDist - 0.12) {
            companion._progDist = dist
            companion._progAt = now
            companion._progMs = 0
          } else {
            companion._progMs = now - (companion._progAt || now)
          }
        } else if (wtMoved >= 0.4) {
          companion._progDist = dist
          companion._progAt = now
          companion._progMs = 0
        } else {
          companion._progMs = Math.max(0, now - (companion._progAt || now))
        }
        if (companion._progMs > 900) wantJump = true
        if (companion._progMs > 2000) {
          if (!companion._detourDir) companion._detourDir = Math.random() < 0.5 ? 1 : -1
          const base = Math.atan2(dx, dz)
          const ang = base + companion._detourDir * (Math.PI / 3) // 60° a un lado
          pos.x += Math.sin(ang) * step
          pos.z += Math.cos(ang) * step
          moveVec = { x: Math.sin(ang), y: Math.cos(ang) }
          yaw = ang * 180 / Math.PI
          companion._progMs = 1000
          companion._wallMs = (companion._wallMs || 0) + 600
          if (companion._wallMs > 5000) {
            // 5s sin acercarse (pared de 2, esquina): soltamos el destino y el
            // followTick lo re-fija con tu posicion VIVA.
            companion._detourDir = -companion._detourDir
            companion._wallMs = 0
            companion._progDist = null
            companion.walkTarget = null
          }
        } else if (companion._progMs < 300) {
          companion._wallMs = 0
        }
      } else if (dyt > 0.5 && dist > 0.05) {
        // Ya estamos en la columna del escalon pero un bloque abajo: saltar en
        // el sitio NO sube. Empujamos un pelin hacia el destino para que la
        // colision nos levante, como hace un jugador real.
        moving = true
        const stepUp = Math.min(0.12, dist)
        pos.x += (dx / dist) * stepUp
        pos.z += (dz / dist) * stepUp
        moveVec = { x: dx / dist, y: dz / dist }
        yaw = Math.atan2(dx, dz) * 180 / Math.PI
        if (!flags.length) flags.push('up')
      } else if (dyt <= 0.5) {
        companion.walkTarget = null
        companion._progDist = null
        companion._progMs = 0
        companion._wallMs = 0
      }
    }

    // FISICA VERTICAL REAL (aqui estaba el bug de "no sube el bloque"):
    // antes mandabamos SIEMPRE la Y del suelo, asi que el flag 'jumping' no
    // movia el cuerpo: el bot empujaba el cajon de 1 hacia adelante hasta
    // asfixiarse dentro. Ahora simulamos el salto de Bedrock (impulso 0.42,
    // gravedad 0.08 por tick) y aterrizamos cuando la Y confirmada por el
    // servidor sube al bloque nuevo (o volvemos al suelo).
    // Enemigo por encima (volando/encima de bloque) o asfixia: saltar aunque
    // no haya walkTarget; la fisica vertical nos sube hacia su punto.
    if (companion.climbTo && Date.now() < companion.climbTo) wantJump = true
    // Cooldown entre saltos: sin esto el bot aterrizaba y volvia a saltar el
    // mismo tick (bunny hop infinito) y el anticheat lo leia como "movement
    // cheats". Un jugador real deja pasar un instante.
    if (Date.now() < (companion.jumpCooldownUntil || 0)) wantJump = false
    if (wantJump && !companion.jumping) {
      companion.jumping = true
      companion.jumpVy = 0.42
      companion.jumpY = floor
      // Guardamos a que altura queremos SUBIR: si el destino esta a <=1.3
      // bloques aterrizamos en ese nivel (escalon) en vez de volver al suelo
      // viejo, y el servidor confirma o corrige.
      companion.jumpGoalY = (wt && wt.y != null && wt.y > floor + 0.5) ? wt.y : null
      if (!companion.lastJumpLog || Date.now() - companion.lastJumpLog > 2000) {
        companion.lastJumpLog = Date.now()
        console.log('[bot] salto para subir: floor=' + Number(floor).toFixed(2) + ' destino=' + (companion.jumpGoalY != null ? Number(companion.jumpGoalY).toFixed(2) : '-'))
      }
    }
    let ny = floor
    if (companion.jumping) {
      const vy = companion.jumpVy == null ? 0.42 : companion.jumpVy
      let py = (companion.jumpY == null ? floor : companion.jumpY) + vy
      // El servidor confirmo una altura mayor (acepto el escalon): aterrizar
      // ahi en vez de seguir subiendo en el aire.
      if (py < floor) py = floor
      // La gravedad se aplica DESPUES de mover: con el impulso completo
      // (0.42) el salto llega a ~1.3 bloques y SI sube el cajon de 1.
      companion.jumpVy = vy - 0.08
      // Altura de aterrizaje: si saltamos para subir un escalon (destino a
      // <=1.3 bloques), aterrizamos en esa altura. Antes SIEMPRE volviamos a
      // la Y confirmada vieja, o sea el bot saltaba y caia en el mismo hueco.
      let landY = floor
      if (companion.jumpGoalY != null && companion.jumpGoalY > floor + 0.5 && companion.jumpGoalY <= floor + 1.3) landY = companion.jumpGoalY
      if (vy <= 0 && py <= landY + 0.001) {
        companion.jumping = false
        companion.jumpY = null
        companion.jumpVy = 0
        companion.jumpGoalY = null
        companion.jumpCooldownUntil = Date.now() + 260
        ny = landY
        if (landY > floor + 0.01) {
          // Aterrizamos arriba: usamos esa altura como piso provisional (el
          // servidor la corrige si no habia bloque).
          companion.serverY = landY
          companion.serverYAt = Date.now()
        }
      } else {
        companion.jumpY = py
        ny = py
        if (!flags.includes('jumping')) flags.push('jumping')
        // Seguimos mandando 'up' en el aire para no frenar el avance a mitad
        // del salto (asi se sube el bloque caminando, como un jugador real).
        if (moving && !flags.includes('up')) flags.push('up')
      }
    }
    pos.y = ny
    companion.botPos = pos
    try {
      c.queue('player_auth_input', {
        pitch: companion.botPitch || 0,
        yaw: yaw,
        position: pos,
        move_vector: moveVec,
        head_yaw: yaw,
        input_data: flags,
        input_mode: 1, // mouse
        play_mode: 0, // normal
        interaction_model: 2, // classic
        interact_rotation: { x: companion.botPitch || 0, y: yaw },
        tick: BigInt((c.authTick += 1)),
        delta: { x: 0, y: 0, z: 0 },
        analogue_move_vector: { x: 0, y: 0 },
        camera_orientation: { x: 0, y: 0, z: 0 },
        raw_move_vector: { x: 0, y: 0 }
      })
    } catch (e) {
      console.log('[auth-input] error: ' + e.message)
      // Un error momentaneo (login en curso, reconectando) NO debe apagar el
      // caminar para siempre. Solo lo apagamos tras 10 errores seguidos.
      companion.authInputErrors = (companion.authInputErrors || 0) + 1
      if (companion.authInputErrors >= 10) {
        companion.authInputOn = false
        console.log('[auth-input] desactivado tras 10 errores seguidos')
      }
      return
    }
    companion.authInputErrors = 0
  }, 50)
  c._authTimer = authTimer

  // El servidor puede mandar un TransferPacket real con la direccion del mundo
  // destino (ej: sm39). Reconectar DIRECTO a esa direccion es la forma correcta
  // de entrar al survival: como cliente nuevo recibe el spawn completo con
  // todas las entidades (asi lo hacen los bots comerciales).
  c.on('respawn', () => {
    // Muerte o cambio de mundo: limpiar entidades viejas para no usar posiciones obsoletas.
    companion.entities.clear()
    companion.positions.clear()
    companion.attackTarget = null
    // Tras morir (ej. inWall por la orbita), pausamos la orbita 12s para no
    // reaparecer y saltar otra vez a la misma pared.
    companion.orbitBlocked = true
    companion.orbitBlockedAt = Date.now()
    companion.orbitBlockCount = Math.max(companion.orbitBlockCount || 0, 1)
    companion.jumping = false
    companion.jumpVy = 0
    companion.jumpY = null
    companion.jumpGoalY = null
    companion.climbTo = 0
    companion._progDist = null
    companion._progMs = 0
    companion._wallMs = 0
    companion._wtLast = null
    console.log('[bot] respawn: orbita en pausa temporal')
  })

  // El servidor puede corregir la posicion del bot (rewind): acatamos su version.
  // Si corrige MUCHO en poco tiempo, el anticheat esta incómodo con nuestro
  // movimiento: suspendemos el caminar 20s (quedamos quietos pegando) para
  // evitar el kick de "movement cheats".
  c.on('correct_player_move_prediction', (p) => {
    if (!p || !companion.botRuntimeId) return
    const rid = p.runtime_entity_id
    if (String(rid) !== String(companion.botRuntimeId)) return
    if (!p.position || typeof p.position.x !== 'number') return
    companion.botPos = { x: p.position.x, y: p.position.y, z: p.position.z }
    companion.serverY = p.position.y
    companion.correctionsCount = (companion.correctionsCount || 0) + 1
    const now = Date.now()
    companion.walkCorrections.push(now)
    companion.walkCorrections = companion.walkCorrections.filter(t => now - t < 3000)
    if (companion.walkCorrections.length >= 6 && now > companion.walkSuspendedUntil) {
      companion.walkSuspendedUntil = now + 8000
      companion.walkTarget = null
      console.log('[bot] muchas correcciones del servidor: caminar en pausa 8s')
    }
  })

  c.on('add_player', (p) => {
    if (!p || !p.username) return
    const rid = String(p.runtime_id)
    // Un jugador solo tiene UN rid a la vez: al teleportarse/cambiar de mundo
    // el server lo reasigna. Borramos los rid viejos con el mismo nombre para
    // no terminar buscando al amo en un rid fantasma sin posicion.
    for (const [oldRid, oldName] of companion.players) {
      if (oldRid !== rid && oldName && String(oldName).toLowerCase() === String(p.username).toLowerCase()) {
        companion.players.delete(oldRid)
        companion.positions.delete(oldRid)
        if (companion.posAt) companion.posAt.delete(oldRid)
      }
    }
    companion.players.set(rid, p.username)
    if (p.position) {
      companion.positions.set(rid, { x: p.position.x, y: p.position.y, z: p.position.z })
      if (!companion.posAt) companion.posAt = new Map()
      companion.posAt.set(rid, Date.now())
    }
    console.log('[bot] jugador visible: ' + p.username + ' (rid ' + rid + ')')
  })
  c.on('start_game', (p) => {
    if (!p) return
    if (p.runtime_entity_id != null) companion.botRuntimeId = p.runtime_entity_id
    if (p.player_position) {
      companion.botPos = { x: p.player_position.x, y: p.player_position.y, z: p.player_position.z }
      companion.positions.set(String(companion.botRuntimeId), companion.botPos)
      console.log('[bot] posicion inicial: ' + JSON.stringify(companion.botPos))
    }
  })
  c.on('session', (p) => {
    state.profile = p
    console.log('[auth] perfil xbox recibido: ' + JSON.stringify(p))
    // Registrar el gamertag de este bot para que los demas no lo ataquen.
    if (p && p.name) botRegistry.set(account, p.name)
  })
  c.on('text', (p) => {
    if (!p || !p.message) return
    const who = p.source_name ? p.source_name + ': ' : ''
    console.log('[chat] ' + who + p.message)
    const msg = String(p.message).replace(/\u00a7./g, '')
    // Auto-tpaccept: si el amo pide teleportarse AL bot, aceptar.
    const m = msg.match(/^(.+?) would like to teleport to you/i)
    if (m) {
      const sender = m[1].trim()
      if (companion.master && sender.toLowerCase() === companion.master.toLowerCase()) {
        console.log('[bot] auto-tpaccept a ' + sender)
        sendCommand(c, '/tpaccept')
      }
    }
    // "You cannot teleport while in combat!" => el ataque bloquea el /tpa.
    // Pausamos el ataque 6s para que el /tpa pueda salir y volvamos contigo.
    if (/cannot teleport while in combat/i.test(msg)) {
      companion.attackPausedUntil = Date.now() + 6000
      companion.attackTarget = null
      console.log('[bot] pausa de ataque 6s para poder hacer /tpa')
    }
    // Muerte: pedir respawn para volver al mundo.
    if (/^(You died|You were slain|You were shot)/i.test(msg) || msg.includes('OpticIvy8825') && /died|slain|shot|was killed/.test(msg)) {
      setTimeout(() => {
        if (c._closed) return
        console.log('[bot] enviando respawn...')
        try {
          c.queue('respawn', {
            position: { x: 0, y: 0, z: 0 },
            state: 'client_ready',
            runtime_entity_id: BigInt(companion.botRuntimeId || 0)
          })
        } catch (e) { console.log('[bot] error respawn: ' + e.message) }
      }, 1200)
    }
  })
  c.on('move_player', (p) => {
    if (!p) return
    const rid = p.runtime_id ?? p.runtime_entity_id
    if (rid == null) return
    const pos = p.position || p
    if (!pos || typeof pos.x !== 'number') return
    const point = { x: pos.x, y: pos.y, z: pos.z }
    companion.positions.set(String(rid), point)
    if (!companion.posAt) companion.posAt = new Map()
    companion.posAt.set(String(rid), Date.now())
    const rr = p.rotation || p.head_rotation || {}
    if (typeof rr.y === 'number') companion.rotations.set(String(rid), rr.y)
    if (companion.botRuntimeId != null && String(rid) === String(companion.botRuntimeId)) {
      const prev = companion.botPos
      companion.botPos = point
      companion.serverY = point.y
      companion.serverYAt = Date.now()
      companion.serverSelfPos = point
      companion.ownMoveCount = (companion.ownMoveCount || 0) + 1
      companion.lastOwnMoveAt = Date.now()
      const r = p.rotation || p.head_rotation || {}
      if (typeof r.x === 'number') companion.botPitch = r.x
      if (typeof r.y === 'number') companion.botYaw = r.y
      // Teleport del servidor (ej: /tpa): las entidades/posiciones de antes
      // quedan obsoletas. Los NOMBRES de jugadores NO: los conservamos para
      // poder seguir identificando al amo (los rids se reasignan al
      // reaparecer y sin el nombre el bot confundia al amo con un enemigo).
      if (prev && (Math.abs(point.x - prev.x) > 2 || Math.abs(point.y - prev.y) > 2 || Math.abs(point.z - prev.z) > 2)) {
        companion.authTeleports = 6
        companion.entities.clear()
        companion.positions.clear()
        companion.attackTarget = null
        companion.walkTarget = null
        companion.loggedMaster = false
        companion.botPos = point
        console.log('[bot] teleport detectado, mundo refrescado')
      }
    }
  })
  c.on('move_entity', (p) => {
    if (!p) return
    const rid = p.runtime_entity_id
    if (rid == null || !p.position) return
    const key = String(rid)
    companion.positions.set(key, { x: p.position.x, y: p.position.y, z: p.position.z })
    if (!companion.posAt) companion.posAt = new Map()
    companion.posAt.set(key, Date.now())
    if (companion.botRuntimeId != null && String(rid) === String(companion.botRuntimeId)) companion.botPos = { ...p.position }
  })
  c.on('move_entity_delta', (p) => {
    if (!p) return
    const rid = p.runtime_entity_id
    if (rid == null || !['x', 'y', 'z'].some(axis => typeof p[axis] === 'number')) return
    const key = String(rid)
    const prev = companion.positions.get(key) || { x: 0, y: 0, z: 0 }
    const point = {
      x: p.x != null ? p.x : prev.x,
      y: p.y != null ? p.y : prev.y,
      z: p.z != null ? p.z : prev.z
    }
    companion.positions.set(key, point)
    if (!companion.posAt) companion.posAt = new Map()
    companion.posAt.set(key, Date.now())
    if (companion.botRuntimeId != null && String(rid) === String(companion.botRuntimeId)) companion.botPos = point
  })
  c.on('player_hotbar', (p) => {
    if (p && p.selected_slot != null) companion.selectedSlot = p.selected_slot
  })
  c.on('inventory_content', (p) => {
    if (!p || !Array.isArray(p.input)) return
    companion.inventory.clear()
    p.input.forEach((it, i) => companion.inventory.set(i, it))
  })
  c.on('inventory_slot', (p) => {
    if (p && p.item) companion.inventory.set(p.slot, p.item)
  })
  c.on('add_entity', (p) => {
    if (!p || p.runtime_id == null) return
    companion.entities.set(String(p.runtime_id), { tipo: p.entity_type, position: p.position })
  })
  c.on('remove_entity', (p) => {
    const rid = p && (p.entity_id_self ?? p.runtime_entity_id)
    if (rid != null) companion.entities.delete(String(rid))
  })
  c.on('update_attributes', (p) => {
    if (!p) return
    const rid = String(p.runtime_entity_id)
    const list = p.attributes || []
    const hp = list.find(a => String(a && a.name || '').includes('health'))
    if (!hp || typeof hp.current !== 'number') return
    // Salud de entidades (para confirmar si los golpes hacen daño)
    const ent = companion.entities.get(rid)
    if (ent && ent.hp != null && ent.hp !== hp.current && rid === companion.attackTarget) {
      console.log('[bot] golpe confirmado rid=' + rid + ' HP ' + ent.hp + ' -> ' + hp.current)
    }
    if (ent) ent.hp = hp.current
    if (companion.botRuntimeId == null || rid !== String(companion.botRuntimeId)) return
    const prevHp = companion.botHealth
    companion.botHealth = hp.current
    // ANTI-ASFIXIA: si perdemos vida de golpe (>=1.5) estamos recibiendo dano
    // (inWall/sufocacion al aterrizar en pared). Reaccion COMO JUGADOR:
    // caminar+saltar hacia el enemigo (subir los bloques hasta su punto) en
    // vez de quedarnos muriendo en la pared.
    if (prevHp != null && hp.current < prevHp - 1.5 && companion.botPos) {
      companion.unsafeSpots = (companion.unsafeSpots || [])
      companion.unsafeSpots.push({ x: companion.botPos.x, y: companion.botPos.y, z: companion.botPos.z, at: Date.now() })
      if (companion.unsafeSpots.length > 60) companion.unsafeSpots.shift()
      companion.suffocatingUntil = Date.now() + 2500
      companion.orbitBlocked = true // pausa corta; el backoff la reintenta
      companion.orbitBlockedAt = Date.now()
      companion.orbitBlockCount = Math.max(companion.orbitBlockCount || 0, 1)
      const tRid = companion.attackTarget
      const tPos = tRid ? (companion.positions.get(tRid) || (companion.entities.get(tRid) || {}).position) : null
      if (tPos) {
        companion.climbTo = Date.now() + 2500
        moveBotTo(tPos.x, tPos.y, tPos.z, Math.atan2(tPos.x - companion.botPos.x, tPos.z - companion.botPos.z) * 180 / Math.PI)
        console.log('[bot] recibo dano (sufocacion?): trepo caminando hacia el objetivo')
      } else {
        // Sin enemigo (p.ej. sufocacion al spawnear dentro de una pared):
        // salir saltando hacia donde este el amo (o en una direccion al azar)
        // en vez de quedarnos quietos muriendo.
        companion.climbTo = Date.now() + 2500
        const mRid = findMasterRuntimeId()
        const mP = mRid ? companion.positions.get(mRid) : null
        const bp = companion.botPos
        const dir = mP ? Math.atan2(mP.x - bp.x, mP.z - bp.z) : Math.random() * Math.PI * 2
        moveBotTo(bp.x + Math.sin(dir) * 2.5, bp.y + 1, bp.z + Math.cos(dir) * 2.5, dir * 180 / Math.PI)
        console.log('[bot] recibo dano (sufocacion?): salto hacia ' + (mP ? 'el amo' : 'un lado') + ' para salir de la pared')
      }
    }
    if (!companion.autoEscape || state.status !== 'joined') return
    const threshold = companion.escapeHp * 2 // 1 corazon = 2 HP
    if (hp.current > threshold + 4) companion.escaped = false
    if (hp.current > 0 && hp.current <= threshold) triggerEscape()
  })
  c.on('join', () => {
    try { companion.botRuntimeId = c.entityId } catch (e) { companion.botRuntimeId = null }
    companion.players.clear()
    companion.positions.clear()
    companion.entities.clear()
    companion.botPos = null
    companion.loggedMaster = false
    connectRetries = 0
    state.status = 'joined'
    state.server = host + ':' + port
    console.log('[bot] Unido al servidor ' + host + ':' + port)
    botOnline.add(account)
    autoRejoins = 0
    let didPostSpawn = false
    const postSpawn = () => {
      if (didPostSpawn || c._closed) return
      didPostSpawn = true
      setTimeout(() => {
        if (c._closed) return
        if (state.phase === 'dest') {
          const player = state.teleportPlayer
          if (player) {
            const command = buildTeleportCommand(player)
            state.status = 'teleporting'
            state.lastAction = command
            sendCommand(c, command)
          }
          state.phase = 'done'
        }
        maybeSendTransfer()
      }, 800)
    }
    c.once('spawn', postSpawn)
    setTimeout(postSpawn, 5000) // fallback si el servidor no envia 'spawn'
  })
  c.on('kick', (p) => {
    console.log('[bot] kicked: ' + JSON.stringify(p))
    const reason = String(p && p.message ? p.message : '')
    if (reason.includes('movement cheats') || reason.includes('malformed')) {
      companion.moveKickCount = (companion.moveKickCount || 0) + 1
      if (companion.walkTarget != null) {
        // Antes esto apagaba el caminar PARA SIEMPRE y el bot quedaba estatua
        // (solo /tpa) sin poder seguir al amo. Ahora lo pausamos 25s y
        // reintentamos mas suave; a los 3 kicks seguidos si lo apagamos.
        companion.walkSuspendedUntil = Date.now() + 25000
        companion.walkTarget = null
        console.log('[bot] anticheat rechazo caminar; pauso el caminar 25s (kick ' + companion.moveKickCount + ')')
      } else {
        companion.authInputOn = false
        companion.authInputSuspendUntil = Date.now() + 25000
        console.log('[auth-input] desactivado 25s por el anticheat (kick ' + companion.moveKickCount + ')')
      }
      if (companion.moveKickCount >= 3) {
        companion.walkEnabled = false
        console.log('[bot] 3 kicks de movimiento seguidos: caminar apagado')
      }
    }
    setStatus('error', 'Kicked: ' + (reason || 'unknown'))
    scheduleRejoin(20000)
  })
  c.on('transfer', (p) => {
    if (!p) return
    state.transferDestination = { host: String(p.server_address || ''), port: Number(p.port) || 19132 }
    console.log('[bot] Paquete de transferencia -> ' + state.transferDestination.host + ':' + state.transferDestination.port)
  })
  c.on('close', () => {
    console.log('[bot] conexion cerrada')
    botOnline.delete(account)
    if (c._authTimer) clearInterval(c._authTimer)
    if (state.phase === 'source' && state.transferSent) {
      state.transferSent = false
      // Solo nos reconectamos si el servidor envio una IP real en el paquete 'transfer'.
      // LifeBoat cambia de mundo en la MISMA conexion, así que ahí no hay que recargar.
      if (state.transferDestination && state.transferDestination.host) {
        const dest = state.transferDestination
        state.phase = 'dest'
        setStatus('connecting', 'Transfiriendo a ' + dest.host + ':' + dest.port + ' ...')
        openClient(dest.host, dest.port)
      } else {
        setStatus('offline', 'Conexion cerrada tras /transfer')
        state.phase = 'idle'
        client = null
        scheduleRejoin(10000)
      }
    }
  })
  c.on('error', (e) => {
    console.log('[bot] error: ' + e)
    const msg = String(e && e.message ? e.message : e)
    if ((msg.includes('timed out') || msg.includes('timeout')) && connectRetries < 3) {
      connectRetries++
      console.log('[bot] reintentando conexion (' + connectRetries + '/3) en 4s...')
      setStatus('connecting', 'Reintentando conexion (' + connectRetries + '/3)')
      setTimeout(() => {
        if (!client || client._closed) openClient(host, port)
      }, 4000)
      return
    }
    setStatus('error', 'Error: ' + e)
  })

  return c
}

function maybeSendTransfer () {
  if (state.phase !== 'source') return
  if (state.status !== 'joined') return
  if (state.transferSent) return
  const target = state.transferTarget || DEFAULT_TRANSFER_TARGET
  state.transferSent = true
  setStatus('transferring', '/transfer ' + target)
  sendCommand(client, '/transfer ' + target)
  // Disparamos el /tpa aunque la transferencia no llegue a completarse.
  const master = companion.master || state.teleportPlayer
  setTimeout(() => {
    if (!client || client._closed) return
    // LifeBoat cambia de mundo en la misma conexión: reactivamos los loops aquí.
    if (state.phase === 'source') state.phase = 'dest'
    state.status = 'joined'
    companion.attackTarget = null
    console.log('[bot] Mundo destino listo, activando companero')
    const m = companion.master || state.teleportPlayer || master
    if (m) tpa(m)
  }, 4000)
}

function scheduleRejoin (delayMs) {
  if (autoRejoinTimer) return
  if (autoRejoins >= 6) {
    console.log('[' + account + '] demasiados reintentos automaticos, espero comando manual del panel')
    return
  }
  autoRejoinTimer = setTimeout(() => {
    autoRejoinTimer = null
    if (client && !client._closed) return
    autoRejoins++
    console.log('[' + account + '] reconectando solo (intento ' + autoRejoins + '/6)...')
    start({ source: state.lastSource })
  }, delayMs || 20000)
}

function start ({ source, target, player } = {}) {
  if (client && !client._closed) return
  if (state.status === 'connecting' || state.status === 'joined') return
  const src = (source && source.host) ? source : { host: SOURCE_HOST, port: SOURCE_PORT }
  state.lastSource = src
  state.transferDestination = null
  if (target) state.transferTarget = target
  if (player) {
    state.teleportPlayer = player
    companion.master = String(player).trim()
  }
  state.phase = 'source'
  state.transferSent = false
  // Al arrancar con un amo, el bot sigue y ataca por defecto (sin tocar el panel).
  if (player) {
    companion.follow = true
    companion.attack = true
    companion.autoTpa = true
  }
  // Estado de caminar limpio en cada arranque (un kick viejo no lo deja congelado).
  companion.walkEnabled = true
  companion.walkSuspendedUntil = 0
  companion.walkCorrections = []
  companion.orbitBlocked = false
  companion.orbitBlockCount = 0
  companion.chaseStallSince = 0
  companion.chaseLastPos = null
  saveConfig()
  setStatus('connecting', 'Conectando a ' + src.host + ':' + src.port + ' ...')
  openClient(src.host, src.port)
}

function transfer (server) {
  if (!server) return false
  state.transferTarget = server
  saveConfig()
  if (state.status === 'joined') {
    state.transferSent = true
    setStatus('transferring', '/transfer ' + server)
    sendCommand(client, '/transfer ' + server)
  }
  return true
}

function tpa (player) {
  const target = player || companion.master || state.teleportPlayer
  if (!target) { setStatus('error', 'Sin jugador para el teletransporte'); return false }
  state.teleportPlayer = target
  saveConfig()
  if (!client) { setStatus('error', 'No esta conectado al servidor'); return false }
  if (Date.now() - companion.lastTpa < 10000) return { ok: true, skipped: true }
  companion.lastTpa = Date.now()
  const command = buildTeleportCommand(target)
  state.status = 'teleporting'
  state.lastAction = command
  sendCommand(client, command)
  return true
}

function stop () {
  try { if (client) client.close() } catch (e) { console.log('[bot] error al cerrar: ' + e) }
  client = null
  botOnline.delete(account)
  state.status = 'offline'
  state.server = null
  state.phase = 'idle'
  state.transferSent = false
  state.transferDestination = null
}

function triggerEscape () {
  if (!client || state.status !== 'joined' || companion.escaped) return
  companion.escaped = true
  // 1) Teletransporte de salida (/hub) y 2) hook de vuelo por movimientos.
  console.log('[companion] PERRITO HERIDO (' + companion.botHealth + ' HP) -> /hub (sin vuelo, anti-cheat)')
  if (companion.escapeCommand) sendCommand(client, companion.escapeCommand)
  if (companion.flyCommand) setTimeout(() => {
    if (client && state.status === 'joined') sendCommand(client, companion.flyCommand)
  }, 150)
  state.lastAction = 'ESCAPE perrito herido: ' + (companion.escapeCommand || 'hub')
  setTimeout(() => { companion.escaped = false }, 15000)
}

// Vuelo falso: envía paquetes de movimiento ascendente para simular que vuela,
// sin depender de comandos /fly que este servidor no tiene.
function flyTick () {
  // Desactivado: el anti-cheat del servidor detecta el vuelo por paquetes.
  return
}

function findMasterRuntimeId () {
  if (!companion.master) return null
  const want = String(companion.master).toLowerCase()
  let withPos = null
  let bestAt = -1
  let any = null
  for (const [rid, name] of companion.players) {
    if (!name || String(name).toLowerCase() !== want) continue
    any = rid // ultimo visto (por si aun no tenemos su posicion)
    if (!companion.positions.has(rid)) continue
    const at = companion.posAt ? (companion.posAt.get(rid) || 0) : 0
    if (at >= bestAt) { bestAt = at; withPos = rid }
  }
  // CRITICO: devolver el rid que SI tiene posicion. Tras un /tpa el rid del amo
  // cambia y el viejo queda en el mapa sin posicion: si devolviamos ese, el bot
  // creia que el amo no estaba y se quedaba QUIETO mandando /tpa en bucle.
  return withPos || any
}

// Movimiento "normal": reportamos la posición actual que nos dio el servidor y
// solo enviamos la dirección (input), como hace un cliente real de Bedrock.
function sendMovement (target, yaw) {
  if (!client || companion.botRuntimeId == null || !companion.botPos) return false
  companion.tick += 1n
  const cur = companion.botPos
  const dx = target.x - cur.x
  const dz = target.z - cur.z
  const len = Math.hypot(dx, dz)
  const mx = len > 0.001 ? dx / len : 0
  const mz = len > 0.001 ? dz / len : 0
  const input = []
  if (mx > 0.2) input.push('right')
  else if (mx < -0.2) input.push('left')
  if (mz > 0.2) input.push('up')
  else if (mz < -0.2) input.push('down')
  try {
    client.queue('player_auth_input', {
      pitch: 0,
      yaw: yaw || 0,
      position: { x: cur.x, y: companion.serverY != null ? companion.serverY : cur.y, z: cur.z },
      move_vector: { x: mx, y: mz },
      head_yaw: yaw || 0,
      input_data: input,
      input_mode: 'mouse',
      play_mode: 'normal',
      interaction_model: 'crosshair',
      interact_rotation: { x: 0, y: 0 },
      tick: companion.tick,
      delta: { x: 0, y: 0, z: 0 },
      analogue_move_vector: { x: 0, y: 0 },
      camera_orientation: { x: 0, y: 0, z: 1 },
      raw_move_vector: { x: mx, y: mz }
    })
    return true
  } catch (e) {
    console.log('[companion] error de movimiento: ' + e)
    return false
  }
}

function moveBotTo (x, y, z, yaw) {
  // El intervalo de player_auth_input hace los pasos; aqui solo fijamos destino.
  if (companion.walkEnabled === false) return false
  // Pausa por anticheat: no re-fijamos destino hasta que expire.
  if (Date.now() < (companion.walkSuspendedUntil || 0)) return false
  companion.walkTarget = { x, y, z }
  if (typeof yaw === 'number') companion.botYaw = yaw
  return true
}

function followTick () {
  if (!client || !['joined', 'teleporting', 'transferring'].includes(state.status) || !companion.follow) return
  if (companion.attack && companion.attackTarget) return // el circleTick tiene prioridad

  // Auto-restauro: si el master se perdio de la config (pasa al reconectar),
  // lo volvemos a poner desde el ultimo /start y reactivamos seguir+atacar.
  if (!companion.master && state.teleportPlayer) {
    companion.master = state.teleportPlayer
    companion.follow = true
    companion.attack = true
    companion.autoTpa = true
    console.log('[bot] master restaurado desde teleportPlayer: ' + companion.master)
  }

  const rid = findMasterRuntimeId()
  const masterPos = rid ? companion.positions.get(rid) : null
  if (rid && !companion.loggedMaster) {
    companion.loggedMaster = true
    console.log('[bot] amo detectado, runtimeId=' + rid)
  }
  if (!rid || !masterPos) {
    // Lo vemos en la lista pero no sabemos dónde está => tampoco podemos seguirlo.
    // El auto-tpa SOLO en el mundo destino (en el lobby Jamstos no esta y
    // gastariamos el cooldown del /tpa para nada).
    if (companion.autoTpa && companion.master && state.phase === 'dest') {
      companion.missingTicks++
      if (companion.missingTicks >= 12 && Date.now() - companion.lastAutoTpa > 16000) {
        companion.lastAutoTpa = Date.now()
        companion.missingTicks = 0
        tpa(companion.master)
        state.lastAction = '/tpa automatico: sin posicion de ' + companion.master
      }
    } else {
      companion.missingTicks = 0
    }
    if (companion.wander) {
      const p = companion.botPos
      if (p) {
        const a = Math.random() * Math.PI * 2
        moveBotTo(p.x + Math.cos(a) * 0.3, p.y, p.z + Math.sin(a) * 0.3, a * 180 / Math.PI)
      }
    }
    return
  }
  companion.missingTicks = 0

  const target = masterPos
  if (!target || !companion.botPos) return

  const dx = target.x - companion.botPos.x
  const dz = target.z - companion.botPos.z
  const dy = target.y - companion.botPos.y
  const dist = Math.hypot(dx, dz)

  // La Y del servidor NO expira: es la ultima que nos confirmo y mientras
  // caminamos el server la corrige. El gate de 8s congelaba el bot cuando
  // estaba quieto (sin correcciones, serverYAt envejecia y caminar moria).
  if (companion.serverY == null) return

  // Si la ultima posicion conocida del amo tiene mas de 5s, la perdimos de
  // vista (se alejo fuera del stream): /tpa para volver a su lado.
  const masterAt = companion.posAt ? companion.posAt.get(String(rid)) : Date.now()
  if (!masterAt || Date.now() - masterAt > 5000) {
    if (companion.autoTpa && companion.master && state.phase === 'dest' && Date.now() - companion.lastAutoTpa > 16000) {
      companion.lastAutoTpa = Date.now()
      tpa(companion.master)
      state.lastAction = '/tpa automatico: perdi la posicion de ' + companion.master
    }
    return
  }

  // FORMACION EN U detras del amo: cada bot conectado toma un slot (orden por
  // cuenta). Fijamos el DESTINO COMPLETO (no un pasito): el walker interno
  // camina 0.2/tick o esprinta si queda lejos, asi no se despegan de ti.
  if (companion.followFormation !== false) {
    const accounts = Array.from(botOnline).sort()
    const idx = Math.max(0, accounts.indexOf(account))
    const slot = U_SLOTS[idx % U_SLOTS.length]
    let yawRad
    const masterYaw = companion.rotations.get(String(rid))
    if (typeof masterYaw === 'number') {
      yawRad = masterYaw * Math.PI / 180
    } else {
      // Sin yaw del amo: formamos la U mirando hacia donde esta el bot.
      yawRad = Math.atan2(companion.botPos.x - target.x, companion.botPos.z - target.z)
    }
    const fx = Math.sin(yawRad)
    const fz = Math.cos(yawRad)
    const rx = fz // vector derecha del amo
    const rz = -fx
    const tx = target.x - fx * slot.b + rx * slot.s
    const tz = target.z - fz * slot.b + rz * slot.s
    const tdist = Math.hypot(tx - companion.botPos.x, tz - companion.botPos.z)
    // Si el amo esta MUY por encima (volando o en torre): no se puede subir
    // volando, asi que caminamos a quedarnos debajo de el y de ahi vamos a
    // pelear con lo que este cerca (el targeting usa el suelo, no su altura).
    const ty = (target.y - companion.botPos.y) > 3 ? companion.botPos.y : target.y
    // OJO: la formacion solo miraba X/Z. Si el amo esta 1 bloque arriba, el bot
    // ya se creia "en su puesto" (tdist~0), ponia walkTarget=null y NO SALTABA
    // nunca: se quedaba plantado en el hueco. Ahora la altura tambien cuenta.
    const gapY = Math.abs((ty != null ? ty : companion.botPos.y) - companion.botPos.y)
    // MODO REAL: si estamos lejos del amo (>8 bloques) vamos DIRECTO a el
    // como un jugador que te alcanza; la formacion U solo aplica ya cerca.
    if (dist > 8) {
      moveBotTo(target.x, ty, target.z, Math.atan2(dx, dz) * 180 / Math.PI)
      state.lastAction = 'Alcanzando a ' + companion.master + ' (' + dist.toFixed(1) + ' bloques, ' + (dist > 25 ? 'sprint' : 'caminando') + ')'
      return
    }
    if (tdist > 0.8 || gapY > 0.6) {
      moveBotTo(tx, ty, tz, Math.atan2(tx - companion.botPos.x, tz - companion.botPos.z) * 180 / Math.PI)
      state.lastAction = (gapY > 0.6 && tdist <= 0.8 ? 'Subiendo al nivel de ' + companion.master + ' (+/-' + gapY.toFixed(1) + 'b)' : 'Formacion U (' + (idx + 1) + '/' + Math.max(accounts.length, 1) + ') detras de ' + companion.master) +
        (tdist > 4 ? ' [sprint ' + tdist.toFixed(1) + 'b]' : '')
    } else {
      companion.walkTarget = null // En su puesto de la U y misma altura: quieto.
      state.lastAction = 'En formacion U (' + (idx + 1) + ') detras de ' + companion.master
    }
    return
  }

  const gapY2 = Math.abs(target.y - companion.botPos.y)
  if (dist <= companion.keepDistance && gapY2 <= 0.6) return
  moveBotTo(target.x, target.y, target.z, Math.atan2(dx, dz) * 180 / Math.PI)
  state.lastAction = 'Caminando hacia ' + companion.master + ' (' + dist.toFixed(1) + ' bloques)'
}

function isExcluded (name) {
  if (!name) return false
  const n = String(name).toLowerCase()
  return (companion.exclude || []).some(x => String(x).trim() && String(x).trim().toLowerCase() === n)
}

// NUNCA atacar al amo: se compara por NOMBRE (no por rid), porque el rid del
// servidor cambia al reconectar y por eso los bots llegaron a ciclar al propio
// Jamstos en circulo.
function isMaster (name) {
  if (!name || !companion.master) return false
  return String(name).trim().toLowerCase() === String(companion.master).trim().toLowerCase()
}

// Los bots propios (bot1..bot5) nunca son objetivo de ataque.
function isFellowBot (name) {
  if (!name) return false
  const n = String(name).toLowerCase()
  for (const tag of botRegistry.values()) {
    if (String(tag).toLowerCase() === n) return true
  }
  return false
}

// Caminar permitido: apagado por kick del anticheat o por suspension temporal
// (muchas correcciones del servidor).
function walkAllowed () {
  return companion.walkEnabled !== false && Date.now() > (companion.walkSuspendedUntil || 0)
}

// Auto-armadura: revisa el inventario y equipa casco/pechera/leggins/botas.
const ARMOR_PIECE = [
  ['helmet', 0], ['turtle_shell', 0],
  ['chestplate', 1],
  ['leggings', 2],
  ['boots', 3]
]
function autoArmorTick () {
  if (!client || !['joined', 'teleporting'].includes(state.status) || !companion.botRuntimeId) return
  if (!companion.autoArmor) return
  for (const [slot, item] of companion.inventory) {
    if (slot > 35 || !item || !item.name) continue
    const n = String(item.name).toLowerCase()
    let piece = -1
    for (const [key, idx] of ARMOR_PIECE) {
      if (n.includes(key)) { piece = idx; break }
    }
    if (piece < 0) continue
    if (companion.equippedArmor && companion.equippedArmor[piece] === item.name) continue
    try {
      client.queue('mob_equipment', {
        runtime_entity_id: BigInt(companion.botRuntimeId),
        slot: piece, // ventana ARMOR: 0 cabeza, 1 pecho, 2 piernas, 3 pies
        selected_slot: slot,
        window_id: 120 // ventana de armadura
      })
      companion.equippedArmor = companion.equippedArmor || {}
      companion.equippedArmor[piece] = item.name
      console.log('[bot] auto-armadura equipada: ' + item.name + ' (pieza ' + piece + ')')
    } catch (e) { console.log('[bot] error equipando armadura: ' + e.message) }
  }
}

// Auto-espada: al atacar, agarra la espada de la hotbar (o hacha si no hay).
function autoSelectWeapon () {
  if (!client || !companion.botRuntimeId) return
  if (companion.weaponSlot != null) {
    const held = companion.inventory.get(companion.weaponSlot)
    if (held && String(held.name || '').toLowerCase().includes('sword')) return
  }
  let best = null
  for (let i = 0; i <= 8; i++) {
    const it = companion.inventory.get(i)
    if (!it || !it.name) continue
    const n = String(it.name).toLowerCase()
    if (n.includes('sword')) { best = i; break }
    if (best == null && n.includes('axe')) best = i
  }
  if (best == null) return
  companion.weaponSlot = best
  try {
    client.queue('mob_equipment', {
      runtime_entity_id: BigInt(companion.botRuntimeId),
      slot: best,
      selected_slot: best,
      window_id: 0 // hotbar/inventario
    })
    console.log('[bot] arma en mano: ' + companion.inventory.get(best).name + ' (slot ' + best + ')')
  } catch (e) { console.log('[bot] error cambiando arma: ' + e.message) }
}

// Entrega de items al amo: el bot se le acerca y SUELTA los stacks a sus pies
// (no hay "trade" directo sin abrir un cofre, asi que se sueltan como un
// jugador real: item_release desde la hotbar). Los stacks de la mochila se
// pasan primero a un hueco libre de la hotbar.
const KEEP_FOR_COMBAT = ['sword', 'pickaxe', 'axe', 'shovel', 'hoe', 'helmet', 'chestplate', 'leggings', 'boots', 'shield', 'bow', 'crossbow', 'arrow', 'totem', 'trident', 'fishing_rod', 'flint_and_steel', 'shears']

function emptyItemStack () {
  return { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0 }
}

function dropStackFromSlot (slot, item) {
  client.queue('inventory_transaction', {
    transaction: {
      legacy: { legacy_request_id: 0 },
      transaction_type: 'item_release',
      actions: [{
        source_type: 'container',
        window_id: 0,
        flags: null,
        slot: slot,
        old_item: item,
        new_item: emptyItemStack()
      }],
      transaction_data: {
        action_type: 'release',
        hotbar_slot: slot,
        held_item: item
      }
    }
  })
}

function giveItemsToMaster (opts = {}) {
  if (!client || !['joined', 'teleporting', 'transferring'].includes(state.status) || !companion.botRuntimeId) {
    return { ok: false, error: 'El bot no esta conectado' }
  }
  const master = companion.master || state.teleportPlayer
  if (!master) return { ok: false, error: 'Falta el nombre del amo/jugador' }
  const only = opts.item ? String(opts.item).toLowerCase().trim() : null
  const dropAll = !!opts.all
  const picks = []
  for (let slot = 0; slot < 36; slot++) {
    const it = companion.inventory.get(slot)
    if (!it || !it.name || !it.count) continue
    const n = String(it.name).toLowerCase()
    if (only) {
      if (!n.includes(only)) continue
    } else if (!dropAll && KEEP_FOR_COMBAT.some(k => n.includes(k))) {
      continue // no soltar armas/herramientas/armadura
    }
    picks.push({ slot, item: it })
  }
  if (!picks.length) return { ok: false, error: only ? 'No tengo "' + only + '" en el inventario' : 'No hay nada para entregar' }

  // Acercarse al amo antes de soltar (si ya esta cerca, suelta de una).
  const startedAt = Date.now()
  let dropping = false
  const approach = () => {
    if (!client || state.status !== 'joined') return
    const mrid = findMasterRuntimeId()
    const mp = mrid ? companion.positions.get(mrid) : null
    if (!mp) {
      state.lastAction = 'No veo a ' + master + ': no suelto nada'
      return
    }
    const bp = companion.botPos || mp
    const dist = Math.hypot(mp.x - bp.x, mp.y - bp.y, mp.z - bp.z)
    if (dist > 3 && Date.now() - startedAt < 12000 && !dropping) {
      moveBotTo(mp.x, mp.y, mp.z, Math.atan2(mp.x - bp.x, mp.z - bp.z) * 180 / Math.PI)
      state.lastAction = 'Acercandome a ' + master + ' para entregar (' + dist.toFixed(1) + 'b)'
      setTimeout(approach, 350)
      return
    }
    if (dropping) return
    dropping = true
    companion.walkTarget = null
    let i = 0
    let dropped = 0
    // Para soltar un stack hay que tenerlo SELECCIONADO en la hotbar (asi lo
    // hace el cliente real: selecciona el slot y manda item_release).
    const dropSlot = (slot, item, done) => {
      try {
        client.queue('mob_equipment', {
          runtime_entity_id: BigInt(companion.botRuntimeId),
          slot: slot,
          selected_slot: slot,
          window_id: 0
        })
        companion.selectedSlot = slot
      } catch (e) { console.log('[bot] error seleccionando slot: ' + e.message) }
      setTimeout(() => {
        try { dropStackFromSlot(slot, item) } catch (e) { console.log('[bot] error soltando: ' + e.message) }
        companion.inventory.set(slot, emptyItemStack())
        if (companion.weaponSlot === slot) companion.weaponSlot = null
        dropped++
        setTimeout(done, 160)
      }, 120)
    }
    const next = () => {
      if (!client || state.status !== 'joined' || i >= picks.length) {
        if (dropped > 0) {
          state.lastAction = 'Entregue ' + dropped + ' stack(s) a ' + master
          console.log('[bot] entrega completada: ' + dropped + ' stack(s) a ' + master)
        }
        return
      }
      const p = picks[i++]
      try {
        // Fuera de la hotbar (9..35): primero mover a un hueco libre 0..8.
        if (p.slot > 8) {
          const free = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(s => {
            const x = companion.inventory.get(s)
            return !x || !x.name || !x.count
          })
          if (free == null) {
            state.lastAction = 'Hotbar llena: no pude mover ' + (p.item.name || 'item')
            setTimeout(next, 80)
            return
          }
          const empty = companion.inventory.get(free) || emptyItemStack()
          client.queue('inventory_transaction', {
            transaction: {
              legacy: { legacy_request_id: 0 },
              transaction_type: 'normal',
              actions: [
                { source_type: 'container', window_id: 0, flags: null, slot: p.slot, old_item: p.item, new_item: emptyItemStack() },
                { source_type: 'container', window_id: 0, flags: null, slot: free, old_item: empty, new_item: p.item }
              ]
            }
          })
          companion.inventory.set(p.slot, emptyItemStack())
          companion.inventory.set(free, p.item)
          setTimeout(() => dropSlot(free, p.item, next), 220)
          return
        }
        dropSlot(p.slot, p.item, next)
      } catch (e) {
        console.log('[bot] error entregando item: ' + e.message)
        setTimeout(next, 120)
      }
    }
    console.log('[bot] entregando ' + picks.length + ' stack(s) a ' + master)
    next()
  }
  setTimeout(approach, 60)
  return { ok: true, items: picks.length, master, note: 'El bot se acerca y suelta los items a tus pies' }
}

// Devuelve el objetivo actual (o busca uno nuevo si el anterior murió).
function pickAttackTarget (pos) {
  const masterRid = findMasterRuntimeId()
  const botRid = companion.botRuntimeId != null ? String(companion.botRuntimeId) : null
  const masterPos = masterRid ? companion.positions.get(masterRid) : null
  // REGLA DE ESCOLTA: SOLO se ataca si el amo esta cerca (<=20 bloques) y su
  // posicion es fresca (<5s). Sin amo cerca NO hay escolta: el bot deja de
  // pelear y vuelve a seguirlo (antes se quedaba atacando cosas lejanas y
  // abandonaba el seguimiento).
  const masterAt = masterRid && companion.posAt ? (companion.posAt.get(String(masterRid)) || 0) : 0
  const masterFresh = masterRid && masterPos && masterAt && (Date.now() - masterAt < 5000)
  if (masterFresh && masterPos && pos) {
    // Si el amo esta volando por encima, medimos horizontal (su X/Z), no altura.
    const nearD = (masterPos.y - pos.y) > 3
      ? Math.hypot(masterPos.x - pos.x, masterPos.z - pos.z)
      : Math.hypot(masterPos.x - pos.x, masterPos.y - pos.y, masterPos.z - pos.z)
    if (nearD > 20) {
      if (companion.attackTarget) {
        console.log('[bot] amo lejos (' + nearD.toFixed(1) + 'b): suelto el objetivo y vuelvo a seguirlo')
        companion.attackTarget = null
      }
      return null
    }
  } else {
    // No sabemos donde esta el amo: nada de atacar.
    if (companion.attackTarget) companion.attackTarget = null
    return null
  }
  const current = companion.attackTarget ? (companion.entities.get(companion.attackTarget) || companion.positions.get(companion.attackTarget)) : null
  if (current) {
    const cp = current.position || current
    // Conservar el objetivo solo si sigue PEGADO al amo (no si el bot se alejo
    // persiguiendolo): si el bot sale >16 del amo, suelta y vuelve.
    const dMaster = masterPos ? Math.hypot(cp.x - masterPos.x, cp.y - masterPos.y, cp.z - masterPos.z) : 999
    const dBot = Math.hypot(cp.x - pos.x, cp.y - pos.y, cp.z - pos.z)
    const passive = ['sheep', 'chicken', 'cow', 'pig', 'rabbit', 'horse', 'donkey', 'llama', 'goat'].some(a => String(current.tipo || '').includes(a))
    const currentName = companion.players.get(companion.attackTarget)
    if (!passive && dMaster <= companion.attackRadius + 5 && dBot <= 16 && !isExcluded(currentName) && !isFellowBot(currentName) && !isMaster(currentName)) return { rid: companion.attackTarget, info: { position: cp, tipo: current.tipo || 'objetivo' } }
  }

  const candidates = []
  // Mobs
  for (const [rid, info] of companion.entities) {
    if (info.position) candidates.push({ rid, info })
  }
  // Otros jugadores (excluyendo al amo y al propio bot)
  for (const [rid, name] of companion.players) {
    if (rid === botRid) continue
    if (masterRid && rid === masterRid) continue
    const p = companion.positions.get(rid)
    if (p) candidates.push({ rid, info: { position: p, tipo: 'jugador ' + name } })
  }

  // Posiciones que llegan por move_entity_delta (incluye entidades que el server
  // ya no anuncia con add_entity tras el cambio de mundo).
  for (const [rid, p] of companion.positions) {
    if (companion.players.has(rid)) continue
    if (botRid && rid === botRid) continue
    if (companion.entities.has(rid)) continue
    candidates.push({ rid, info: { position: p, tipo: 'entidad cercana' } })
  }

  const PASSIVE = ['sheep', 'chicken', 'cow', 'pig', 'rabbit', 'horse', 'donkey', 'llama', 'goat', 'cat', 'wolf', 'parrot', 'villager', 'bat', 'fish', 'squid', 'dolphin', 'turtle', 'bee', 'axolotl']
  const HOSTILE = ['zombie', 'creeper', 'skeleton', 'spider', 'witch', 'enderman', 'drowned', 'husk', 'stray', 'phantom', 'pillager', 'vindicator', 'ravager', 'slime', 'magma_cube', 'blaze', 'cave_spider', 'zombie_villager', 'piglin', 'warden', 'bogged', 'breeze', 'silverfish', 'guardian', 'hoglin', 'shulker']
  // Buscamos alrededor del AMO (defenderte a ti), no alrededor del bot. Si no
  // sabemos donde estas, solo pelea lo que tenga a menos de 8 bloques.
  // WClient-style: solo cosas PEGADAS al amo (radio corto) — perseguir cosas
  // lejanas hacia que el bot se pierda detras de un zombi en otra direccion.
  let center = masterPos || pos
  if (masterPos && pos && (masterPos.y - pos.y) > 3) center = { x: masterPos.x, y: pos.y, z: masterPos.z }
  let searchR = companion.walkEnabled === false ? companion.attackRadius : companion.attackRadius + 3
  if (!masterPos) searchR = Math.min(searchR, 8)
  let best = null
  let bestScore = Infinity
  for (const c of candidates) {
    if (masterRid && c.rid === masterRid) continue
    if (botRid && c.rid === botRid) continue
    if (companion.players.has(c.rid)) {
      const name = companion.players.get(c.rid)
      if (isExcluded(name) || isFellowBot(name) || isMaster(name)) continue
    }
    const p = c.info.position || c.info
    const d = Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z)
    if (d > searchR) continue
    const tipo = String(c.info.tipo || '')
    // Prioridad: 1) jugadores enemigos 2) mobs hostiles 3) pasivos (ultimo recurso).
    let tier = 1000
    if (companion.players.has(c.rid)) tier = -500
    else if (HOSTILE.some(a => tipo.includes(a))) tier = 0
    else if (!PASSIVE.some(a => tipo.includes(a))) tier = 0 // entidad desconocida: asumir hostil
    const score = d + tier
    if (score < bestScore) { bestScore = score; best = c }
  }
  companion.attackTarget = best ? best.rid : null
  if (best && companion.orbitBlocked && best.rid !== companion.prevTarget) {
    companion.orbitBlocked = false
    companion.orbitBlockCount = 0
    companion.chaseStallSince = 0
    companion.chaseLastPos = null
  }
  companion.prevTarget = best ? best.rid : null
  return best
}

function sendAttackHit (target, pos) {
  // Ultima defensa: si el rid del objetivo es de un jugador llamado amo/bot/
  // excluido (o no se puede identificar al amo), NUNCA golpear.
  const targetName = companion.players.get(target.rid)
  if (isMaster(targetName) || isFellowBot(targetName) || isExcluded(targetName)) {
    companion.attackTarget = null
    return
  }
  if (!findMasterRuntimeId()) return // sin amo identificado: no se golpea nada
  // Candado final: SOLO pelear si el amo esta presente (visto hace <5s) y a
  // menos de 20 bloques. Sin el, el bot no ataca nada.
  {
    const mridChk = findMasterRuntimeId()
    const mpChk = mridChk ? companion.positions.get(mridChk) : null
    const mAtChk = mridChk && companion.posAt ? (companion.posAt.get(String(mridChk)) || 0) : 0
    if (!mpChk || !mAtChk || Date.now() - mAtChk > 5000) return
    if (Math.hypot(mpChk.x - pos.x, mpChk.y - pos.y, mpChk.z - pos.z) > 20) return
  }
  const emptyItem = { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0 }
  const slot = companion.weaponSlot != null ? companion.weaponSlot : (companion.selectedSlot || 0)
  const held = companion.inventory.get(slot) || emptyItem
  const tp = target.info.position || target.info

  // Igual que WClient: swing() = AnimatePacket + LevelSoundEvent (ATTACK_NODAMAGE).
  client.queue('animate', {
    action_id: 'swing_arm',
    runtime_entity_id: BigInt(companion.botRuntimeId),
    data: 0,
    has_swing_source: false,
    hand: 0
  })
  client.queue('level_sound_event', {
    sound_id: 'attack.nodamage',
    position: { x: pos.x, y: pos.y, z: pos.z },
    extra_data: -1,
    entity_type: 'minecraft:player',
    is_baby_mob: false,
    is_global: false,
    entity_unique_id: BigInt(companion.botRuntimeId),
    fire_at_position: { x: 0, y: 0, z: 0 }
  })

  // Luego la transacción de ataque (clickPosition en cero, como WClient).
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
        player_pos: { x: pos.x, y: pos.y, z: pos.z },
        click_pos: { x: 0, y: 0, z: 0 }
      }
    }
  })
}

function attackTick () {
  if (companion.attackPausedUntil && Date.now() < companion.attackPausedUntil) return
  if (companion.attackPausedUntil && Date.now() >= companion.attackPausedUntil) companion.attackPausedUntil = 0
  // Guardia: si el objetivo actual es el amo, otro bot o excluido, soltarlo YA.
  if (companion.attackTarget) {
    const tn = companion.players.get(companion.attackTarget)
    if (isMaster(tn) || isFellowBot(tn) || isExcluded(tn)) {
      companion.attackTarget = null
    }
  }
  if (!client || !['joined', 'teleporting', 'transferring'].includes(state.status) || !companion.attack || !companion.master) return
  const pos = companion.botPos
  if (!pos) return
  const target = pickAttackTarget(pos)
  if (!target) {
    if (companion.attackTarget) {
      // El enemigo murio, se fue o ya no se detecta: regresar con el amo.
      console.log('[bot] enemigo perdido, regresando con ' + companion.master)
      companion.attackTarget = null
      companion.walkTarget = null
    }
    return
  }

  const tp = target.info.position || target.info
  const d = Math.hypot(tp.x - pos.x, tp.y - pos.y, tp.z - pos.z)
  if (Math.abs(tp.y - pos.y) <= 3) companion.dyWaitSince = 0
  // WClient-style: si pelear este objetivo me esta ALEJANDO del amo (>14
  // bloques), aborto la pelea y vuelvo con el. Preferencia: seguir al amo.
  const mrid = findMasterRuntimeId()
  const mpos = mrid ? companion.positions.get(mrid) : null
  if (mpos) {
    const md = Math.hypot(mpos.x - pos.x, mpos.y - pos.y, mpos.z - pos.z)
    if (md > 14) {
      console.log('[bot] la pelea me alejo del amo (' + md.toFixed(1) + 'b): la suelto y vuelvo')
      companion.attackTarget = null
      companion.walkTarget = null
      return
    }
  } else {
    companion.attackTarget = null
    return
  }
  const reach = companion.orbitReach || 4.5
  const now = Date.now()
  // Alcance REAL con altura incluida: si el enemigo esta arriba (volando o
  // encima de un bloque) igual lo golpeamos mientras saltamos hacia su punto,
  // en vez de quedarnos caminando abajo sin pegarle.
  const dh = Math.hypot(tp.x - pos.x, tp.z - pos.z)
  const dyT = tp.y - pos.y
  const inReach = dh <= reach + 0.3 && dyT <= reach + 2 && dyT >= -(reach + 2)
  if (!inReach) {
    // Fuera de alcance: caminar hacia el objetivo (jugadores y hostiles primero).
    if (walkAllowed()) {
      const stop = reach - 1
      const f = d > stop ? (d - stop) / d : 0
      const wt = { x: pos.x + (tp.x - pos.x) * f, y: tp.y, z: pos.z + (tp.z - pos.z) * f }
      const dy = Math.abs(tp.y - pos.y)
      if (dy > 3) {
        // Objetivo en otra altura (arriba/abajo): avisamos una vez y esperamos
        // acercarse o que cambie de altura; la orbita se reactiva al alinearse.
        if (companion.lastDyWarn !== target.rid) {
          companion.lastDyWarn = target.rid
          console.log('[bot] objetivo en otra altura (dy=' + dy.toFixed(1) + '): caminando hacia el, subiendo bloques')
        }
        // No esperamos parados: CAMINAMOS hacia el enemigo; el walker salta
        // los bloques para subir/bajar hasta su nivel (anti-asfixia ademas
        // nos saca de paredes mientras avanzamos).
        moveBotTo(tp.x, tp.y, tp.z, Math.atan2(tp.x - pos.x, tp.z - pos.z) * 180 / Math.PI)
        // Esperar max 10s: si el objetivo no se alinea en altura, soltarlo y
        // volver con el amo (antes se quedaba en espera indefinidamente).
        if (!companion.dyWaitSince) companion.dyWaitSince = Date.now()
        if (Date.now() - companion.dyWaitSince > 10000) {
          console.log('[bot] objetivo a otra altura 10s: lo suelto y vuelvo con ' + companion.master)
          companion.attackTarget = null
          companion.dyWaitSince = 0
          companion.lastDyWarn = null
          return
        }
      } else {
        // Persecucion estancada: si caminando hacia el objetivo no avanzamos
        // (pared entre medio), dejamos de empujar contra la pared para no
        // morir de sufocacion ni levantar al anticheat. Pegamos parado.
        if (companion.chaseLastPos) {
          const advanced = Math.hypot(pos.x - companion.chaseLastPos.x, pos.z - companion.chaseLastPos.z)
          if (advanced > 0.8) {
            companion.chaseStallSince = now || Date.now()
            companion.chaseLastPos = { x: pos.x, z: pos.z }
          } else if (Date.now() - (companion.chaseStallSince || 0) > 3000) {
            companion.walkTarget = null
            // Pegando parado max 8s: si en 8s no muere el objetivo ni
            // avanzamos, soltarlo y volver con el amo (antes el bot se
            // quedaba trabado en un solo punto para siempre).
            if (!companion.stallAttackSince) companion.stallAttackSince = Date.now()
            if (Date.now() - companion.stallAttackSince > 8000) {
              console.log('[bot] objetivo inalcanzable 8s: lo suelto y vuelvo con ' + companion.master)
              companion.attackTarget = null
              companion.stallAttackSince = 0
              companion.chaseStallSince = 0
              companion.lastDyWarn = null
              return
            }
            if (!companion.chaseStallWarned || companion.chaseStallWarned !== target.rid) {
              companion.chaseStallWarned = target.rid
              console.log('[bot] persecucion estancada: se deja de empujar, se pega desde aqui')
            }
            state.lastAction = 'Atacando de lejos ' + (target.info.tipo || 'enemigo') + ' (' + d.toFixed(1) + ' bloques)'
            return
          }
          companion.stallAttackSince = 0
        } else {
          companion.chaseStallSince = Date.now()
        }
        companion.chaseLastPos = { x: pos.x, z: pos.z }
        companion.walkTarget = wt
      }
      state.lastAction = 'Persiguiendo ' + (target.info.tipo || 'enemigo') + ' (' + d.toFixed(1) + ' bloques)'
    } else if (d <= companion.attackRadius + 1) {
      // Caminar suspendido (anticheat o pausa): igual pegamos si esta a tiro.
      try { sendAttackHit(target, pos) } catch (e) { console.log('[bot] error atacando: ' + e) }
      state.lastAction = 'Atacando quieto ' + (target.info.tipo || 'enemigo') + ' (' + d.toFixed(1) + ' bloques)'
    }
    return
  }
  // En rango de golpe (4.5): MODO TP-AURA estilo WClient - teleport en saltos
  // al rededor del enemigo en circulo de 3 y pegar desde cada salto.
  // Agarrar la espada si tiene una en la hotbar (pegar con espada, no con la mano).
  if (companion.useSword !== false) {
    try { autoSelectWeapon() } catch (e) { /* sin espada: pega con lo que tenga */ }
  }
  let hitPos = pos
  let orbitando = false
  // Anti-asfixia: si acabamos de recibir dano (pared/inWall) NO orbitamos en
  // el sitio: trepamos hacia el enemigo para salir de la pared primero.
  const suffocating = companion.suffocatingUntil && Date.now() < companion.suffocatingUntil
  if (companion.orbit && walkAllowed() && companion.serverY != null && !companion.orbitBlocked && dyT <= 2 && !suffocating) {
    // Salto del circulo por golpe: 0.7 rad con r=3 => ~2.1 bloques por golpe.
    // Con el ataque cada 220ms da una vuelta completa en ~9 golpes (2s): el
    // circulo es el doble de rapido que antes sin teletransportar de mas.
    // Re-centrado del circulo: si el enemigo se movio desde el ultimo salto
    // (>2 bloques), el angulo se recalcula desde donde estamos AHORA respecto
    // a su posicion VIVA (antes quedaba ciclando el circulo viejo donde lo
    // detecto primero, dejando al enemigo fuera del centro).
    const lastTp = companion._orbitCenter
    if (lastTp && Math.hypot(tp.x - lastTp.x, tp.z - lastTp.z) > 2) {
      companion.circleAngle = Math.atan2(pos.z - tp.z, pos.x - tp.x)
    }
    companion._orbitCenter = { x: tp.x, y: tp.y, z: tp.z }
    companion.circleAngle += 0.7 + Math.random() * 0.2
    const r = companion.orbitRadius || 3
    companion.circleAngle = companion.circleAngle % (Math.PI * 2)
    const nx = tp.x + Math.cos(companion.circleAngle) * r
    const nz = tp.z + Math.sin(companion.circleAngle) * r
    const ny = companion.serverY
    // NO aterrizar encima de jugadores: el empujon del teleport los mata por
    // inWall (asi murio el amo Jamstos). Si el punto de aterrizaje esta sobre
    // alguien (amo incluido), este tick pegamos parado sin saltar.
    let safeSpot = true
    for (const [prid, pp] of companion.positions) {
      if (!companion.players.has(prid)) continue // mobs: da igual empujarlos
      if (Math.hypot(pp.x - nx, pp.z - nz) < 1.2 && Math.abs(pp.y - ny) < 2) {
        safeSpot = false
        break
      }
    }
    // NO aterrizar cerca de puntos donde ya recibimos dano de sufocacion:
    // terreno aprendido en vivo (inWall). Ahi pegamos parado sin saltar.
    if (safeSpot && companion.unsafeSpots && companion.unsafeSpots.length) {
      const nowU = Date.now()
      companion.unsafeSpots = companion.unsafeSpots.filter(u => nowU - u.at < 60000)
      if (companion.unsafeSpots.some(u => Math.hypot(u.x - nx, u.z - nz) < 1.8 && Math.abs(u.y - ny) < 2)) safeSpot = false
    }
    hitPos = safeSpot ? { x: nx, y: ny, z: nz } : pos
    // Espacio cerrado: si el servidor rechaza los saltos (nos corrige al mismo
    // sitio 2s seguidos), pausamos la orbita para este objetivo.
    if (companion.orbitLastPos) {
      const realMoved = Math.hypot(pos.x - companion.orbitLastPos.x, pos.z - companion.orbitLastPos.z)
      if (realMoved > 0.5) {
        companion.orbitStuckSince = now
      } else if (now - (companion.orbitStuckSince || now) > 2000) {
        companion.orbitBlocked = true
        companion.orbitBlockedAt = now
        companion.orbitBlockCount = (companion.orbitBlockCount || 0) + 1
        console.log('[bot] espacio cerrado detectado: orbita en pausa para este objetivo')
      }
    } else {
      companion.orbitStuckSince = now
    }
    companion.orbitLastPos = { x: pos.x, z: pos.z }
    if (!companion.orbitBlocked && safeSpot) {
      // Aplicar el salto: el timer de player_auth_input reporta esta posicion.
      companion.botPos = hitPos
      companion.serverYAt = now
      companion.botYaw = Math.atan2(tp.x - nx, tp.z - nz) * 180 / Math.PI
      companion.authTeleports = Math.max((companion.authTeleports | 0), 1)
      companion.walkTarget = null
      orbitando = true
    } else {
      hitPos = pos
      companion.circleAngle -= 0.7 // punto ocupado: no avanzamos el circulo
    }
  } else if (companion.orbit && walkAllowed() && (dyT > 2 || suffocating)) {
    // ENEMIGO POR ENCIMA (volando/encima de un bloque) o ASFIXIA: subir a su
    // punto saltando y pegarle desde ahi. climbTo hace que el walker salte en
    // cada tick con la fisica real; si hay bloques debajo, los trepa.
    companion.climbTo = Date.now() + 600
    moveBotTo(tp.x, tp.y, tp.z, Math.atan2(tp.x - pos.x, tp.z - pos.z) * 180 / Math.PI)
    if (dyT > 2 && companion.lastDyWarn !== target.rid) {
      companion.lastDyWarn = target.rid
      console.log('[bot] enemigo por encima (dy=' + dyT.toFixed(1) + '): salto hacia su punto y le pego')
    }
    state.lastAction = 'Subiendo hacia ' + (target.info.tipo || 'enemigo') + ' (' + dh.toFixed(1) + 'b, dy ' + dyT.toFixed(1) + ')'
  } else if (companion.orbitBlocked && now - (companion.orbitBlockedAt || 0) > Math.min(12000 * (companion.orbitBlockCount || 1), 60000)) {
    // Reintento de orbita con backoff: 12s, 24s, 36s... max 60s. Si el bot se
    // movio de lugar (teleport del amo o cambio de zona), vuelve a girar.
    companion.orbitBlocked = false
    companion.orbitStuckSince = now
    companion.orbitLastPos = null
    console.log('[bot] reintentando orbita (intento ' + (companion.orbitBlockCount + 1) + ')')
  } else {
    companion.walkTarget = null
  }
  // Un golpe por tick de ataque, como un jugador real (WClient: 1 por click).
  try { sendAttackHit(target, hitPos) } catch (e) { console.log('[bot] error atacando: ' + e) }
  state.lastAction = 'Atacando ' + (target.info.tipo || 'enemigo') + ' (rid ' + target.rid + ')' + (orbitando ? ' [tp-aura]' : '')
}

// Los loops corren siempre, pero no hacen nada hasta que se activan desde el panel.
setInterval(followTick, 100)
setInterval(autoArmorTick, 1500)
setInterval(attackTick, 220)
setInterval(flyTick, 100)

function configureCompanion (cfg = {}) {
  if (cfg.master != null) {
    companion.master = String(cfg.master).trim()
    state.teleportPlayer = companion.master
  }
  if (cfg.teleportCommand != null && String(cfg.teleportCommand).trim()) companion.teleportCommand = String(cfg.teleportCommand).trim()
  if (cfg.follow != null) companion.follow = !!cfg.follow
  if (cfg.wander != null) companion.wander = !!cfg.wander
  if (cfg.attack != null) companion.attack = !!cfg.attack
  if (cfg.keepDistance != null) companion.keepDistance = Math.max(1, parseInt(cfg.keepDistance, 10) || 3)
  if (cfg.attackRadius != null) companion.attackRadius = Math.max(1, Math.min(64, parseInt(cfg.attackRadius, 10) || 8))
  if (cfg.attackDamage != null) companion.attackDamage = Math.max(1, Math.min(100, parseInt(cfg.attackDamage, 10) || 6))
  if (cfg.diamonds != null) companion.diamonds = Math.max(1, Math.min(6400, parseInt(cfg.diamonds, 10) || 16))
  if (cfg.autoEscape != null) companion.autoEscape = !!cfg.autoEscape
  if (cfg.escapeHp != null) companion.escapeHp = Math.max(1, Math.min(10, parseInt(cfg.escapeHp, 10) || 3))
  if (cfg.escapeCommand != null) companion.escapeCommand = String(cfg.escapeCommand).trim() || '/hub'
  if (cfg.flyCommand != null) companion.flyCommand = String(cfg.flyCommand).trim()
  if (cfg.flyDuration != null) companion.flyDuration = Math.max(1, Math.min(60, parseInt(cfg.flyDuration, 10) || 10))
  if (cfg.autoTpa != null) companion.autoTpa = !!cfg.autoTpa
  if (cfg.autoArmor != null) companion.autoArmor = !!cfg.autoArmor
  if (cfg.useSword != null) companion.useSword = !!cfg.useSword
  if (cfg.followFormation != null) companion.followFormation = !!cfg.followFormation
  if (cfg.autoArmor != null) companion.autoArmor = !!cfg.autoArmor
  if (cfg.useSword != null) companion.useSword = !!cfg.useSword
  if (cfg.followFormation != null) companion.followFormation = !!cfg.followFormation
  if (cfg.autoTpa === false) companion.missingTicks = 0
  if (cfg.autoEscape === false) { companion.escaped = false; companion.flyHook = false }
  if (cfg.orbit != null) companion.orbit = !!cfg.orbit
  if (cfg.orbitRadius != null) companion.orbitRadius = Math.max(2, Math.min(6, parseFloat(cfg.orbitRadius) || 3))
  if (cfg.orbitReach != null) companion.orbitReach = Math.max(3, Math.min(6, parseFloat(cfg.orbitReach) || 4.5))
  if (cfg.orbit != null) companion.orbitBlocked = false
  if (cfg.exclude != null) {
    if (Array.isArray(cfg.exclude)) companion.exclude = cfg.exclude.map(String)
    else companion.exclude = String(cfg.exclude).split(',').map(s => s.trim()).filter(Boolean)
  }
  saveConfig()
  return getCompanionStatus()
}

function companionAction (action, opts = {}) {
  if (!client || !['joined', 'teleporting', 'transferring'].includes(state.status)) return { ok: false, error: 'El bot no esta conectado' }
  const master = companion.master || state.teleportPlayer
  if (!master && action !== 'attackOnce') return { ok: false, error: 'Falta el nombre del amo/jugador' }

  if (action === 'teleport') {
    const command = buildTeleportCommand(master)
    sendCommand(client, command)
    state.lastAction = command
    return { ok: true, command }
  }
  if (action === 'giveDiamonds') {
    const n = Math.max(1, Math.min(6400, parseInt(opts.diamonds, 10) || companion.diamonds))
    // Se quitan los diamantes del inventario de la cuenta del bot y se entregan al amo.
    sendCommand(client, '/clear @s diamond 0')
    setTimeout(() => {
      if (client && state.status === 'joined') {
        const command = '/give ' + master + ' diamond ' + n
        sendCommand(client, command)
        state.lastAction = command
      }
    }, 400)
    state.lastAction = 'Entregando ' + n + ' diamantes a ' + master
    return { ok: true, diamonds: n, master }
  }
  if (action === 'flyHook') {
    return { ok: false, error: 'Vuelo desactivado: el servidor detecta movement cheats. El bot se mantiene en el suelo.' }
  }
  if (action === 'giveItems') {
    return giveItemsToMaster(opts)
  }
  if (action === 'attackOnce') {
    attackTick()
    return { ok: true }
  }
  return { ok: false, error: 'Accion desconocida' }
}

function getCompanionStatus () {
  return {
    master: companion.master,
    teleportCommand: companion.teleportCommand,
    follow: companion.follow,
    wander: companion.wander,
    attack: companion.attack,
    keepDistance: companion.keepDistance,
    attackRadius: companion.attackRadius,
    attackDamage: companion.attackDamage,
    diamonds: companion.diamonds,
    orbit: companion.orbit,
    orbitRadius: companion.orbitRadius,
    orbitReach: companion.orbitReach,
    orbitBlocked: companion.orbitBlocked,
    exclude: companion.exclude,
    botHealth: companion.botHealth,
    autoEscape: companion.autoEscape,
    escapeHp: companion.escapeHp,
    escapeCommand: companion.escapeCommand,
    flyCommand: companion.flyCommand,
    flyDuration: companion.flyDuration,
    flyHook: companion.flyHook,
    autoTpa: companion.autoTpa,
    autoArmor: companion.autoArmor,
    useSword: companion.useSword,
    followFormation: companion.followFormation,
    missingTicks: companion.missingTicks,
    escaped: companion.escaped,
    attackTarget: companion.attackTarget,
    selectedSlot: companion.selectedSlot,
    heldItem: companion.inventory.get(companion.selectedSlot) || null,
    inventoryCount: companion.inventory.size,
    // Diagnostico de movimiento: sirve para ver en vivo si esta saltando y si
    // el servidor confirma la altura (serverY) o nos corrige.
    serverY: companion.serverY,
    jumping: !!companion.jumping,
    jumpVy: companion.jumpVy,
    authInputOn: companion.authInputOn !== false,
    walkEnabled: companion.walkEnabled !== false,
    walkSuspendedMs: Math.max(0, (companion.walkSuspendedUntil || 0) - Date.now()),
    corrections: companion.correctionsCount || 0,
    ownMoves: companion.ownMoveCount || 0,
    lastOwnMoveMs: companion.lastOwnMoveAt ? Date.now() - companion.lastOwnMoveAt : null,
    walkTarget: companion.walkTarget,
    inventorySlots: Array.from(companion.inventory.entries())
      .filter(([, it]) => it && it.name && it.count)
      .map(([slot, it]) => ({ slot, name: it.name, count: it.count })),
    entityCount: companion.entities.size,
    nearbyEntities: Array.from(companion.entities.entries()).slice(0, 20).map(([rid, e]) => ({ rid, tipo: e.tipo, position: e.position })),
    knownPlayers: Array.from(companion.players.values()).slice(0, 30),
    positionKeys: Array.from(companion.positions.keys()).slice(0, 40),
    positionSamples: Array.from(companion.positions.entries()).slice(-25).map(([rid, p]) => ({ rid, x: p.x, y: p.y, z: p.z })),
    botPos: companion.botPos,
    serverY: companion.serverY,
    masterPos: companion.positions.get(findMasterRuntimeId() || '') || null
  }
}

function getStatus () {
  return {
    status: state.status,
    phase: state.phase,
    server: state.server,
    transferTarget: state.transferTarget,
    transferDestination: state.transferDestination,
    teleportPlayer: state.teleportPlayer,
    lastAction: state.lastAction,
    profile: state.profile,
    companion: getCompanionStatus()
  }
}

function sendCommandRaw (command) {
  if (!client) return false
  sendCommand(client, command)
  return true
}

  return {
    account,
    start,
    stop,
    transfer,
    tpa,
    getStatus,
    configureCompanion,
    companionAction,
    sendCommandRaw
  }
}

module.exports = { createBot }
