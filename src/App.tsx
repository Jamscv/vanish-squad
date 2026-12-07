import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Play,
  Square,
  Plus,
  Send,
  Shield,
  Users,
  Terminal,
  Compass,
  Download,
  Copy,
  Check,
  ExternalLink,
  Wifi,
  Pickaxe,
  Search,
  Crosshair,
  UserCheck,
  Flame,
  Trash2,
  Package,
  ArrowDownToLine,
  CloudUpload,
  CloudDownload,
  CheckCircle2,
  LogOut,
  Camera,
  Hammer,
  ArrowUpFromLine,
  SlidersHorizontal,
  Layers,
  MapPin,
  Navigation,
  RefreshCw
} from 'lucide-react'
import type { User } from 'firebase/auth'
import {
  DRIVE_BACKUP_FILENAME,
  DriveApiDisabledError,
  DriveUnauthorizedError,
  type DriveBackupMeta,
  clearDriveAccessToken,
  createDriveBackupFile,
  downloadDriveBackupFile,
  findDriveBackupFile,
  getDriveAccessToken,
  googleDriveLogout,
  googleDriveSignIn,
  initDriveAuth,
  updateDriveBackupFile
} from './lib/driveAuth'
import {
  type ThemePreferences,
  applyThemeCssVariables,
  loadThemePreferences,
  saveThemePreferences
} from './lib/themePrefs'
import { FormationRadar, type RadarEntity, type Vec3Pos } from './components/FormationRadar'
import { BotCameraViewport } from './components/BotCameraViewport'
import { CocoteoRadio } from './components/CocoteoRadio'
import { ThemeCustomizerDrawer } from './components/ThemeCustomizerDrawer'
import { VanishProxyPage } from './components/VanishProxyPage'

interface AuthCodeInfo {
  url: string
  code: string
  createdAt: number
}

interface LogEntry {
  id: string
  ts: string
  level: string
  text: string
}

interface InventorySlotItem {
  slot: number
  name: string
  count: number
  isArmor?: boolean
  isWeapon?: boolean
  isPickaxe?: boolean
  isOre?: boolean
}

interface ArmorSlotItem {
  slot: number
  label: string
  name: string
  count: number
}

interface BotSummary {
  account: string
  botName: string
  slotIndex: number
  status: string
  phase: string
  server: string | null
  transferTarget: string
  teleportPlayer: string
  lastAction: string | null
  profile: { name?: string; xuid?: string } | null
  authCode: AuthCodeInfo | null
  hasCachedAuth: boolean
  authHandshakeInProgress?: boolean
  authRetries?: number
  companion: {
    master: string
    follow: boolean
    attack: boolean
    attackMobs?: boolean
    followFormation: boolean
    constructorFormation?: boolean
    pixelBuild?: {
      active: boolean
      mode: 'pixels' | 'climb'
      phase: string
      block: string
      scaffoldBlock?: string | null
      placed: number
      total: number
      climbed: number
      targetClimb: number
      scaffoldPlaced: number
      yBottom: number
      yTop: number
      error: string | null
    } | null
    autoTpa: boolean
    autoCaveRescue?: boolean
    autoArmor: boolean
    autoP4?: boolean
    autoEff5?: boolean
    useSword: boolean
    autoEat: boolean
    tpAura: boolean
    tpAuraFly: boolean
    beastMode?: boolean
    beastReturning?: boolean
    tpAuraRange: number
    killauraReach?: boolean
    killauraReachMode?: number
    killauraReachSpeed?: number
    killauraReachRange?: number
    disabler?: boolean
    disablerMode?: string
    noFall?: boolean
    noFallMode?: string
    smStashFinder?: boolean
    smStashFinderPatrol?: boolean
    manualGoto?: { x: number; y: number; z: number; fly?: boolean } | null
    aggression?: number
    tpMine: boolean
    tpMineTp?: boolean
    tpMineTpHop?: number
    tpMineOres: string[]
    tpMineRadius: number
    tpMineDeliverThreshold: number
    tpMineState: string
    tpMineMinedCount: number
    tpMineStoredCount: number
    keepDistance: number
    attackRadius: number
    exclude: string[]
    huntPlayer?: string
    huntFly?: boolean
    huntMapSize?: number
    huntProgress?: { waypoint: number; total: number; loops: number } | null
    botHealth: number
    botHunger: number
    worldReady: boolean
    chunkCount: number
    subchunkCount?: number
    botPos: Vec3Pos | null
    botYaw: number
    masterPos: Vec3Pos | null
    masterYaw: number | null
    walkTarget: Vec3Pos | null
    attackTarget: string | null
    corrections: number
    deviceProfile?: string
    deviceInfo?: {
      effectiveKey?: string
      label: string
      deviceOS: number
      deviceModel: string
      deviceId: string
      inputMode?: number
    } | null
    lastTokenRefreshAt?: number
    selectedSlot?: number
    dropAllRequested?: boolean
    inventorySlots?: InventorySlotItem[]
    armorSlots?: ArmorSlotItem[]
  }
}

interface BotDetail extends BotSummary {
  logs: LogEntry[]
  companion: BotSummary['companion'] & {
    teleportCommand: string
    autoEscape: boolean
    escapeHp: number
    escapeCommand: string
    knownPlayers: Array<{ rid: string; name: string; pos: Vec3Pos | null }>
    nearbyEntities: Array<{ rid: string; tipo: string; pos: Vec3Pos | null }>
    inventorySlots: InventorySlotItem[]
    armorSlots?: ArmorSlotItem[]
  }
}

interface ServerPingResult {
  ok: boolean
  motd?: string
  version?: string
  playersOnline?: number
  playersMax?: number
  error?: string
}

const STATUS_META: Record<string, { label: string; colorClass: string }> = {
  offline: { label: 'Desconectado', colorClass: 'text-slate-400' },
  connecting: { label: 'Conectando', colorClass: 'text-amber-400' },
  joined: { label: 'En servidor', colorClass: 'text-emerald-400' },
  transferring: { label: 'Transfiriendo', colorClass: 'text-amber-400' },
  teleporting: { label: 'Teletransportando', colorClass: 'text-sky-400' },
  done: { label: 'Activo', colorClass: 'text-emerald-400' },
  error: { label: 'Error', colorClass: 'text-rose-400' }
}

interface ServerPlayerInfo {
  name: string
  xuid?: string
  inRange: boolean
  pos: Vec3Pos | null
  spottedBy?: string | null
  dist: number | null
  hp: number | null
  rid: string | null
  isMaster: boolean
  isFellowBot: boolean
  excluded: boolean
  seenBy?: string[]
}

interface StashFindingItem {
  id: string
  category: 'stash' | 'spawner' | 'base' | 'valuable' | 'ore' | 'player' | string
  title: string
  x: number
  y: number
  z: number
  counts?: Record<string, number>
  totalBlocks?: number
  score?: number
  foundBy?: string
  foundByName?: string
  server?: string
  foundAt?: string
  updatedAt?: string
}

type ActiveTab = 'squad' | 'findings' | 'camera' | 'players' | 'radar' | 'console'
type SquadSection = 'overview' | 'combat' | 'tpmine' | 'constructor' | 'inventory'

const AGGRESSION_LEVELS: Array<{ level: number; label: string; badgeClass: string; summary: string }> = [
  { level: 1, label: '1 · Suave', badgeClass: 'text-slate-300 border-slate-700 bg-slate-800/70', summary: '220ms · 1 golpe · orbita 2.55b · escolta pegada al amo' },
  { level: 2, label: '2 · Tactico', badgeClass: 'text-sky-300 border-sky-700/60 bg-sky-950/40', summary: '155ms · 1 golpe · orbita 2.25b · contraataque equilibrado' },
  { level: 3, label: '3 · Agresivo', badgeClass: 'text-amber-300 border-amber-700/60 bg-amber-950/40', summary: '105ms · orbita 1.98b · salto critico · focus de escuadron' },
  { level: 4, label: '4 · Berserker', badgeClass: 'text-orange-300 border-orange-600/60 bg-orange-950/50', summary: '68ms · doble golpe · orbita 1.72b · persecucion +20b y focus' },
  { level: 5, label: '5 · Sin piedad', badgeClass: 'text-rose-300 border-rose-600/70 bg-rose-950/60', summary: '50ms · hasta 3 golpes · orbita 1.48b · espalda + crits sin pausa' }
]

export default function App () {
  const [bots, setBots] = useState<BotSummary[]>([])
  const [serverPlayers, setServerPlayers] = useState<ServerPlayerInfo[]>([])
  const [playerQuery, setPlayerQuery] = useState('')
  const [onlyInRangePlayers, setOnlyInRangePlayers] = useState(false)
  const [huntPlayer, setHuntPlayer] = useState('')
  const [huntFly, setHuntFly] = useState(false)
  const [huntMapSize, setHuntMapSize] = useState(1100)
  const [selectedAccount, setSelectedAccount] = useState<string>('bot1')
  const [detail, setDetail] = useState<BotDetail | null>(null)
  const [appMode, setAppMode] = useState<'launcher' | 'squad' | 'proxy'>('launcher')
  const [activeTab, setActiveTab] = useState<ActiveTab>('squad')
  const [squadSection, setSquadSection] = useState<SquadSection>('overview')
  const [customizerOpen, setCustomizerOpen] = useState(false)
  const [themePrefs, setThemePrefs] = useState<ThemePreferences>(() => loadThemePreferences())
  const [newAccount, setNewAccount] = useState('')
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [copiedCode, setCopiedCode] = useState<string | null>(null)
  const [pingInfo, setPingInfo] = useState<ServerPingResult | null>(null)
  const [pingLoading, setPingLoading] = useState(false)

  useEffect(() => {
    applyThemeCssVariables(themePrefs)
    saveThemePreferences(themePrefs)
  }, [themePrefs])

  // Configuracion compartida de conexion y guardaespaldas (persistida en navegador)
  const [host, setHost] = useState(() => {
    try { return localStorage.getItem('vs_host') || 'play.lbsg.net' } catch { return 'play.lbsg.net' }
  })
  const [port, setPort] = useState(() => {
    try { return localStorage.getItem('vs_port') || '19132' } catch { return '19132' }
  })
  const [transferTarget, setTransferTarget] = useState(() => {
    try { return localStorage.getItem('vs_transfer') || 'sm39' } catch { return 'sm39' }
  })
  const [master, setMaster] = useState(() => {
    try { return localStorage.getItem('vs_master') || 'SpicyOpticmpc' } catch { return 'SpicyOpticmpc' }
  })
  const [teleportCommand, setTeleportCommand] = useState('/tpa {player}')
  const [follow, setFollow] = useState(true)
  const [followFormation, setFollowFormation] = useState(true)
  const [constructorFormation, setConstructorFormation] = useState(false)
  const [buildWidth, setBuildWidth] = useState(7)
  const [buildHeight, setBuildHeight] = useState(7)
  const [buildCells, setBuildCells] = useState<string[]>(() => {
    const init: string[] = []
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        if (r === 0 || r === 6 || c === 0 || c === 6) init.push(`${c},${r}`)
      }
    }
    return init
  })
  const [buildBlock, setBuildBlock] = useState('cobblestone')
  const [buildScaffoldBlock, setBuildScaffoldBlock] = useState('auto')
  const [buildHeightOffset, setBuildHeightOffset] = useState(6)
  const [buildUseScaffold, setBuildUseScaffold] = useState(true)
  const [buildClearObstacles, setBuildClearObstacles] = useState(false)
  const [buildIntervalMs, setBuildIntervalMs] = useState(220)
  const [buildAllBots, setBuildAllBots] = useState(false)
  const [buildBrushMode, setBuildBrushMode] = useState<'paint' | 'erase' | null>(null)
  const [buildText, setBuildText] = useState('')
  const [buildSourceMode, setBuildSourceMode] = useState<'text' | 'manual'>('manual')
  const [attack, setAttack] = useState(true)
  const [attackMobs, setAttackMobs] = useState(false)
  const [autoTpa, setAutoTpa] = useState(true)
  const [autoCaveRescue, setAutoCaveRescue] = useState(true)
  const [autoArmor, setAutoArmor] = useState(true)
  const [autoP4, setAutoP4] = useState(false)
  const [autoEff5, setAutoEff5] = useState(false)
  const [useSword, setUseSword] = useState(true)
  const [autoEat, setAutoEat] = useState(true)
  const [tpAura, setTpAura] = useState(true)
  const [tpAuraFly, setTpAuraFly] = useState(false)
  const [beastMode, setBeastMode] = useState(false)
  const [tpAuraRange, setTpAuraRange] = useState(7)
  const [killauraReach, setKillauraReach] = useState(false)
  const [killauraReachMode, setKillauraReachMode] = useState(0)
  const [killauraReachSpeed, setKillauraReachSpeed] = useState(1.6)
  const [killauraReachRange, setKillauraReachRange] = useState(10.5)
  const [disabler, setDisabler] = useState(false)
  const [disablerMode, setDisablerMode] = useState('lifeboat')
  const [noFall, setNoFall] = useState(true)
  const [noFallMode, setNoFallMode] = useState('lifeboat')
  const [smStashFinder, setSmStashFinder] = useState(false)
  const [smStashFinderPatrol, setSmStashFinderPatrol] = useState(false)
  const [findings, setFindings] = useState<StashFindingItem[]>([])
  const [findingsCategory, setFindingsCategory] = useState<string>('all')
  const [findingsQuery, setFindingsQuery] = useState('')
  const [aggression, setAggression] = useState(4)
  const [tpMine, setTpMine] = useState(false)
  const [tpMineTp, setTpMineTp] = useState(true)
  const [tpMineTpHop, setTpMineTpHop] = useState(3)
  const [tpMineOresText, setTpMineOresText] = useState('all')
  const [tpMineRadius, setTpMineRadius] = useState(128)
  const [tpMineDeliverThreshold, setTpMineDeliverThreshold] = useState(16)
  const [keepDistance, setKeepDistance] = useState(2.5)
  const [attackRadius, setAttackRadius] = useState(6)
  const [excludeText, setExcludeText] = useState(() => {
    try { return localStorage.getItem('vs_exclude') || '' } catch { return '' }
  })
  const [rawCommand, setRawCommand] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)

  const [driveUser, setDriveUser] = useState<User | null>(null)
  const [driveToken, setDriveToken] = useState<string | null>(null)
  const [driveNeedsAuth, setDriveNeedsAuth] = useState(true)
  const [driveLoggingIn, setDriveLoggingIn] = useState(false)
  const [driveBusy, setDriveBusy] = useState(false)
  const [driveBackupMeta, setDriveBackupMeta] = useState<DriveBackupMeta | null>(null)
  const [driveEnableUrl, setDriveEnableUrl] = useState<string | null>(null)
  const [confirmCleanUnlinked, setConfirmCleanUnlinked] = useState(false)
  const [driveConfirmModal, setDriveConfirmModal] = useState<
    | {
        kind: 'overwrite-drive'
        existingMeta: DriveBackupMeta
        localBackup: {
          exportedAt: string
          summary?: { totalAccounts?: number; readyAccounts?: number; readyProfiles?: Array<{ account: string; gamertag: string | null }>; fileCount?: number }
        }
      }
    | {
        kind: 'restore-local'
        remoteMeta: DriveBackupMeta
        remoteBackup: {
          exportedAt?: string
          squad?: string[]
          summary?: { totalAccounts?: number; readyAccounts?: number; readyProfiles?: Array<{ account: string; gamertag: string | null }>; fileCount?: number }
        }
      }
    | null
  >(null)

  const syncedInitialRef = useRef(false)

  const fetchBots = useCallback(async () => {
    try {
      const r = await fetch('/api/bots')
      const d = await r.json()
      if (d.ok && Array.isArray(d.bots)) {
        setBots(d.bots)
        if (d.bots.length > 0 && !d.bots.some((b: BotSummary) => b.account === selectedAccount)) {
          setSelectedAccount(d.bots[0].account)
        }
        if (!syncedInitialRef.current && d.bots.length > 0) {
          const refBot = d.bots.find((b: BotSummary) => b.account === selectedAccount) || d.bots[0]
          if (refBot?.companion?.aggression != null) {
            syncedInitialRef.current = true
            setAggression(refBot.companion.aggression)
            if (refBot.companion.attackMobs != null) setAttackMobs(!!refBot.companion.attackMobs)
            if (refBot.companion.followFormation != null) setFollowFormation(!!refBot.companion.followFormation)
            if (refBot.companion.constructorFormation != null) setConstructorFormation(!!refBot.companion.constructorFormation)
            if (refBot.companion.autoCaveRescue != null) setAutoCaveRescue(!!refBot.companion.autoCaveRescue)
            if (refBot.companion.noFall != null) setNoFall(!!refBot.companion.noFall)
            if (refBot.companion.noFallMode) setNoFallMode(String(refBot.companion.noFallMode))
            if (refBot.companion.autoArmor != null) setAutoArmor(!!refBot.companion.autoArmor)
            if (refBot.companion.autoP4 != null) setAutoP4(!!refBot.companion.autoP4)
            if (refBot.companion.autoEff5 != null) setAutoEff5(!!refBot.companion.autoEff5)
            if (refBot.companion.smStashFinder != null) setSmStashFinder(!!refBot.companion.smStashFinder)
            if (refBot.companion.smStashFinderPatrol != null) setSmStashFinderPatrol(!!refBot.companion.smStashFinderPatrol)
            if (refBot.companion.disabler != null) setDisabler(!!refBot.companion.disabler)
            if (refBot.companion.disablerMode) setDisablerMode(String(refBot.companion.disablerMode))
            if (refBot.companion.beastMode != null) setBeastMode(!!refBot.companion.beastMode)
            if (refBot.companion.killauraReach != null) setKillauraReach(!!refBot.companion.killauraReach)
            if (refBot.companion.killauraReachMode != null) setKillauraReachMode(Number(refBot.companion.killauraReachMode) || 0)
            if (refBot.companion.killauraReachSpeed != null) setKillauraReachSpeed(Number(refBot.companion.killauraReachSpeed) || 1.6)
            if (refBot.companion.killauraReachRange != null) setKillauraReachRange(Number(refBot.companion.killauraReachRange) || 10.5)
            if (refBot.companion.tpMine != null) setTpMine(!!refBot.companion.tpMine)
            if (refBot.companion.tpMineTp != null) setTpMineTp(!!refBot.companion.tpMineTp)
            if (refBot.companion.tpMineTpHop != null) setTpMineTpHop(Math.max(1, Math.min(3, Number(refBot.companion.tpMineTpHop) || 3)))
            if (Array.isArray(refBot.companion.tpMineOres) && refBot.companion.tpMineOres.length > 0) setTpMineOresText(refBot.companion.tpMineOres.join(', '))
            if (refBot.companion.tpMineRadius != null) setTpMineRadius(Number(refBot.companion.tpMineRadius) || 128)
            if (refBot.companion.tpMineDeliverThreshold != null) setTpMineDeliverThreshold(Number(refBot.companion.tpMineDeliverThreshold) || 16)
            const srvExclude = (refBot.companion.exclude?.length
              ? refBot.companion.exclude
              : (d.bots.find((b: BotSummary) => (b.companion?.exclude?.length || 0) > 0)?.companion?.exclude || []))
            if (srvExclude.length > 0 && !excludeText.trim()) {
              setExcludeText(srvExclude.join(', '))
            }
          }
        }
      }
    } catch { /* red temporalmente no disponible */ }
  }, [selectedAccount])

  const fetchDetail = useCallback(async (acc: string) => {
    if (!acc) {
      setDetail(null)
      return
    }
    try {
      const r = await fetch('/api/status?account=' + encodeURIComponent(acc))
      const d = await r.json()
      if (d && d.account) {
        setDetail(d)
      }
    } catch { /* ignorar */ }
  }, [])

  const fetchPlayers = useCallback(async () => {
    try {
      const r = await fetch('/api/players')
      const d = await r.json()
      if (d.ok && Array.isArray(d.players)) {
        setServerPlayers(d.players)
      }
    } catch { /* ignorar */ }
  }, [])

  const fetchFindings = useCallback(async () => {
    try {
      const r = await fetch('/api/findings')
      const d = await r.json()
      if (d.ok && Array.isArray(d.findings)) {
        setFindings(d.findings)
      }
    } catch { /* ignorar */ }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('vs_host', host)
      localStorage.setItem('vs_port', port)
      localStorage.setItem('vs_transfer', transferTarget)
      localStorage.setItem('vs_master', master)
      localStorage.setItem('vs_exclude', excludeText)
    } catch { /* ignorar */ }
  }, [host, port, transferTarget, master, excludeText])

  useEffect(() => {
    fetchBots()
    fetchDetail(selectedAccount)
    fetchPlayers()
    fetchFindings()
    const t = setInterval(() => {
      fetchBots()
      fetchDetail(selectedAccount)
      fetchPlayers()
      fetchFindings()
    }, 900)
    return () => clearInterval(t)
  }, [fetchBots, fetchDetail, fetchPlayers, fetchFindings, selectedAccount])

  useEffect(() => {
    const unsub = initDriveAuth(
      (user, tok) => {
        setDriveUser(user)
        setDriveToken(tok)
        setDriveNeedsAuth(false)
      },
      (user) => {
        setDriveUser(user)
        setDriveToken(null)
        setDriveNeedsAuth(true)
      }
    )
    return () => unsub()
  }, [])

  const notify = (msg: string) => {
    setFeedback(msg)
    setTimeout(() => setFeedback(null), 4000)
  }

  const refreshDriveMeta = useCallback(async (tok?: string | null) => {
    const activeToken = tok ?? getDriveAccessToken()
    if (!activeToken) return null
    try {
      const meta = await findDriveBackupFile(activeToken)
      setDriveEnableUrl(null)
      setDriveBackupMeta(meta)
      return meta
    } catch (e) {
      if (e instanceof DriveApiDisabledError) {
        setDriveEnableUrl(e.enableUrl)
      } else if (e instanceof DriveUnauthorizedError) {
        clearDriveAccessToken()
        setDriveToken(null)
        setDriveNeedsAuth(true)
      }
      return null
    }
  }, [])

  const handleGoogleSignIn = async () => {
    setDriveLoggingIn(true)
    try {
      const res = await googleDriveSignIn()
      setDriveUser(res.user)
      setDriveToken(res.accessToken)
      setDriveNeedsAuth(false)
      const meta = await refreshDriveMeta(res.accessToken)
      notify(meta ? 'Conectado a Google Drive (respaldo detectado)' : 'Conectado a Google Drive')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'No se pudo iniciar sesion con Google')
    } finally {
      setDriveLoggingIn(false)
    }
  }

  const handleGoogleSignOut = async () => {
    await googleDriveLogout()
    setDriveUser(null)
    setDriveToken(null)
    setDriveBackupMeta(null)
    setDriveEnableUrl(null)
    setDriveNeedsAuth(true)
    notify('Sesion de Google Drive cerrada')
  }

  const handleDownloadLocalBackup = async () => {
    try {
      const expRes = await fetch('/api/auth-backup/export')
      const expData = await expRes.json()
      if (!expData.ok || !expData.backup) {
        throw new Error(expData.error || 'No se pudieron exportar las cookies')
      }
      const blob = new Blob([JSON.stringify(expData.backup, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = DRIVE_BACKUP_FILENAME
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      notify('Respaldo descargado: ' + DRIVE_BACKUP_FILENAME)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Error exportando cookies')
    }
  }

  const handleImportLocalBackup = async (file: File | null) => {
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      const r = await fetch('/api/auth-backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup: parsed })
      })
      const d = await r.json()
      if (!d.ok) throw new Error(d.error || 'Archivo de respaldo invalido')
      await fetchBots()
      notify('Cookies importadas (' + (d.readyCount ?? 0) + ' cuentas listas)')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Error importando archivo')
    }
  }

  const handleSaveCookiesToDrive = async () => {
    const token = driveToken || getDriveAccessToken()
    if (!token) {
      setDriveNeedsAuth(true)
      notify('Inicia sesion con Google primero')
      return
    }
    setDriveBusy(true)
    try {
      const expRes = await fetch('/api/auth-backup/export')
      const expData = await expRes.json()
      if (!expData.ok || !expData.backup) {
        throw new Error(expData.error || 'No se pudieron exportar las cookies locales')
      }
      if (!expData.backup.summary?.readyAccounts) {
        notify('No hay cuentas Xbox listas para respaldar todavia')
        return
      }
      const existing = await findDriveBackupFile(token)
      setDriveEnableUrl(null)
      if (existing) {
        setDriveConfirmModal({
          kind: 'overwrite-drive',
          existingMeta: existing,
          localBackup: expData.backup
        })
        return
      }
      const created = await createDriveBackupFile(token, expData.backup)
      setDriveBackupMeta(created)
      notify('Cookies guardadas permanentemente en Google Drive (' + expData.backup.summary.readyAccounts + ' cuentas)')
    } catch (e) {
      if (e instanceof DriveApiDisabledError) {
        setDriveEnableUrl(e.enableUrl)
      } else if (e instanceof DriveUnauthorizedError) {
        setDriveToken(null)
        setDriveNeedsAuth(true)
      }
      notify(e instanceof Error ? e.message : 'Error guardando en Google Drive')
    } finally {
      setDriveBusy(false)
    }
  }

  const handleConfirmOverwriteDrive = async () => {
    if (!driveConfirmModal || driveConfirmModal.kind !== 'overwrite-drive') return
    const token = driveToken || getDriveAccessToken()
    if (!token) {
      setDriveConfirmModal(null)
      setDriveNeedsAuth(true)
      return
    }
    const { existingMeta, localBackup } = driveConfirmModal
    setDriveConfirmModal(null)
    setDriveBusy(true)
    try {
      const updated = await updateDriveBackupFile(token, existingMeta.id, localBackup)
      setDriveEnableUrl(null)
      setDriveBackupMeta(updated)
      notify('Respaldo actualizado en Google Drive (' + (localBackup.summary?.readyAccounts ?? 0) + ' cuentas)')
    } catch (e) {
      if (e instanceof DriveApiDisabledError) {
        setDriveEnableUrl(e.enableUrl)
      } else if (e instanceof DriveUnauthorizedError) {
        setDriveToken(null)
        setDriveNeedsAuth(true)
      }
      notify(e instanceof Error ? e.message : 'Error actualizando respaldo en Google Drive')
    } finally {
      setDriveBusy(false)
    }
  }

  const handleRestoreCookiesFromDrive = async () => {
    const token = driveToken || getDriveAccessToken()
    if (!token) {
      setDriveNeedsAuth(true)
      notify('Inicia sesion con Google primero')
      return
    }
    setDriveBusy(true)
    try {
      const meta = await findDriveBackupFile(token)
      setDriveEnableUrl(null)
      setDriveBackupMeta(meta)
      if (!meta) {
        notify('No se encontro "' + DRIVE_BACKUP_FILENAME + '" en tu Google Drive')
        return
      }
      const remoteBackup = await downloadDriveBackupFile(token, meta.id) as {
        exportedAt?: string
        squad?: string[]
        summary?: { totalAccounts?: number; readyAccounts?: number; readyProfiles?: Array<{ account: string; gamertag: string | null }>; fileCount?: number }
      }
      setDriveConfirmModal({
        kind: 'restore-local',
        remoteMeta: meta,
        remoteBackup
      })
    } catch (e) {
      if (e instanceof DriveApiDisabledError) {
        setDriveEnableUrl(e.enableUrl)
      } else if (e instanceof DriveUnauthorizedError) {
        setDriveToken(null)
        setDriveNeedsAuth(true)
      }
      notify(e instanceof Error ? e.message : 'Error leyendo respaldo de Google Drive')
    } finally {
      setDriveBusy(false)
    }
  }

  const handleConfirmRestoreLocal = async () => {
    if (!driveConfirmModal || driveConfirmModal.kind !== 'restore-local') return
    const { remoteBackup } = driveConfirmModal
    setDriveConfirmModal(null)
    setDriveBusy(true)
    try {
      const r = await fetch('/api/auth-backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup: remoteBackup })
      })
      const d = await r.json()
      if (!d.ok) throw new Error(d.error || 'No se pudo restaurar el respaldo')
      await fetchBots()
      notify('Cookies restauradas desde Google Drive (' + (d.readyCount ?? 0) + ' cuentas listas)')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Error restaurando cookies')
    } finally {
      setDriveBusy(false)
    }
  }

  const companionPayload = () => ({
    master: master.trim(),
    teleportCommand: teleportCommand.trim() || '/tpa {player}',
    follow,
    followFormation,
    constructorFormation,
    attack,
    attackMobs,
    autoTpa,
    autoCaveRescue,
    autoArmor,
    autoP4,
    autoEff5,
    useSword,
    autoEat,
    tpAura,
    tpAuraFly,
    beastMode,
    tpAuraRange,
    killauraReach,
    killauraReachMode,
    killauraReachSpeed,
    killauraReachRange,
    disabler,
    disablerMode,
    noFall,
    noFallMode,
    smStashFinder,
    smStashFinderPatrol,
    aggression,
    tpMine,
    tpMineTp,
    tpMineTpHop: Math.max(1, Math.min(3, Number(tpMineTpHop) || 3)),
    tpMineOres: tpMineOresText.split(',').map(s => s.trim()).filter(Boolean),
    tpMineRadius,
    tpMineDeliverThreshold,
    keepDistance,
    attackRadius,
    huntFly,
    huntMapSize,
    exclude: excludeText
      .split(',')
      .map(s => s.replace(/^[@\s]+/, '').replace(/[:;,\s]+$/g, '').trim())
      .filter(Boolean)
  })

  const handlePingServer = async () => {
    setPingLoading(true)
    try {
      const r = await fetch('/api/server-ping?host=' + encodeURIComponent(host.trim()) + '&port=' + encodeURIComponent(port.trim()))
      const d = await r.json()
      setPingInfo(d)
    } catch (e) {
      setPingInfo({ ok: false, error: e instanceof Error ? e.message : 'Error de red' })
    } finally {
      setPingLoading(false)
    }
  }

  const handleAddAccount = async () => {
    const id = newAccount.trim()
    if (!id) return
    const r = await fetch('/api/bot/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: id })
    })
    const d = await r.json()
    if (!d.ok) {
      notify(d.error || 'No se pudo agregar la cuenta')
      return
    }
    setNewAccount('')
    setSelectedAccount(id)
    await fetchBots()
    notify('Cuenta ' + id + ' agregada y guardada permanentemente')
  }

  const handleRemoveAccount = async (account: string) => {
    if (confirmRemove !== account) {
      setConfirmRemove(account)
      setTimeout(() => {
        setConfirmRemove((cur) => (cur === account ? null : cur))
      }, 4000)
      return
    }
    setConfirmRemove(null)
    const r = await fetch('/api/bot/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, deleteAuth: true })
    })
    const d = await r.json()
    if (!d.ok) {
      notify(d.error || 'No se pudo quitar la cuenta')
      return
    }
    const remaining: BotSummary[] = Array.isArray(d.bots) ? d.bots : []
    setBots(remaining)
    if (selectedAccount === account) {
      const next = remaining[0]?.account || ''
      setSelectedAccount(next)
      if (!next) setDetail(null)
    }
    notify('Cuenta ' + account + ' quitada permanentemente')
  }

  const handleChangeAggression = async (nextLevel: number) => {
    const clamped = Math.max(1, Math.min(5, Math.round(nextLevel)))
    setAggression(clamped)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aggression: clamped, attack: true, applyToAll: true })
    })
    const meta = AGGRESSION_LEVELS.find(a => a.level === clamped)
    notify('Agresividad ajustada: ' + (meta?.label || 'Nivel ' + clamped))
    await fetchBots()
  }

  const handleStartOne = async (account: string) => {
    await fetch('/api/bot/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account,
        source: { host: host.trim() || 'play.lbsg.net', port: parseInt(port, 10) || 19132 },
        transferTarget: transferTarget.trim() || 'sm39',
        player: master.trim() || 'SpicyOpticmpc',
        companion: companionPayload()
      })
    })
    await fetchBots()
    await fetchDetail(account)
  }

  const handleStartAll = async (onlyCached = false) => {
    const r = await fetch('/api/bot/start-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accounts: bots.map(b => b.account),
        onlyCached,
        source: { host: host.trim() || 'play.lbsg.net', port: parseInt(port, 10) || 19132 },
        transferTarget: transferTarget.trim() || 'sm39',
        player: master.trim() || 'SpicyOpticmpc',
        companion: companionPayload()
      })
    })
    const d = await r.json()
    const count = Array.isArray(d.started) ? d.started.length : bots.length
    notify('Iniciando ' + count + (onlyCached ? ' cuentas verificadas' : ' bots') + ' sincronizados...')
    await fetchBots()
  }

  const handleVerifyAllCookies = async () => {
    notify('Verificando cookies Xbox de las cuentas guardadas...')
    const r = await fetch('/api/bot/verify-all', { method: 'POST' })
    const d = await r.json()
    await fetchBots()
    if (d.ok && Array.isArray(d.results)) {
      const okCount = d.results.filter((x: { verified: boolean }) => x.verified).length
      notify('Verificacion lista: ' + okCount + '/' + d.results.length + ' cuentas listas')
    }
  }

  const handleCleanUnlinked = async () => {
    if (!confirmCleanUnlinked) {
      setConfirmCleanUnlinked(true)
      setTimeout(() => setConfirmCleanUnlinked(false), 4000)
      return
    }
    setConfirmCleanUnlinked(false)
    const r = await fetch('/api/bot/clean-unlinked', { method: 'POST' })
    const d = await r.json()
    await fetchBots()
    if (d.ok) {
      notify(d.removed?.length ? ('Slots sin Xbox eliminados: ' + d.removed.join(', ')) : 'No habia slots sin sesion')
    }
  }

  const handleStopOne = async (account: string) => {
    await fetch('/api/bot/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account })
    })
    await fetchBots()
  }

  const handleStopAll = async () => {
    await fetch('/api/bot/stop-all', { method: 'POST' })
    notify('Todos los bots detenidos')
    await fetchBots()
  }

  const handleResetAuth = async (account: string) => {
    await fetch('/api/bot/reset-auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account })
    })
    notify('Sesion Xbox borrada para ' + account)
    await fetchBots()
    await fetchDetail(account)
  }

  const handleChangeDeviceProfile = async (account: string, deviceProfile: string) => {
    const r = await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, deviceProfile })
    })
    const d = await r.json()
    if (d.ok) {
      const lbl = d.companion?.deviceInfo?.label || deviceProfile
      notify('Dispositivo de ' + account + ' cambiado a ' + lbl)
    }
    await fetchBots()
    await fetchDetail(account)
  }

  const handleRotateDevice = async (account: string, applyAll = false) => {
    const r = await fetch('/api/bot/rotate-device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(applyAll ? { all: true } : { account })
    })
    const d = await r.json()
    if (d.ok) {
      notify(applyAll ? 'Hardware IDs rotados en todas las cuentas' : ('Hardware ID rotado para ' + account + ' (' + (d.deviceInfo?.label || '') + ')'))
    }
    await fetchBots()
    await fetchDetail(account)
  }

  const handleRenewTokens = async () => {
    notify('Renovando cookies Microsoft/Xbox en segundo plano...')
    const r = await fetch('/api/bot/renew-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true })
    })
    const d = await r.json()
    await fetchBots()
    await fetchDetail(selectedAccount)
    if (d.ok) {
      const list = Array.isArray(d.results) ? d.results : []
      const okCount = list.filter((x: { ok: boolean }) => x.ok).length
      notify(list.length ? ('Cookies renovadas: ' + okCount + '/' + list.length + ' cuentas vigentes') : 'Cookies actualizadas')
    } else {
      notify(d.error || 'No se pudieron renovar las cookies')
    }
  }

  const handleSaveCompanionAll = async () => {
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...companionPayload(), applyToAll: true })
    })
    notify('Opciones de guardaespaldas aplicadas a todos los bots')
    await fetchBots()
  }

  const handleToggleAttackMobsAll = async () => {
    const next = !attackMobs
    setAttackMobs(next)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attackMobs: next, applyToAll: true })
    })
    notify(next ? 'Ataque a mobs ACTIVADO en todos los bots' : 'Ataque a mobs DESACTIVADO (solo jugadores)')
    await fetchBots()
  }

  const handleTransfer = async (all: boolean) => {
    await fetch('/api/bot/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, server: transferTarget.trim(), all })
    })
    notify('/transfer ' + transferTarget.trim() + (all ? ' enviado a todos' : ' enviado a ' + selectedAccount))
  }

  const handleTpa = async (all: boolean) => {
    await fetch('/api/bot/tpa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, player: master.trim(), all })
    })
    notify('/tpa ' + master.trim() + (all ? ' enviado a todos' : ' enviado a ' + selectedAccount))
  }

  const handleSendRawCommand = async (all: boolean) => {
    const cmd = rawCommand.trim()
    if (!cmd) return
    await fetch('/api/bot/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, command: cmd, all })
    })
    setRawCommand('')
    notify('Comando enviado: ' + cmd)
  }

  const handleToggleConstructorFormation = async (next: boolean) => {
    setConstructorFormation(next)
    const nextFollowForm = next ? false : followFormation
    if (next) setFollowFormation(false)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        constructorFormation: next,
        followFormation: nextFollowForm,
        follow: true,
        applyToAll: true
      })
    })
    notify(next ? 'Formacion Bot Constructor ACTIVADA' : 'Formacion Bot Constructor desactivada')
    await fetchBots()
  }

  const applyBuildPreset = (preset: 'wall' | 'frame' | 'bridge' | 'stairs' | 'cross' | 'heart' | 'clear') => {
    setBuildSourceMode('manual')
    const next: string[] = []
    const w = buildWidth
    const h = buildHeight
    if (preset === 'wall') {
      for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) next.push(`${c},${r}`)
    } else if (preset === 'frame') {
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          if (r === 0 || r === h - 1 || c === 0 || c === w - 1) next.push(`${c},${r}`)
        }
      }
    } else if (preset === 'bridge') {
      for (let c = 0; c < w; c++) {
        next.push(`${c},${h - 1}`)
        if (h >= 2) next.push(`${c},${h - 2}`)
      }
    } else if (preset === 'stairs') {
      for (let c = 0; c < w; c++) {
        const r = Math.max(0, h - 1 - Math.floor((c * h) / Math.max(1, w)))
        for (let rr = r; rr < h; rr++) next.push(`${c},${rr}`)
      }
    } else if (preset === 'cross') {
      const mc = Math.floor(w / 2)
      const mr = Math.floor(h / 2)
      for (let r = 0; r < h; r++) next.push(`${mc},${r}`)
      for (let c = 0; c < w; c++) {
        if (c !== mc) next.push(`${c},${mr}`)
      }
    } else if (preset === 'heart') {
      const pattern = [
        '.##.##.',
        '#######',
        '#######',
        '.#####.',
        '..###..',
        '...#...'
      ]
      for (let r = 0; r < Math.min(h, pattern.length); r++) {
        for (let c = 0; c < Math.min(w, pattern[r].length); c++) {
          if (pattern[r][c] === '#') next.push(`${c},${r}`)
        }
      }
    }
    setBuildCells(next)
  }

  const buildTextToPixels = (rawText: string): { ok: true; width: number; height: number; cells: string[]; normalized: string } | { ok: false; error: string } => {
    const FONT_3X5: Record<string, string[]> = {
      A: ['.#.', '#.#', '###', '#.#', '#.#'],
      B: ['##.', '#.#', '##.', '#.#', '##.'],
      C: ['.###', '#...', '#...', '#...', '.###'],
      D: ['##.', '#.#', '#.#', '#.#', '##.'],
      E: ['###', '#..', '##.', '#..', '###'],
      F: ['###', '#..', '##.', '#..', '#..'],
      G: ['.##', '#..', '#.#', '#.#', '.##'],
      H: ['#.#', '#.#', '###', '#.#', '#.#'],
      I: ['###', '.#.', '.#.', '.#.', '###'],
      J: ['..#', '..#', '..#', '#.#', '.#.'],
      K: ['#.#', '#.#', '##.', '#.#', '#.#'],
      L: ['#..', '#..', '#..', '#..', '###'],
      M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
      N: ['#..#', '##.#', '#.##', '#..#', '#..#'],
      O: ['###', '#.#', '#.#', '#.#', '###'],
      P: ['###', '#.#', '###', '#..', '#..'],
      Q: ['###', '#.#', '#.#', '.##', '..#'],
      R: ['##.', '#.#', '##.', '#.#', '#.#'],
      S: ['###', '#..', '###', '..#', '###'],
      T: ['###', '.#.', '.#.', '.#.', '.#.'],
      U: ['#.#', '#.#', '#.#', '#.#', '###'],
      V: ['#.#', '#.#', '#.#', '.#.', '.#.'],
      W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'],
      X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
      Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
      Z: ['###', '..#', '.#.', '#..', '###'],
      '0': ['###', '#.#', '#.#', '#.#', '###'],
      '1': ['.#.', '##.', '.#.', '.#.', '###'],
      '2': ['###', '..#', '###', '#..', '###'],
      '3': ['###', '..#', '.##', '..#', '###'],
      '4': ['#.#', '#.#', '###', '..#', '..#'],
      '5': ['###', '#..', '###', '..#', '###'],
      '6': ['###', '#..', '###', '#.#', '###'],
      '7': ['###', '..#', '..#', '.#.', '.#.'],
      '8': ['###', '#.#', '###', '#.#', '###'],
      '9': ['###', '#.#', '###', '..#', '###'],
      '!': ['#', '#', '#', '.', '#'],
      '?': ['##.', '..#', '.#.', '...', '.#.'],
      '.': ['.', '.', '.', '.', '#'],
      ',': ['.', '.', '.', '#', '#'],
      ';': ['.', '#', '.', '#', '#'],
      ':': ['.', '#', '.', '#', '.'],
      '-': ['...', '...', '###', '...', '...'],
      '_': ['...', '...', '...', '...', '###'],
      '+': ['...', '.#.', '###', '.#.', '...'],
      '=': ['...', '###', '...', '###', '...'],
      "'": ['#', '#', '.', '.', '.'],
      '"': ['#.#', '#.#', '...', '...', '...'],
      '(': ['.#', '#.', '#.', '#.', '.#'],
      ')': ['#.', '.#', '.#', '.#', '#.'],
      '[': ['##', '#.', '#.', '#.', '##'],
      ']': ['##', '.#', '.#', '.#', '##'],
      '/': ['..#', '..#', '.#.', '#..', '#..'],
      '*': ['#.#', '.#.', '###', '.#.', '#.#'],
      '&': ['.#.', '#.#', '.#.', '#.#', '.##'],
      '#': ['.#.#.', '#####', '.#.#.', '#####', '.#.#.'],
      '$': ['.###', '#.#.', '.##.', '.#.#', '###.'],
      '@': ['.##.', '#..#', '#.##', '#...', '.###'],
      '<': ['..#', '.#.', '#..', '.#.', '..#'],
      '>': ['#..', '.#.', '..#', '.#.', '#..'],
      '%': ['#.#', '..#', '.#.', '#..', '#.#']
    }
    const cleaned = rawText
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .trim()
    if (!cleaned) {
      return { ok: false, error: 'Escribe un texto primero (usa "/" para saltar de linea)' }
    }

    const measureLineCols = (str: string) => {
      let cols = 0
      let started = false
      for (const ch of str) {
        if (ch === ' ') {
          if (started) cols += 2
          continue
        }
        const g = FONT_3X5[ch]
        if (!g) continue
        if (started) cols += 1
        cols += g[0].length
        started = true
      }
      return cols
    }

    const manualLines = cleaned.split(/[\n/]+/).map(l => l.trim()).filter(Boolean)
    const wrappedLines: string[] = []
    const WRAP_TARGET_COLS = 72
    for (const ml of manualLines) {
      if (measureLineCols(ml) <= WRAP_TARGET_COLS) {
        wrappedLines.push(ml)
        continue
      }
      const words = ml.split(/\s+/).filter(Boolean)
      let current = ''
      for (const w of words) {
        const candidate = current ? `${current} ${w}` : w
        if (current && measureLineCols(candidate) > WRAP_TARGET_COLS) {
          wrappedLines.push(current)
          current = w
        } else {
          current = candidate
        }
      }
      if (current) wrappedLines.push(current)
    }

    const lines = wrappedLines.slice(0, 7)
    if (!lines.length) {
      return { ok: false, error: 'Escribe un texto primero' }
    }

    const renderLine = (line: string) => {
      const rows = ['', '', '', '', '']
      let started = false
      for (const ch of line) {
        if (ch === ' ') {
          if (started) for (let r = 0; r < 5; r++) rows[r] += '..'
          continue
        }
        const glyph = FONT_3X5[ch]
        if (!glyph) continue
        if (started) for (let r = 0; r < 5; r++) rows[r] += '.'
        for (let r = 0; r < 5; r++) rows[r] += glyph[r]
        started = true
      }
      return rows
    }

    const renderedLines = lines.map(renderLine)
    const rawW = Math.max(...renderedLines.map(r => r[0].length), 1)
    const rawH = Math.max(5, renderedLines.length * 6 - 1)
    if (rawW > 128) {
      return { ok: false, error: `Texto muy ancho (${rawW} cols, maximo 128). Usa "/" para dividir en lineas` }
    }
    if (rawH > 48) {
      return { ok: false, error: `Demasiadas lineas (${renderedLines.length}, maximo alto 48 bloques)` }
    }

    const nextCells: string[] = []
    renderedLines.forEach((lineRows, lineIdx) => {
      const lineW = lineRows[0].length
      const padLeft = Math.floor((rawW - lineW) / 2)
      const rowOffset = lineIdx * 6
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < lineW; c++) {
          if (lineRows[r][c] === '#') nextCells.push(`${padLeft + c},${rowOffset + r}`)
        }
      }
    })

    if (!nextCells.length) {
      return { ok: false, error: 'No se generaron bloques; usa letras, numeros o simbolos comunes' }
    }
    if (nextCells.length > 1500) {
      return { ok: false, error: `Demasiados bloques (${nextCells.length}, maximo 1500 por obra)` }
    }
    return { ok: true, width: rawW, height: rawH, cells: nextCells, normalized: cleaned }
  }

  const applyTextToBuildGrid = (rawText?: string, silent = false) => {
    const input = rawText !== undefined ? rawText : buildText
    const res = buildTextToPixels(input)
    if (!res.ok) {
      if (!silent) notify(res.error)
      return false
    }
    if (rawText !== undefined && !silent) setBuildText(rawText)
    setBuildSourceMode('text')
    setBuildWidth(res.width)
    setBuildHeight(res.height)
    setBuildCells(res.cells)
    if (!silent) {
      notify(`Texto cargado (${res.width}x${res.height}, ${res.cells.length} bloques)`)
    }
    return true
  }

  const toggleBuildCell = (col: number, row: number, mode?: 'paint' | 'erase') => {
    setBuildSourceMode('manual')
    const key = `${col},${row}`
    setBuildCells((prev) => {
      const has = prev.includes(key)
      const shouldAdd = mode ? mode === 'paint' : !has
      if (shouldAdd && !has) return [...prev, key]
      if (!shouldAdd && has) return prev.filter(k => k !== key)
      return prev
    })
  }

  const handleScaffoldClimb = async () => {
    const block = buildBlock.trim().toLowerCase().replace(/^minecraft:/, '') || 'cobblestone'
    const scaffoldBlock = buildScaffoldBlock.trim().toLowerCase().replace(/^minecraft:/, '') || 'auto'
    const r = await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account: selectedAccount,
        all: buildAllBots,
        action: 'scaffoldClimb',
        heightOffset: Math.max(1, buildHeightOffset),
        block,
        scaffoldBlock,
        clearObstacles: buildClearObstacles,
        intervalMs: buildIntervalMs
      })
    })
    const d = await r.json()
    if (!d.ok && !buildAllBots) {
      notify(d.error || 'No se pudo iniciar la subida con scaffold')
    } else if (buildAllBots && Array.isArray(d.results)) {
      const okCount = d.results.filter((x: { ok?: boolean }) => x.ok).length
      const firstErr = d.results.find((x: { ok?: boolean; error?: string }) => !x.ok)?.error
      notify(okCount > 0
        ? `Scaffold iniciado en ${okCount}/${d.results.length} bots (+${Math.max(1, buildHeightOffset)} bloques)`
        : (firstErr || 'Ningun bot pudo iniciar la subida'))
    } else {
      notify(`Subiendo ${Math.max(1, buildHeightOffset)} bloques con scaffold (${d.scaffoldBlock || scaffoldBlock})`)
    }
    await fetchBots()
    await fetchDetail(selectedAccount)
  }

  const handleStartPixelBuild = async () => {
    const block = buildBlock.trim().toLowerCase().replace(/^minecraft:/, '') || 'cobblestone'
    const scaffoldBlock = buildScaffoldBlock.trim().toLowerCase().replace(/^minecraft:/, '') || 'auto'
    let activeWidth = buildWidth
    let activeHeight = buildHeight
    let activeCellStrings = buildCells
    if (buildSourceMode === 'text' && buildText.trim()) {
      const textRes = buildTextToPixels(buildText)
      if (!textRes.ok) {
        notify(textRes.error)
        return
      }
      activeWidth = textRes.width
      activeHeight = textRes.height
      activeCellStrings = textRes.cells
      setBuildWidth(activeWidth)
      setBuildHeight(activeHeight)
      setBuildCells(activeCellStrings)
    }
    const parsedCells = activeCellStrings
      .map((k) => {
        const [c, r] = k.split(',').map(Number)
        return { col: c, row: r }
      })
      .filter(c => Number.isFinite(c.col) && Number.isFinite(c.row) && c.col >= 0 && c.col < activeWidth && c.row >= 0 && c.row < activeHeight)
    if (!parsedCells.length) {
      notify('Escribe un texto, dibuja o elige un preset con al menos 1 bloque encendido')
      return
    }
    const r = await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account: selectedAccount,
        all: buildAllBots,
        action: 'buildPixels',
        width: activeWidth,
        height: activeHeight,
        cells: parsedCells,
        block,
        scaffoldBlock,
        heightOffset: buildHeightOffset,
        useScaffold: buildUseScaffold,
        clearObstacles: buildClearObstacles,
        intervalMs: buildIntervalMs
      })
    })
    const d = await r.json()
    if (!d.ok && !buildAllBots) {
      notify(d.error || 'No se pudo iniciar la construccion')
    } else if (buildAllBots && Array.isArray(d.results)) {
      const okCount = d.results.filter((x: { ok?: boolean }) => x.ok).length
      const firstErr = d.results.find((x: { ok?: boolean; error?: string }) => !x.ok)?.error
      notify(okCount > 0
        ? `Constructor iniciado en ${okCount}/${d.results.length} bots (${parsedCells.length} bloques desde +${buildHeightOffset}b)`
        : (firstErr || 'Ningun bot pudo construir'))
    } else {
      notify(`Constructor iniciado (${selectedAccount}): subir +${buildHeightOffset}b y construir ${parsedCells.length} bloques`)
    }
    await fetchBots()
    await fetchDetail(selectedAccount)
  }

  const handleCancelPixelBuild = async () => {
    await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account: selectedAccount,
        all: buildAllBots,
        action: 'cancelPixelBuild'
      })
    })
    notify('Construccion cancelada')
    await fetchBots()
    await fetchDetail(selectedAccount)
  }

  const handleDeliverOres = async (all: boolean, targetAccount?: string) => {
    const acc = targetAccount || selectedAccount
    await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: acc, action: 'deliverOres', all })
    })
    notify((all ? 'Todos los bots' : acc) + ' regresando para entregarte los minerales')
    await fetchBots()
  }

  const handleDropAllToMe = async (all: boolean, targetAccount?: string) => {
    const acc = targetAccount || selectedAccount
    const r = await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: acc, action: 'dropAll', all })
    })
    const d = await r.json()
    if (!all && d && d.ok === false) {
      notify(d.error || 'Bot desconectado')
      return
    }
    notify((all ? 'Todos los bots' : acc) + ' soltando todo el inventario hacia ti')
    await fetchBots()
    await fetchDetail(acc)
  }

  const handleCancelDropAll = async (targetAccount: string) => {
    await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: targetAccount, action: 'cancelDropAll' })
    })
    notify('Entrega cancelada para ' + targetAccount)
    await fetchBots()
  }

  const handleDropSlot = async (targetAccount: string, slot: number, itemName: string) => {
    const r = await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: targetAccount, action: 'dropSlot', slot })
    })
    const d = await r.json()
    if (!d.ok) {
      notify(d.error || 'No se pudo soltar el item')
      return
    }
    notify(targetAccount + ': soltando ' + itemName + ' hacia ti')
    setTimeout(() => {
      fetchBots()
      fetchDetail(targetAccount)
    }, 220)
  }

  const handleToggleTpMineAll = async (enabled: boolean) => {
    setTpMine(enabled)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...companionPayload(), tpMine: enabled, applyToAll: true })
    })
    notify(enabled ? 'TP-Mine autonomo ACTIVADO en todos los bots' : 'TP-Mine autonomo desactivado')
    await fetchBots()
  }

  const handleScanOres = async () => {
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...companionPayload(), applyToAll: true })
    })
    const r = await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, action: 'scanOres' })
    })
    const d = await r.json()
    if (!d.ok) {
      notify(d.error || 'Bot desconectado')
      return
    }
    const first = Array.isArray(d.ores) && d.ores[0]
    notify(
      `Escaneo (${selectedAccount}): ${d.foundCount ?? 0} menas encontradas en ${d.chunkCount ?? 0} chunks / ${d.subchunkCount ?? 0} subchunks` +
      (first ? ` · Mas cercana: ${first.name} (${first.x}, ${first.y}, ${first.z})` : '')
    )
    await fetchDetail(selectedAccount)
  }

  const handleCopyCode = (code: string) => {
    navigator.clipboard?.writeText(code)
    setCopiedCode(code)
    setTimeout(() => setCopiedCode(null), 2000)
  }

  const handleHuntPlayer = async (playerName: string) => {
    const next = huntPlayer.toLowerCase() === playerName.toLowerCase() ? '' : playerName
    setHuntPlayer(next)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        huntPlayer: next,
        huntFly,
        huntMapSize,
        attack: true,
        tpAura: true,
        applyToAll: true
      })
    })
    notify(next ? ('Barriendo mapa ' + huntMapSize + 'x' + huntMapSize + ' para cazar a ' + next) : 'Caza manual desactivada')
    await fetchBots()
    await fetchPlayers()
  }

  const handleSaveHuntSettings = async (nextFly: boolean, nextSize: number) => {
    setHuntFly(nextFly)
    setHuntMapSize(nextSize)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ huntFly: nextFly, huntMapSize: nextSize, applyToAll: true })
    })
    await fetchBots()
  }

  const handleSaveExcludeOnly = async () => {
    const cleaned = excludeText
      .split(',')
      .map(s => s.replace(/^[@\s]+/, '').replace(/[:;,\s]+$/g, '').trim())
      .filter(Boolean)
    setExcludeText(cleaned.join(', '))
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exclude: cleaned, applyToAll: true })
    })
    await fetchBots()
    await fetchPlayers()
    notify(cleaned.length ? ('Amigos excluidos guardados: ' + cleaned.join(', ')) : 'Lista de amigos excluidos vaciada')
  }

  const handleToggleExcludePlayer = async (playerName: string) => {
    const cleanTarget = playerName.replace(/^[@\s]+/, '').replace(/[:;,\s]+$/g, '').trim()
    const baseSource = excludeText.trim()
      ? excludeText.split(',').map(s => s.replace(/^[@\s]+/, '').replace(/[:;,\s]+$/g, '').trim()).filter(Boolean)
      : (detail?.companion.exclude || [])
    const exists = baseSource.some(n => n.toLowerCase() === cleanTarget.toLowerCase())
    const nextList = exists
      ? baseSource.filter(n => n.toLowerCase() !== cleanTarget.toLowerCase())
      : [...baseSource, cleanTarget]
    const nextText = nextList.join(', ')
    setExcludeText(nextText)
    await fetch('/api/companion/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exclude: nextList, applyToAll: true })
    })
    notify((exists ? 'Removido de aliados: ' : 'Agregado como aliado (excluido): ') + cleanTarget)
    await fetchBots()
    await fetchPlayers()
  }

  const handleTpaPlayer = async (playerName: string) => {
    await fetch('/api/bot/tpa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: playerName, all: true })
    })
    notify('/tpa sincronizado enviado hacia ' + playerName)
  }

  const handleScanStashes = async () => {
    try {
      const r = await fetch('/api/findings/scan', { method: 'POST' })
      const d = await r.json()
      if (d.ok) {
        if (Array.isArray(d.findings)) setFindings(d.findings)
        notify(`SMStashFinder: ${d.totalClusters ?? 0} zonas activas (+${d.added ?? 0} nuevas) · Total ${d.findings?.length ?? findings.length}`)
      } else {
        notify(d.error || 'No se pudo escanear stashes')
      }
    } catch {
      notify('Error de red al escanear stashes')
    }
  }

  const handleClearFindings = async () => {
    try {
      const r = await fetch('/api/findings/clear', { method: 'POST' })
      const d = await r.json()
      if (d.ok) {
        setFindings([])
        notify('Lista de hallazgos limpiada')
      } else {
        notify(d.error || 'No se pudo limpiar la lista de hallazgos')
      }
    } catch {
      notify('Error de red al limpiar hallazgos')
    }
  }

  const handleDeleteFinding = async (id: string) => {
    try {
      const r = await fetch('/api/findings/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      })
      const d = await r.json()
      if (d.ok && Array.isArray(d.findings)) setFindings(d.findings)
      else if (!d.ok) notify(d.error || 'No se pudo eliminar el hallazgo')
    } catch {
      notify('Error de red al eliminar hallazgo')
    }
  }

  const handleGoToFinding = async (item: StashFindingItem, allBots = false) => {
    try {
      const r = await fetch('/api/bot/goto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account: selectedAccount,
          all: allBots,
          x: item.x,
          y: item.y,
          z: item.z,
          fly: huntFly || tpAuraFly
        })
      })
      const d = await r.json()
      if (!d.ok) {
        notify(d.error || 'No se pudo enviar al bot (verifica que esté conectado)')
        return
      }
      notify(`${allBots ? 'Escuadrón' : selectedAccount} yendo a (${item.x}, ${item.y}, ${item.z})`)
      await fetchBots()
    } catch {
      notify('Error de red al enviar navegación')
    }
  }

  const handleExportFindingsJson = () => {
    const blob = new Blob([JSON.stringify(findings, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `sm-hallazgos-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const findingsStats = useMemo(() => {
    let stashes = 0
    let spawners = 0
    let bases = 0
    let ores = 0
    let players = 0
    for (const f of findings) {
      if (f.category === 'stash') stashes += 1
      else if (f.category === 'spawner') spawners += 1
      else if (f.category === 'base' || f.category === 'valuable') bases += 1
      else if (f.category === 'ore') ores += 1
      else if (f.category === 'player') players += 1
    }
    return { total: findings.length, stashes, spawners, bases, ores, players }
  }, [findings])

  const filteredFindings = useMemo(() => {
    const q = findingsQuery.trim().toLowerCase()
    return findings.filter((f) => {
      if (findingsCategory === 'bases') {
        if (f.category !== 'base' && f.category !== 'valuable') return false
      } else if (findingsCategory !== 'all' && f.category !== findingsCategory) {
        return false
      }
      if (!q) return true
      const coordsStr = `${f.x} ${f.y} ${f.z} ${f.x},${f.y},${f.z}`
      return (
        String(f.title || '').toLowerCase().includes(q) ||
        String(f.foundBy || '').toLowerCase().includes(q) ||
        String(f.foundByName || '').toLowerCase().includes(q) ||
        coordsStr.includes(q)
      )
    })
  }, [findings, findingsCategory, findingsQuery])

  const filteredPlayers = useMemo(() => {
    const q = playerQuery.trim().toLowerCase()
    return serverPlayers.filter((p) => {
      if (onlyInRangePlayers && !p.inRange) return false
      if (!q) return true
      return p.name.toLowerCase().includes(q)
    })
  }, [serverPlayers, playerQuery, onlyInRangePlayers])

  const pendingAuthBots = useMemo(() => bots.filter(b => b.authCode && b.authCode.code), [bots])

  const radarEntities: RadarEntity[] = useMemo(() => {
    if (!detail) return []
    const items: RadarEntity[] = []
    detail.companion.knownPlayers.forEach((p) => {
      if (p.name.toLowerCase() === master.trim().toLowerCase()) return
      items.push({ rid: p.rid, label: p.name, kind: 'player', pos: p.pos })
    })
    detail.companion.nearbyEntities.forEach((e) => {
      items.push({ rid: e.rid, label: e.tipo.replace(/^minecraft:/, ''), kind: 'mob', pos: e.pos })
    })
    return items
  }, [detail, master])

  const onlineCount = bots.filter(b => b.status === 'joined' || b.status === 'teleporting' || b.status === 'done').length

  const readyAuthCount = bots.filter(b => b.hasCachedAuth).length

  const densityGap = themePrefs.density === 'compact' ? 'gap-3.5' : themePrefs.density === 'spacious' ? 'gap-7' : 'gap-5'
  const panelPad = themePrefs.density === 'compact' ? 'p-4' : themePrefs.density === 'spacious' ? 'p-6' : 'p-5'
  const showAllSections = themePrefs.squadLayout === 'all-in-one'
  const showSection = (sec: SquadSection) => showAllSections || squadSection === sec

  if (appMode === 'launcher') {
    return (
      <div className="min-h-screen vs-aurora-bg text-zinc-100 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-4xl flex flex-col gap-7">
          <div className="flex flex-col items-center text-center gap-3">
            <div className="w-12 h-12 rounded-2xl vs-accent-gradient flex items-center justify-center shadow-lg">
              <Flame className="w-6 h-6 text-white" />
            </div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
              Vanish <span className="vs-hero-gradient-text">Suite</span>
            </h1>
            <p className="text-sm text-zinc-400 max-w-lg">
              Elige la plataforma que deseas operar: controlador multi-bot autónomo o proxy relay en vivo para tu propio cliente Minecraft Bedrock.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <button
              type="button"
              onClick={() => setAppMode('squad')}
              className="vs-glass-panel p-6 text-left flex flex-col justify-between gap-5 border border-white/10 hover:border-[var(--vs-accent)] transition-all group"
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="w-10 h-10 rounded-xl vs-accent-gradient flex items-center justify-center shadow">
                    <Users className="w-5 h-5 text-white" />
                  </span>
                  <span className="text-xs font-mono text-zinc-400 tabular-nums">{bots.length} cuentas</span>
                </div>
                <h2 className="font-display text-xl font-bold text-white group-hover:text-[var(--vs-accent)] transition-colors">
                  Vanish Squad
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Escuadrón de bots guardaespaldas autónomos con formación en U, TP-Mine con anti-asfixia, KillAura Modo Bestia, Radar, Cámara y Stash Finder.
                </p>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-white/[0.08] text-xs font-semibold text-white">
                <span>Abrir Vanish Squad</span>
                <Play className="w-4 h-4 text-[var(--vs-accent)]" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => setAppMode('proxy')}
              className="vs-glass-panel p-6 text-left flex flex-col justify-between gap-5 border border-white/10 hover:border-sky-400 transition-all group"
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="w-10 h-10 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center shadow">
                    <Wifi className="w-5 h-5 text-white" />
                  </span>
                  <span className="text-xs font-mono text-sky-300">Relay Bedrock</span>
                </div>
                <h2 className="font-display text-xl font-bold text-white group-hover:text-sky-300 transition-colors">
                  Vanish Proxy
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Proxy relay para jugar desde tu cliente con TP-Mine autónomo, KillAura + Modo Bestia (críticos forzados y blink), Fly corregido y Disabler Lifeboat/SML/SM.
                </p>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-white/[0.08] text-xs font-semibold text-white">
                <span>Abrir Vanish Proxy</span>
                <Play className="w-4 h-4 text-sky-400" />
              </div>
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen vs-aurora-bg text-zinc-100 flex flex-col">
      {/* Floating Glass Top Navigation Bar (estilo referencia en rojo cristal) */}
      <div className="sticky top-0 z-30 w-full max-w-[1460px] mx-auto px-4 lg:px-6 pt-3">
        <header className="vs-floating-nav px-4 lg:px-5 py-2.5 flex items-center justify-between gap-4">
          {/* Zona izquierda: Marca + Switcher Squad / Proxy */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setAppMode('launcher')}
              className="flex items-center gap-2.5 whitespace-nowrap shrink-0 text-left group"
              title="Volver al selector Vanish Squad / Vanish Proxy"
            >
              <span className="w-7 h-7 rounded-lg vs-accent-gradient flex items-center justify-center shadow-md shrink-0">
                <Flame className="w-4 h-4 text-white" />
              </span>
              <span className="font-display text-base lg:text-[17px] font-bold tracking-tight text-white">
                {appMode === 'proxy' ? 'Vanish Proxy' : (themePrefs.panelTitle.trim() || 'Vanish Squad')}
              </span>
            </button>

            <div className="inline-flex items-center rounded-lg border border-white/10 bg-black/35 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setAppMode('squad')}
                className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap ${
                  appMode === 'squad' ? 'vs-accent-btn text-white' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Vanish Squad
              </button>
              <button
                type="button"
                onClick={() => setAppMode('proxy')}
                className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap ${
                  appMode === 'proxy' ? 'bg-sky-600 text-white' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Vanish Proxy
              </button>
            </div>
          </div>

          {/* Zona central: Navegacion limpia en una sola linea (solo en Squad) */}
          {appMode === 'squad' ? (
            <nav className="flex items-center gap-1 sm:gap-1.5 text-xs lg:text-[13px] font-medium overflow-x-auto py-0.5">
              {([
                ['squad', 'Escuadrón', null],
                ['findings', `Hallazgos (${findings.length})`, MapPin],
                ['camera', 'Cámara', Camera],
                ['players', `Jugadores (${serverPlayers.length})`, null],
                ['radar', 'Radar', null],
                ['console', 'Consola', null]
              ] as const).map(([key, label, Icon]) => {
                const active = activeTab === key
                return (
                  <button
                    key={key}
                    onClick={() => setActiveTab(key)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg whitespace-nowrap shrink-0 transition-all ${active ? 'bg-white/[0.09] text-white border border-white/[0.12]' : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] border border-transparent'}`}
                  >
                    {Icon && <Icon className="w-3.5 h-3.5 text-[var(--vs-accent)]" />}
                    <span>{label}</span>
                  </button>
                )
              })}
            </nav>
          ) : (
            <div className="hidden md:flex items-center gap-2 text-xs text-zinc-400">
              <span>Modo Relay en Vivo · TP-Mine · KillAura Bestia · Fly · Disabler</span>
            </div>
          )}

          {/* Zona derecha: Personalizar + CTA principal rojo */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCustomizerOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0 transition-colors"
              title="Personalizar colores rojo, cristal y orden del panel"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
              <span className="hidden sm:inline">Personalizar</span>
            </button>

            {appMode === 'squad' && (
              readyAuthCount > 0 ? (
                <button
                  onClick={() => handleStartAll(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg vs-accent-btn text-white text-xs font-semibold whitespace-nowrap shrink-0 tabular-nums"
                >
                  <Play className="w-3.5 h-3.5" />
                  Conectar listas ({readyAuthCount})
                </button>
              ) : (
                <button
                  onClick={() => handleStartAll(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg vs-accent-btn text-white text-xs font-semibold whitespace-nowrap shrink-0 tabular-nums"
                >
                  <Play className="w-3.5 h-3.5" />
                  Conectar todos ({bots.length})
                </button>
              )
            )}
          </div>
        </header>
      </div>

      {appMode === 'proxy' ? (
        <VanishProxyPage />
      ) : (
      /* Contenedor principal de Vanish Squad */
      <div className={`flex-1 w-full max-w-[1460px] mx-auto px-4 lg:px-6 py-5 flex flex-col lg:flex-row ${densityGap}`}>
        {/* Sidebar de cuentas y conexion (personalizable) */}
        {themePrefs.showSidebar && (
          <aside className={`w-full lg:w-72 vs-glass-panel ${panelPad} flex flex-col gap-5 shrink-0 lg:sticky lg:top-20 lg:self-start lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto`}>
            <div>
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-display text-xs font-semibold text-zinc-200 tracking-wide tabular-nums">
                  Cuentas ({onlineCount}/{bots.length} en línea)
                </h2>
                <a
                  href="/api/export-zip"
                  className="inline-flex items-center gap-1 text-xs text-[var(--vs-accent)] hover:underline whitespace-nowrap shrink-0"
                  title="Descargar archivos corregidos para Windows"
                >
                  <Download className="w-3.5 h-3.5" />
                  ZIP local
                </a>
              </div>

              <div className="flex flex-col gap-1.5">
                {bots.map((b) => {
                  const meta = STATUS_META[b.status] || STATUS_META.offline
                  const isSelected = b.account === selectedAccount
                  const isRunning = b.status !== 'offline' && b.status !== 'error'
                  return (
                    <div
                      key={b.account}
                      onClick={() => setSelectedAccount(b.account)}
                      className={`rounded-xl border px-3 py-2.5 cursor-pointer transition-all ${isSelected ? 'vs-accent-pill' : 'border-white/[0.07] bg-black/40 hover:border-white/20'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-white truncate">{b.account}</span>
                            <span className="text-xs font-mono text-zinc-500 tabular-nums">#{b.slotIndex + 1}</span>
                          </div>
                          <div className="text-xs text-zinc-400 truncate mt-0.5">
                            <span className={meta.colorClass}>{meta.label}</span>
                            <span className="mx-1.5 text-zinc-600">·</span>
                            <span className="font-mono">{b.profile?.name || (b.hasCachedAuth ? 'Sesión guardada' : 'Sin auth')}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => {
                              setSelectedAccount(b.account)
                              setActiveTab('camera')
                            }}
                            className="p-1.5 rounded-lg bg-white/[0.05] text-zinc-300 hover:bg-white/[0.12] hover:text-white transition-colors shrink-0"
                            title="Capturar cámara / jugar"
                          >
                            <Camera className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => {
                              if (isRunning) handleStopOne(b.account)
                              else handleStartOne(b.account)
                            }}
                            className={`p-1.5 rounded-lg text-xs font-medium transition-colors shrink-0 ${isRunning ? 'bg-rose-950/80 text-rose-300 hover:bg-rose-900' : 'bg-white/[0.06] text-zinc-200 hover:bg-white/[0.14]'}`}
                            title={isRunning ? 'Detener' : 'Conectar'}
                          >
                            {isRunning ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            onClick={() => handleRemoveAccount(b.account)}
                            className={`px-1.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors shrink-0 ${confirmRemove === b.account ? 'bg-rose-600 text-white' : 'bg-white/[0.04] text-zinc-400 hover:bg-rose-950/80 hover:text-rose-300'}`}
                            title={confirmRemove === b.account ? 'Pulsa otra vez para quitar' : 'Quitar cuenta permanentemente'}
                          >
                            {confirmRemove === b.account ? 'Quitar?' : <Trash2 className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={newAccount}
                  onChange={(e) => setNewAccount(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddAccount()}
                  placeholder="bot3, bot4, bot5..."
                  className="vs-input flex-1 min-w-0 px-3 py-2 text-xs"
                />
                <button
                  onClick={handleAddAccount}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-white whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Agregar
                </button>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  onClick={handleVerifyAllCookies}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg border border-emerald-500/30 bg-emerald-950/30 hover:bg-emerald-900/40 text-[11px] font-medium text-emerald-300 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Verificar cookies
                </button>
                <button
                  onClick={handleCleanUnlinked}
                  className={`inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg border text-[11px] font-medium whitespace-nowrap transition-colors ${confirmCleanUnlinked ? 'border-rose-500 bg-rose-600 text-white' : 'border-white/[0.09] bg-white/[0.04] hover:bg-rose-950/40 text-zinc-300'}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {confirmCleanUnlinked ? 'Confirmar?' : 'Limpiar sin Xbox'}
                </button>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg vs-accent-btn text-[11px] font-semibold text-white whitespace-nowrap cursor-pointer">
                  <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                  Importar .json
                  <input
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      handleImportLocalBackup(e.target.files?.[0] || null)
                      e.target.value = ''
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={handleDownloadLocalBackup}
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-red-900/50 bg-red-950/35 hover:bg-red-900/50 text-[11px] font-medium text-zinc-100 whitespace-nowrap transition-colors"
                  title="Descargar respaldo .json"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  Exportar .json
                </button>
              </div>
            </div>

            <div className="border-t border-white/[0.08] pt-4 flex flex-col gap-3">
              <h2 className="font-display text-xs font-semibold text-zinc-200 tracking-wide">Destino y jugador</h2>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Servidor Bedrock</label>
                <div className="flex gap-2">
                  <input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    className="vs-input flex-1 min-w-0 px-2.5 py-2 text-xs font-mono"
                  />
                  <input
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    className="vs-input w-20 px-2.5 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Transferencia</label>
                  <input
                    value={transferTarget}
                    onChange={(e) => setTransferTarget(e.target.value)}
                    className="vs-input w-full px-2.5 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Tu usuario (Amo)</label>
                  <input
                    value={master}
                    onChange={(e) => setMaster(e.target.value)}
                    className="vs-input w-full px-2.5 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={handlePingServer}
                  disabled={pingLoading}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0"
                >
                  <Wifi className="w-3.5 h-3.5" />
                  {pingLoading ? 'Probando...' : 'Probar servidor'}
                </button>
                <button
                  onClick={handleStopAll}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-rose-500/35 bg-rose-950/40 hover:bg-rose-900/60 text-xs font-medium text-rose-200 whitespace-nowrap shrink-0"
                >
                  <Square className="w-3.5 h-3.5" />
                  Detener
                </button>
              </div>

              {pingInfo && (
                <div className="text-xs text-zinc-300 vs-glass-sub p-2.5">
                  {pingInfo.ok ? (
                    <>
                      <div className="font-semibold text-emerald-400">Servidor en línea</div>
                      <div className="font-mono text-zinc-400 mt-1">
                        v{pingInfo.version} · {pingInfo.playersOnline}/{pingInfo.playersMax} jugadores
                      </div>
                    </>
                  ) : (
                    <div className="text-rose-400">{pingInfo.error || 'Sin respuesta UDP'}</div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}

        {/* Area principal */}
        <main className={`flex-1 min-w-0 flex flex-col ${densityGap}`}>
          {feedback && (
            <div className="vs-glass-panel border-[rgba(var(--vs-accent-rgb),0.45)] px-4 py-2.5 text-xs sm:text-sm text-white flex items-center justify-between gap-2">
              <span>{feedback}</span>
              <button onClick={() => setFeedback(null)} className="text-zinc-400 hover:text-white text-xs">Cerrar</button>
            </div>
          )}

          {/* Banner de codigos Xbox pendientes */}
          {pendingAuthBots.length > 0 && (
            <section className={`vs-glass-panel border-amber-500/40 ${panelPad} flex flex-col gap-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-amber-300">
                  Autenticación Microsoft requerida
                </h2>
                <span className="text-xs text-amber-200/80">
                  Abre cada link en una ventana de Incógnito distinta con una cuenta Microsoft gratuita diferente
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {pendingAuthBots.map((b) => (
                  <div key={b.account} className="vs-glass-sub border-amber-500/30 p-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs text-zinc-400">
                        Cuenta <span className="text-white font-semibold">{b.account}</span>
                      </div>
                      <div className="text-xl font-mono font-bold tracking-wider text-amber-300 mt-0.5">
                        {b.authCode?.code}
                      </div>
                      <a
                        href={b.authCode?.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-[var(--vs-accent)] hover:underline mt-1"
                      >
                        {b.authCode?.url}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <button
                      onClick={() => b.authCode?.code && handleCopyCode(b.authCode.code)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-white whitespace-nowrap shrink-0"
                    >
                      {copiedCode === b.authCode?.code ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedCode === b.authCode?.code ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {activeTab === 'squad' && (
            <>
              {/* Cabecera del espacio Escuadron + Sub-navegacion ordenada */}
              <section className={`vs-glass-panel ${panelPad} flex flex-col gap-3.5`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="font-display text-lg lg:text-xl font-bold tracking-tight text-white">
                      Centro de mando <span className="vs-hero-gradient-text">{themePrefs.panelTitle.trim() || 'Vanish Squad'}</span>
                    </h1>
                    <p className="text-xs text-zinc-400 mt-0.5 font-mono tabular-nums">
                      {onlineCount}/{bots.length} activos · Bot: {selectedAccount || '—'} · Servidor: {host}:{port} · Amo: {master}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => setThemePrefs(p => ({ ...p, squadLayout: p.squadLayout === 'organized' ? 'all-in-one' : 'organized' }))}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-300 whitespace-nowrap shrink-0"
                      title="Alternar entre secciones ordenadas o todo en una página"
                    >
                      <Layers className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
                      {themePrefs.squadLayout === 'organized' ? 'Vista ordenada' : 'Todo apilado'}
                    </button>
                    {!themePrefs.showSidebar && (
                      <button
                        onClick={() => setThemePrefs(p => ({ ...p, showSidebar: true }))}
                        className="px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0"
                      >
                        Mostrar barra lateral
                      </button>
                    )}
                    <button
                      onClick={() => handleTransfer(true)}
                      className="px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0"
                    >
                      /transfer todos
                    </button>
                    <button
                      onClick={() => handleTpa(true)}
                      className="px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0"
                    >
                      /tpa todos
                    </button>
                    <button
                      onClick={handleStopAll}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-950/45 hover:bg-rose-900/60 text-xs font-semibold text-rose-200 whitespace-nowrap shrink-0"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Detener todos
                    </button>
                  </div>
                </div>

                {/* Selector limpio de secciones para evitar el desorden */}
                {themePrefs.squadLayout === 'organized' && (
                  <div className="flex items-center gap-1.5 pt-2 border-t border-white/[0.07] overflow-x-auto">
                    {([
                      ['overview', 'General y control', Users],
                      ['combat', 'Combate y formación', Shield],
                      ['tpmine', 'TP-Mine autónomo', Pickaxe],
                      ['constructor', 'Bot Constructor', Hammer],
                      ['inventory', 'Inventarios en vivo', Package]
                    ] as const).map(([key, label, Icon]) => {
                      const active = squadSection === key
                      return (
                        <button
                          key={key}
                          onClick={() => setSquadSection(key)}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${active ? 'vs-accent-pill shadow-sm' : 'border-white/[0.07] bg-black/30 text-zinc-400 hover:text-zinc-200 hover:border-white/20'}`}
                        >
                          <Icon className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* Si el usuario oculto la barra lateral, mostramos un acceso compacto al servidor/amo aqui */}
              {!themePrefs.showSidebar && showSection('overview') && (
                <section className={`vs-glass-panel ${panelPad} grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end`}>
                  <div className="lg:col-span-2">
                    <label className="block text-xs text-zinc-400 mb-1">Servidor Bedrock (Host : Puerto)</label>
                    <div className="flex gap-2">
                      <input value={host} onChange={(e) => setHost(e.target.value)} className="vs-input flex-1 px-2.5 py-2 text-xs font-mono" />
                      <input value={port} onChange={(e) => setPort(e.target.value)} className="vs-input w-20 px-2.5 py-2 text-xs font-mono" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Transferencia</label>
                    <input value={transferTarget} onChange={(e) => setTransferTarget(e.target.value)} className="vs-input w-full px-2.5 py-2 text-xs font-mono" />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Tu usuario (Amo)</label>
                    <input value={master} onChange={(e) => setMaster(e.target.value)} className="vs-input w-full px-2.5 py-2 text-xs font-mono" />
                  </div>
                  <div className="flex gap-2">
                    <button onClick={handlePingServer} disabled={pingLoading} className="flex-1 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-white">
                      {pingLoading ? '...' : 'Probar'}
                    </button>
                    <button onClick={() => handleStartAll(false)} className="flex-1 px-3 py-2 rounded-lg vs-accent-btn text-xs font-semibold text-white">
                      Conectar
                    </button>
                  </div>
                </section>
              )}

              {/* SECCION 1: GENERAL Y CONTROL */}
              {showSection('overview') && (
                <>
                  {/* Respaldo permanente en Google Drive (ocultable desde Personalizar) */}
                  {themePrefs.showDriveBanner && (
                    <section className={`vs-glass-panel ${panelPad} flex flex-wrap items-center justify-between gap-4`}>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <CloudUpload className="w-4 h-4 text-[var(--vs-accent)] shrink-0" />
                          <h2 className="font-display text-sm font-semibold text-white">
                            Respaldo permanente de cookies en Google Drive
                          </h2>
                          <span className="text-zinc-600">·</span>
                          <span className="text-xs font-mono text-emerald-400 tabular-nums">
                            {bots.filter(b => b.hasCachedAuth).length} listas ({bots.filter(b => b.hasCachedAuth).map(b => b.profile?.name || b.account).join(', ') || 'ninguna'})
                          </span>
                        </div>
                        <div className="text-xs text-zinc-400">
                          {driveNeedsAuth || !driveToken ? (
                            <span>Conecta tu Google Drive para guardar y restaurar tus cookies Xbox/Bedrock aunque se reinicie el servidor.</span>
                          ) : (
                            <span className="flex flex-wrap items-center gap-2">
                              <span>Google: <span className="font-mono text-zinc-200">{driveUser?.email || 'Conectado'}</span></span>
                              <span className="text-zinc-600">·</span>
                              {driveBackupMeta ? (
                                <span className="text-emerald-400">
                                  Respaldo en Drive encontrado ({driveBackupMeta.modifiedTime ? new Date(driveBackupMeta.modifiedTime).toLocaleString() : 'listo'})
                                </span>
                              ) : (
                                <span className="text-amber-300">Aún no has guardado respaldo en Google Drive</span>
                              )}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          onClick={handleDownloadLocalBackup}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 text-xs font-medium whitespace-nowrap"
                          title="Descargar respaldo JSON a tu dispositivo"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Descargar .json
                        </button>
                        <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 text-xs font-medium whitespace-nowrap cursor-pointer">
                          <CloudUpload className="w-3.5 h-3.5" />
                          Importar .json
                          <input
                            type="file"
                            accept=".json,application/json"
                            className="hidden"
                            onChange={(e) => {
                              handleImportLocalBackup(e.target.files?.[0] || null)
                              e.target.value = ''
                            }}
                          />
                        </label>

                        {driveNeedsAuth || !driveToken ? (
                          <button
                            type="button"
                            onClick={handleGoogleSignIn}
                            disabled={driveLoggingIn}
                            className="gsi-material-button"
                          >
                            <div className="gsi-material-button-content-wrapper">
                              <div className="gsi-material-button-icon">
                                <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                                  <path fill="none" d="M0 0h48v48H0z" />
                                </svg>
                              </div>
                              <span className="gsi-material-button-contents">
                                {driveLoggingIn ? 'Conectando...' : 'Sign in with Google'}
                              </span>
                            </div>
                          </button>
                        ) : (
                          <>
                            <button
                              onClick={handleSaveCookiesToDrive}
                              disabled={driveBusy}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg vs-accent-btn disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                            >
                              <CloudUpload className="w-3.5 h-3.5" />
                              Guardar en Drive
                            </button>
                            <button
                              onClick={handleRestoreCookiesFromDrive}
                              disabled={driveBusy}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-500/35 bg-emerald-950/40 hover:bg-emerald-900/50 disabled:opacity-50 text-emerald-200 text-xs font-semibold whitespace-nowrap"
                            >
                              <CloudDownload className="w-3.5 h-3.5" />
                              Restaurar
                            </button>
                            <button
                              onClick={handleGoogleSignOut}
                              disabled={driveBusy}
                              title="Cerrar sesión de Google Drive"
                              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-300 text-xs"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>

                      {driveEnableUrl && (
                        <div className="w-full vs-glass-sub border-amber-500/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
                          <span>
                            La API de Google Drive está desactivada en tu proyecto de Google Cloud. Abre el enlace, pulsa <span className="font-semibold">Habilitar / Enable</span>, espera ~1 minuto y vuelve a intentar.
                          </span>
                          <a
                            href={driveEnableUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold whitespace-nowrap shrink-0"
                          >
                            Habilitar Google Drive API
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      )}
                    </section>
                  )}

                  {/* Tabla de estado del escuadron + Control directo en grid equilibrado */}
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                    <section className="xl:col-span-8 vs-glass-panel overflow-hidden flex flex-col">
                      <div className="px-5 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Users className="w-4 h-4 text-[var(--vs-accent)]" />
                          <h2 className="font-display text-sm font-semibold text-white">Estado del escuadrón</h2>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => handleStartAll(false)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg vs-accent-btn text-xs font-semibold text-white whitespace-nowrap shrink-0 tabular-nums"
                          >
                            <Play className="w-3.5 h-3.5" />
                            Todos ({bots.length})
                          </button>
                          <button
                            onClick={handleStopAll}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-950/40 hover:bg-rose-900/60 text-xs font-semibold text-rose-200 whitespace-nowrap shrink-0"
                          >
                            <Square className="w-3.5 h-3.5" />
                            Detener
                          </button>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-white/[0.08] text-zinc-400">
                              <th className="py-2.5 px-4 font-medium">Cuenta</th>
                              <th className="py-2.5 px-4 font-medium">Estado</th>
                              <th className="py-2.5 px-4 font-medium">Posición (pies)</th>
                              <th className="py-2.5 px-4 font-medium">Terreno</th>
                              <th className="py-2.5 px-4 font-medium text-right">HP / Hambre</th>
                              <th className="py-2.5 px-4 font-medium">Última acción</th>
                              <th className="py-2.5 px-4 font-medium text-right">Acciones</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/[0.06]">
                            {bots.map((b) => {
                              const meta = STATUS_META[b.status] || STATUS_META.offline
                              const pos = b.companion.botPos
                              return (
                                <tr
                                  key={b.account}
                                  onClick={() => setSelectedAccount(b.account)}
                                  className={`cursor-pointer transition-colors ${b.account === selectedAccount ? 'bg-[rgba(var(--vs-accent-rgb),0.1)]' : 'hover:bg-white/[0.03]'}`}
                                >
                                  <td className="py-3 px-4 font-semibold text-white whitespace-nowrap">
                                    {b.account}
                                    <span className="ml-2 font-mono font-normal text-zinc-500">#{b.slotIndex + 1}</span>
                                    {b.companion.deviceInfo?.label && (
                                      <span className="ml-2 font-mono text-[10px] font-normal text-zinc-400">
                                        {b.companion.deviceInfo.label}
                                      </span>
                                    )}
                                  </td>
                                  <td className={`py-3 px-4 font-medium whitespace-nowrap ${meta.colorClass}`}>
                                    {meta.label}
                                  </td>
                                  <td className="py-3 px-4 font-mono text-zinc-300 whitespace-nowrap">
                                    {pos ? `${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)}` : '—'}
                                  </td>
                                  <td className="py-3 px-4 font-mono text-zinc-400 whitespace-nowrap">
                                    {b.companion.worldReady ? `${b.companion.chunkCount} ch` : 'Fallback'}
                                  </td>
                                  <td className="py-3 px-4 font-mono text-right text-zinc-200 whitespace-nowrap">
                                    {b.companion.botHealth}/20 · {b.companion.botHunger ?? 20}/20
                                  </td>
                                  <td className="py-3 px-4 text-zinc-400 max-w-[180px] truncate">
                                    {b.lastAction || '—'}
                                  </td>
                                  <td className="py-3 px-4 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                      <button
                                        onClick={() => {
                                          setSelectedAccount(b.account)
                                          setActiveTab('camera')
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 text-xs font-medium"
                                      >
                                        <Camera className="w-3 h-3 text-[var(--vs-accent)]" />
                                        Cámara
                                      </button>
                                      <button
                                        onClick={() => b.status === 'offline' || b.status === 'error' ? handleStartOne(b.account) : handleStopOne(b.account)}
                                        className="px-2 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200"
                                      >
                                        {b.status === 'offline' || b.status === 'error' ? 'Conectar' : 'Detener'}
                                      </button>
                                      <button
                                        onClick={() => handleRemoveAccount(b.account)}
                                        className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-xs font-medium transition-colors ${confirmRemove === b.account ? 'border-rose-500 bg-rose-600 text-white' : 'border-rose-500/30 bg-rose-950/30 hover:bg-rose-900/50 text-rose-200'}`}
                                        title="Quitar cuenta permanentemente"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        {confirmRemove === b.account ? 'Ok?' : 'Quitar'}
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    </section>

                    {/* Control directo compacto */}
                    <section className={`xl:col-span-4 vs-glass-panel ${panelPad} flex flex-col gap-4`}>
                      <div className="flex items-center justify-between">
                        <h2 className="font-display text-sm font-semibold text-white">
                          Control directo — {selectedAccount}
                        </h2>
                        <span className="text-xs font-mono text-zinc-400">
                          Correcciones: {detail?.companion.corrections ?? 0}
                        </span>
                      </div>

                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={rawCommand}
                          onChange={(e) => setRawCommand(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleSendRawCommand(false)}
                          placeholder="/tpaccept, /transfer sm39..."
                          className="vs-input flex-1 min-w-0 px-3 py-2 text-xs font-mono"
                        />
                        <button
                          onClick={() => handleSendRawCommand(false)}
                          className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-white whitespace-nowrap shrink-0"
                        >
                          <Send className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleSendRawCommand(true)}
                          className="px-3 py-2 rounded-lg vs-accent-btn text-xs font-semibold text-white whitespace-nowrap shrink-0"
                        >
                          Todos
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <button
                          onClick={() => handleTransfer(false)}
                          className="px-2.5 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 truncate"
                        >
                          /transfer {transferTarget}
                        </button>
                        <button
                          onClick={() => handleTpa(false)}
                          className="px-2.5 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 truncate"
                        >
                          /tpa {master}
                        </button>
                        <button
                          onClick={() => handleResetAuth(selectedAccount)}
                          className="px-2.5 py-2 rounded-lg border border-rose-500/35 bg-rose-950/35 hover:bg-rose-900/50 text-xs font-medium text-rose-200 whitespace-nowrap"
                        >
                          Cambiar Xbox
                        </button>
                      </div>

                      <div className="border-t border-white/[0.08] pt-3 flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-zinc-400">
                            Dispositivo emulado (anti-ban)
                          </span>
                          <span className="text-[11px] font-mono text-zinc-400 truncate">
                            {detail?.companion.deviceInfo?.deviceModel || 'Auto'}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <select
                            value={detail?.companion.deviceProfile || 'auto'}
                            onChange={(e) => handleChangeDeviceProfile(selectedAccount, e.target.value)}
                            className="vs-input px-2.5 py-1.5 text-xs"
                          >
                            <option value="auto">Auto (Mezclado)</option>
                            <option value="android">Android (Galaxy S24)</option>
                            <option value="ios">iPhone 15 Pro Max</option>
                            <option value="laptop">Laptop Windows 11</option>
                            <option value="switch">Nintendo Switch</option>
                            <option value="ps5">PlayStation 5</option>
                          </select>
                          <button
                            onClick={() => handleRotateDevice(selectedAccount, false)}
                            className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 whitespace-nowrap"
                            title="Generar nuevo UUID de hardware para esta cuenta"
                          >
                            <RefreshCw className="w-3 h-3" />
                            Rotar ID
                          </button>
                          <button
                            onClick={handleRenewTokens}
                            className="px-2.5 py-1.5 rounded-lg border border-emerald-500/35 bg-emerald-950/35 hover:bg-emerald-900/50 text-xs font-medium text-emerald-200 whitespace-nowrap"
                            title="Renovar cookies Microsoft y Xbox en segundo plano para todas las cuentas"
                          >
                            Renovar cookies
                          </button>
                        </div>
                      </div>

                      <div className="border-t border-white/[0.08] pt-3">
                        <div className="text-xs font-medium text-zinc-400 mb-2">
                          Jugadores visibles ({detail?.companion.knownPlayers.length ?? 0}) · Entidades ({detail?.companion.nearbyEntities.length ?? 0})
                        </div>
                        <div className="text-xs font-mono text-zinc-300 max-h-28 overflow-y-auto space-y-1">
                          {detail?.companion.knownPlayers.length ? (
                            detail.companion.knownPlayers.map((p) => (
                              <div key={p.rid} className="flex justify-between">
                                <span>{p.name}</span>
                                <span className="text-zinc-500">
                                  {p.pos ? `${p.pos.x.toFixed(1)}, ${p.pos.y.toFixed(1)}, ${p.pos.z.toFixed(1)}` : 'sin pos'}
                                </span>
                              </div>
                            ))
                          ) : (
                            <div className="text-zinc-500">Sin jugadores detectados en rango todavía</div>
                          )}
                        </div>
                      </div>
                    </section>
                  </div>
                </>
              )}

              {/* SECCION 2: COMBATE Y FORMACION */}
              {showSection('combat') && (
                <section className={`vs-glass-panel ${panelPad} flex flex-col gap-5`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[var(--vs-accent)]" />
                      <h2 className="font-display text-sm font-semibold text-white">Formación, combate y guardaespaldas</h2>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleToggleAttackMobsAll}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${attackMobs ? 'vs-accent-btn border-transparent text-white' : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200'}`}
                      >
                        {attackMobs ? 'Atacar mobs: ON' : 'Atacar mobs: OFF'}
                      </button>
                      <button
                        onClick={handleSaveCompanionAll}
                        className="px-3.5 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        Aplicar a todos
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3 content-start">
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Seguir al amo
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={followFormation}
                          onChange={(e) => {
                            const next = e.target.checked
                            setFollowFormation(next)
                            if (next) setConstructorFormation(false)
                          }}
                          className="rounded accent-[var(--vs-accent)]"
                        />
                        Formación en U atrás
                      </label>
                      <label className="flex items-center gap-2 text-xs text-rose-200 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={constructorFormation}
                          onChange={(e) => handleToggleConstructorFormation(e.target.checked)}
                          className="rounded accent-[var(--vs-accent)]"
                        />
                        Formación Constructor (obra)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={attack} onChange={(e) => setAttack(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Atacar enemigos cercanos
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={autoTpa} onChange={(e) => setAutoTpa(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Auto /tpa al perder vista
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={autoCaveRescue} onChange={(e) => setAutoCaveRescue(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Rescate cueva/vacío (volar o /tpa)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={autoArmor} onChange={(e) => setAutoArmor(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Auto-armadura
                      </label>
                      <label className="flex items-center justify-between gap-2 text-xs text-rose-200 font-medium cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={autoP4}
                            onChange={async (e) => {
                              const next = e.target.checked
                              setAutoP4(next)
                              if (next) setAutoArmor(true)
                              await fetch('/api/companion/config', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ autoP4: next, autoArmor: next ? true : autoArmor, applyToAll: true })
                              })
                              await fetchBots()
                            }}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          AutoP4 (Prioridad Prot IV)
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-rose-950/60 border border-rose-500/35 text-rose-300">P4</span>
                      </label>
                      <label className="flex items-center justify-between gap-2 text-xs text-rose-200 font-medium cursor-pointer">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={autoEff5}
                            onChange={async (e) => {
                              const next = e.target.checked
                              setAutoEff5(next)
                              await fetch('/api/companion/config', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ autoEff5: next, applyToAll: true })
                              })
                              await fetchBots()
                            }}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          AutoEff5 (Pico Eff V)
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-rose-950/60 border border-rose-500/35 text-rose-300">Eff5</span>
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={useSword} onChange={(e) => setUseSword(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Mejor espada (diamante/encantada)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={autoEat} onChange={(e) => setAutoEat(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Auto-comer (comida/manzanas)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={tpAura} onChange={(e) => setTpAura(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Modo TP-Aura (órbita agresiva)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                        <input type="checkbox" checked={tpAuraFly} onChange={(e) => setTpAuraFly(e.target.checked)} className="rounded accent-[var(--vs-accent)]" />
                        Vuelo libre (sin anti-cheat)
                      </label>
                      <label className="flex items-center justify-between gap-2 text-xs text-amber-200 font-medium cursor-pointer pt-1 border-t border-white/[0.06]">
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={beastMode}
                            onChange={async (e) => {
                              const next = e.target.checked
                              setBeastMode(next)
                              if (next) {
                                setAttack(true)
                                setTpAura(true)
                                setTpAuraFly(true)
                                setHuntFly(true)
                              }
                              await fetch('/api/companion/config', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ beastMode: next, applyToAll: true })
                              })
                              await fetchBots()
                            }}
                            className="rounded accent-amber-500"
                          />
                          Modo Bestia (Fly 5b + Crit 100%)
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-amber-950/60 border border-amber-500/35 text-amber-300">BEAST</span>
                      </label>
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={noFall}
                            onChange={async (e) => {
                              const next = e.target.checked
                              setNoFall(next)
                              await fetch('/api/companion/config', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ noFall: next, applyToAll: true })
                              })
                              await fetchBots()
                            }}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          NoFall
                        </label>
                        <select
                          value={noFallMode}
                          onChange={async (e) => {
                            const next = e.target.value
                            setNoFallMode(next)
                            await fetch('/api/companion/config', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ noFallMode: next, applyToAll: true })
                            })
                            await fetchBots()
                          }}
                          className="vs-input px-2 py-1 text-[11px] font-mono"
                        >
                          <option value="lifeboat">LifeBoat</option>
                          <option value="vanilla">Vanilla</option>
                          <option value="noground">NoGround</option>
                          <option value="nukkit">Nukkit</option>
                        </select>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
                        <label className="flex items-center gap-2 text-xs text-rose-200 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={disabler}
                            onChange={async (e) => {
                              const next = e.target.checked
                              setDisabler(next)
                              await fetch('/api/companion/config', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ disabler: next, disablerMode, applyToAll: true })
                              })
                              await fetchBots()
                            }}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          LifeboatMode (Disabler)
                        </label>
                        <select
                          value={disablerMode}
                          onChange={async (e) => {
                            const next = e.target.value
                            setDisablerMode(next)
                            await fetch('/api/companion/config', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ disablerMode: next, applyToAll: true })
                            })
                            await fetchBots()
                          }}
                          className="vs-input px-2 py-1 text-[11px] font-mono"
                        >
                          <option value="lifeboat">Lifeboat</option>
                          <option value="sml">SML</option>
                          <option value="sm">SM (Tick 0)</option>
                        </select>
                      </div>
                      <div className="flex flex-col gap-2 pt-1 border-t border-white/[0.06]">
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 text-xs text-rose-200 font-medium cursor-pointer">
                            <input
                              type="checkbox"
                              checked={killauraReach}
                              onChange={async (e) => {
                                const next = e.target.checked
                                setKillauraReach(next)
                                await fetch('/api/companion/config', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ killauraReach: next, killauraReachMode, killauraReachSpeed, killauraReachRange, applyToAll: true })
                                })
                                await fetchBots()
                              }}
                              className="rounded accent-[var(--vs-accent)]"
                            />
                            LBReach (Alcance PvP)
                          </label>
                          <select
                            value={killauraReachMode}
                            onChange={async (e) => {
                              const next = parseInt(e.target.value, 10) || 0
                              setKillauraReachMode(next)
                              await fetch('/api/companion/config', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ killauraReachMode: next, applyToAll: true })
                              })
                              await fetchBots()
                            }}
                            className="vs-input px-2 py-1 text-[11px] font-mono"
                          >
                            <option value={0}>Glide</option>
                            <option value={1}>Blink</option>
                            <option value={2}>Híbrido</option>
                          </select>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-0.5">Vel. LBReach (b/t)</label>
                            <input
                              type="number"
                              step="0.2"
                              min={1}
                              max={3.5}
                              value={killauraReachSpeed}
                              onChange={async (e) => {
                                const next = Math.max(1, Math.min(3.5, parseFloat(e.target.value) || 1.6))
                                setKillauraReachSpeed(next)
                                await fetch('/api/companion/config', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ killauraReachSpeed: next, applyToAll: true })
                                })
                              }}
                              className="vs-input w-full px-2 py-1 text-[11px] font-mono tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-zinc-400 mb-0.5">Rango LBReach (b)</label>
                            <input
                              type="number"
                              step="0.5"
                              min={5}
                              max={14}
                              value={killauraReachRange}
                              onChange={async (e) => {
                                const next = Math.max(5, Math.min(14, parseFloat(e.target.value) || 10.5))
                                setKillauraReachRange(next)
                                await fetch('/api/companion/config', {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ killauraReachRange: next, applyToAll: true })
                                })
                              }}
                              className="vs-input w-full px-2 py-1 text-[11px] font-mono tabular-nums"
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="lg:col-span-5 flex flex-col gap-3">
                      {/* Selector de nivel de agresividad */}
                      <div className="vs-glass-sub p-3.5 flex flex-col gap-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                            <Flame className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
                            <span>Agresividad en combate</span>
                          </div>
                          <span className="text-xs font-semibold text-[var(--vs-accent)] tabular-nums">
                            {(AGGRESSION_LEVELS.find(a => a.level === aggression) || AGGRESSION_LEVELS[3]).label}
                          </span>
                        </div>

                        <div className="grid grid-cols-5 gap-1.5">
                          {AGGRESSION_LEVELS.map((item) => {
                            const active = aggression === item.level
                            return (
                              <button
                                key={item.level}
                                onClick={() => handleChangeAggression(item.level)}
                                className={`py-1.5 px-1 rounded-lg border text-xs font-semibold transition-colors ${active ? 'vs-accent-pill' : 'border-white/[0.08] bg-black/40 text-zinc-400 hover:border-white/20 hover:text-zinc-200'}`}
                              >
                                Nv {item.level}
                              </button>
                            )
                          })}
                        </div>

                        <input
                          type="range"
                          min={1}
                          max={5}
                          step={1}
                          value={aggression}
                          onChange={(e) => handleChangeAggression(parseInt(e.target.value, 10) || 4)}
                          className="w-full accent-[var(--vs-accent)] cursor-pointer"
                        />
                        <div className="text-[11px] font-mono text-zinc-400">
                          {(AGGRESSION_LEVELS.find(a => a.level === aggression) || AGGRESSION_LEVELS[3]).summary}
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2.5">
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Distancia (b)</label>
                          <input
                            type="number"
                            step="0.5"
                            min={1}
                            max={10}
                            value={keepDistance}
                            onChange={(e) => setKeepDistance(parseFloat(e.target.value) || 2.5)}
                            className="vs-input w-full px-3 py-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Escolta (b)</label>
                          <input
                            type="number"
                            min={2}
                            max={24}
                            value={attackRadius}
                            onChange={(e) => setAttackRadius(parseInt(e.target.value, 10) || 6)}
                            className="vs-input w-full px-3 py-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">TP-Aura (b)</label>
                          <input
                            type="number"
                            step="0.5"
                            min={3.5}
                            max={14}
                            value={tpAuraRange}
                            onChange={(e) => setTpAuraRange(parseFloat(e.target.value) || 7)}
                            className="vs-input w-full px-3 py-2 text-xs font-mono"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Comando TPA</label>
                          <input
                            type="text"
                            value={teleportCommand}
                            onChange={(e) => setTeleportCommand(e.target.value)}
                            className="vs-input w-full px-3 py-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Excluir amigos (comas)</label>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={excludeText}
                              onChange={(e) => setExcludeText(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleSaveExcludeOnly() } }}
                              placeholder="youngrich0880, Amigo2"
                              className="vs-input flex-1 min-w-0 px-3 py-2 text-xs font-mono"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveExcludeOnly()}
                              className="px-2.5 py-2 rounded-lg border border-emerald-500/35 bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-200 text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                              Guardar
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* SECCION 3: TP-MINE AUTONOMO */}
              {showSection('tpmine') && (
                <section className={`vs-glass-panel ${panelPad} flex flex-col gap-4`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Pickaxe className="w-4 h-4 text-[var(--vs-accent)]" />
                        <h2 className="font-display text-sm font-semibold text-white">
                        TP-Mine Autónomo (hasta 3b por tick + Recoger)
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <label className="flex items-center gap-1.5 text-xs text-zinc-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={tpMineTp}
                          onChange={async (e) => {
                            const next = e.target.checked
                            setTpMineTp(next)
                            await fetch('/api/companion/config', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ tpMineTp: next, applyToAll: true })
                            })
                            await fetchBots()
                          }}
                          className="rounded accent-[var(--vs-accent)]"
                        />
                        TP directo + quitar asfixia
                      </label>
                      <button
                        onClick={handleScanOres}
                        className="px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        Escanear
                      </button>
                      <button
                        onClick={() => handleToggleTpMineAll(!tpMine)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${tpMine ? 'bg-amber-600 hover:bg-amber-500 text-white' : 'vs-accent-btn text-white'}`}
                      >
                        {tpMine ? 'Pausar TP-Mine' : 'Activar TP-Mine'}
                      </button>
                      <button
                        onClick={() => handleDeliverOres(true)}
                        className="px-3 py-1.5 rounded-lg border border-emerald-500/35 bg-emerald-950/45 hover:bg-emerald-900/60 text-emerald-200 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        Entregar minerales
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                    <div className="md:col-span-2">
                      <label className="block text-xs text-zinc-400 mb-1">Minerales / bloques objetivo (separados por coma)</label>
                      <input
                        type="text"
                        value={tpMineOresText}
                        onChange={(e) => setTpMineOresText(e.target.value)}
                        placeholder="all (todos los minerales) o diamond_ore, iron_ore..."
                        className="vs-input w-full px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">Paso TP (máx. 3b/tick)</label>
                      <input
                        type="number"
                        min={1}
                        max={3}
                        step={0.5}
                        value={tpMineTpHop}
                        onChange={async (e) => {
                          const next = Math.max(1, Math.min(3, parseFloat(e.target.value) || 3))
                          setTpMineTpHop(next)
                          await fetch('/api/companion/config', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ tpMineTpHop: next, applyToAll: true })
                          })
                        }}
                        className="vs-input w-full px-3 py-2 text-xs font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">Radio búsqueda (máx. 128b)</label>
                      <input
                        type="number"
                        min={8}
                        max={128}
                        value={tpMineRadius}
                        onChange={(e) => setTpMineRadius(parseInt(e.target.value, 10) || 48)}
                        className="vs-input w-full px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1">Entregar cada (items)</label>
                      <input
                        type="number"
                        min={1}
                        max={256}
                        value={tpMineDeliverThreshold}
                        onChange={(e) => setTpMineDeliverThreshold(parseInt(e.target.value, 10) || 16)}
                        className="vs-input w-full px-3 py-2 text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-zinc-400">Presets:</span>
                      {[
                        ['Todos', 'all'],
                        ['Diamante', 'diamond_ore, deepslate_diamond_ore'],
                        ['Hierro', 'iron_ore, deepslate_iron_ore'],
                        ['Oro', 'gold_ore, deepslate_gold_ore, nether_gold_ore'],
                        ['Esmeralda', 'emerald_ore, deepslate_emerald_ore'],
                        ['Carbón/Cobre', 'coal_ore, deepslate_coal_ore, copper_ore, deepslate_copper_ore'],
                        ['Lapis/Redstone', 'lapis_ore, deepslate_lapis_ore, redstone_ore, deepslate_redstone_ore'],
                        ['Netherite', 'ancient_debris']
                      ].map(([label, val]) => (
                        <button
                          key={label}
                          onClick={() => setTpMineOresText(val)}
                          className="px-2.5 py-1 rounded-lg border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200"
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="text-xs font-mono text-zinc-300 flex flex-wrap items-center gap-4">
                      <span>
                        Estado ({selectedAccount}): <span className="text-[var(--vs-accent)]">{detail?.companion.tpMineState || 'idle'}</span>
                      </span>
                      <span>
                        Terreno: <span className="text-zinc-200">{detail?.companion.chunkCount ?? 0} ch / {detail?.companion.subchunkCount ?? 0} sub</span>
                      </span>
                      <span>
                        Minados: <span className="text-emerald-400">{detail?.companion.tpMineMinedCount ?? 0}</span>
                      </span>
                      <span>
                        En mochila: <span className="text-amber-300">{detail?.companion.tpMineStoredCount ?? 0}</span>
                      </span>
                    </div>
                  </div>

                  {/* SMStashFinder quick bar */}
                  <div className="pt-3 border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="flex items-center gap-2 text-xs text-rose-200 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={smStashFinder}
                          onChange={async (e) => {
                            const next = e.target.checked
                            setSmStashFinder(next)
                            await fetch('/api/companion/config', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ smStashFinder: next, smStashFinderPatrol, applyToAll: true })
                            })
                            await fetchBots()
                          }}
                          className="rounded accent-[var(--vs-accent)]"
                        />
                        SMStashFinder (Cofres / Spawners / Bases)
                      </label>
                      <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={smStashFinderPatrol}
                          onChange={async (e) => {
                            const next = e.target.checked
                            setSmStashFinderPatrol(next)
                            if (next && !smStashFinder) setSmStashFinder(true)
                            await fetch('/api/companion/config', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                smStashFinder: next ? true : smStashFinder,
                                smStashFinderPatrol: next,
                                applyToAll: true
                              })
                            })
                            await fetchBots()
                          }}
                          className="rounded accent-[var(--vs-accent)]"
                        />
                        Patrullar mapa (SM)
                      </label>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleScanStashes}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 text-xs font-semibold"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
                        Escanear Stashes
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab('findings')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold tabular-nums"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        Ver Hallazgos ({findings.length})
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {/* SECCION 4: BOT CONSTRUCTOR */}
              {showSection('constructor') && (
                <section
                  className={`vs-glass-panel ${panelPad} flex flex-col gap-4`}
                  onMouseUp={() => setBuildBrushMode(null)}
                  onMouseLeave={() => setBuildBrushMode(null)}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Hammer className="w-4 h-4 text-[var(--vs-accent)]" />
                      <h2 className="font-display text-sm font-semibold text-white">
                        Bot Constructor — Scaffold en pies y construcción en altura ({selectedAccount})
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => handleToggleConstructorFormation(!constructorFormation)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${constructorFormation ? 'vs-accent-pill' : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200'}`}
                      >
                        {constructorFormation ? 'Formación Constructor: ON' : 'Formación Constructor: OFF'}
                      </button>
                      <button
                        onClick={handleScaffoldClimb}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] hover:bg-white/[0.1] text-zinc-100 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        <ArrowUpFromLine className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
                        Solo subir +{Math.max(1, buildHeightOffset)}b
                      </button>
                      <button
                        onClick={handleStartPixelBuild}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold whitespace-nowrap shrink-0 tabular-nums"
                      >
                        <Hammer className="w-3.5 h-3.5" />
                        {buildHeightOffset > 0 && buildUseScaffold
                          ? `Subir ${buildHeightOffset}b y construir (${buildCells.length})`
                          : `Construir (${buildCells.length})`}
                      </button>
                      <button
                        onClick={handleCancelPixelBuild}
                        className="px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-950/40 hover:bg-rose-900/55 text-rose-200 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        Detener
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    <div className="lg:col-span-5 flex flex-col gap-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Bloques a subir</label>
                          <input
                            type="number"
                            min={0}
                            max={96}
                            value={buildHeightOffset}
                            onChange={(e) => setBuildHeightOffset(Math.max(0, Math.min(96, parseInt(e.target.value, 10) || 0)))}
                            className="vs-input w-full px-3 py-2 text-xs font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Bloque mural/texto</label>
                          <input
                            type="text"
                            value={buildBlock}
                            onChange={(e) => setBuildBlock(e.target.value)}
                            placeholder="diamond_block..."
                            className="vs-input w-full px-3 py-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Bloque scaffold</label>
                          <input
                            type="text"
                            value={buildScaffoldBlock}
                            onChange={(e) => setBuildScaffoldBlock(e.target.value)}
                            placeholder="auto (otro)"
                            className="vs-input w-full px-3 py-2 text-xs font-mono"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-zinc-400 mr-1">Subir:</span>
                        {[0, 4, 8, 12, 20, 32].map((hVal) => (
                          <button
                            key={hVal}
                            onClick={() => setBuildHeightOffset(hVal)}
                            className={`px-2 py-1 rounded border font-mono text-[11px] tabular-nums ${buildHeightOffset === hVal ? 'vs-accent-pill' : 'border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.09] text-zinc-300'}`}
                          >
                            {hVal === 0 ? 'Suelo (0)' : `+${hVal}b`}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Ancho</label>
                          <input
                            type="number"
                            min={1}
                            max={128}
                            value={buildWidth}
                            onChange={(e) => {
                              const w = Math.max(1, Math.min(128, parseInt(e.target.value, 10) || 7))
                              setBuildSourceMode('manual')
                              setBuildWidth(w)
                              setBuildCells(prev => prev.filter(k => {
                                const [c, r] = k.split(',').map(Number)
                                return c < w && r < buildHeight
                              }))
                            }}
                            className="vs-input w-full px-2.5 py-1.5 text-xs font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Alto</label>
                          <input
                            type="number"
                            min={1}
                            max={48}
                            value={buildHeight}
                            onChange={(e) => {
                              const h = Math.max(1, Math.min(48, parseInt(e.target.value, 10) || 7))
                              setBuildSourceMode('manual')
                              setBuildHeight(h)
                              setBuildCells(prev => prev.filter(k => {
                                const [c, r] = k.split(',').map(Number)
                                return c < buildWidth && r < h
                              }))
                            }}
                            className="vs-input w-full px-2.5 py-1.5 text-xs font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-zinc-400 mb-1">Ritmo (ms)</label>
                          <input
                            type="number"
                            min={120}
                            max={700}
                            step={20}
                            value={buildIntervalMs}
                            onChange={(e) => setBuildIntervalMs(Math.max(120, Math.min(700, parseInt(e.target.value, 10) || 220)))}
                            className="vs-input w-full px-2.5 py-1.5 text-xs font-mono tabular-nums"
                          />
                        </div>
                      </div>

                      <div className="flex flex-col gap-2 pt-1">
                        <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={buildUseScaffold}
                            onChange={(e) => setBuildUseScaffold(e.target.checked)}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          Subir y construir con scaffold en los pies
                        </label>
                        <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={buildClearObstacles}
                            onChange={(e) => setBuildClearObstacles(e.target.checked)}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          Quitar bloques que estorban (techo/mural)
                        </label>
                        <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={buildAllBots}
                            onChange={(e) => setBuildAllBots(e.target.checked)}
                            className="rounded accent-[var(--vs-accent)]"
                          />
                          Ejecutar en todo el escuadrón conectado
                        </label>
                      </div>

                      <div className="vs-glass-sub p-2.5">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400 mb-1.5">
                          <span>Bloques en inventario ({selectedAccount}):</span>
                          <button
                            type="button"
                            onClick={() => setBuildScaffoldBlock('auto')}
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${buildScaffoldBlock.trim().toLowerCase() === 'auto' ? 'vs-accent-pill' : 'border-white/[0.1] bg-white/[0.04] text-zinc-300'}`}
                          >
                            Scaffold: auto
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(() => {
                            const slots = detail?.companion.inventorySlots || []
                            const counts = new Map<string, number>()
                            for (const it of slots) {
                              if (!it.name || it.isWeapon || it.isPickaxe || it.isArmor) continue
                              const clean = it.name.replace(/^minecraft:/, '')
                              counts.set(clean, (counts.get(clean) || 0) + (it.count || 1))
                            }
                            const list = Array.from(counts.entries()).slice(0, 10)
                            if (!list.length) {
                              return <span className="text-[11px] font-mono text-zinc-500">Sin items en inventario (conecta el bot o dale bloques)</span>
                            }
                            return list.map(([name, cnt]) => (
                              <button
                                key={name}
                                onClick={() => setBuildBlock(name)}
                                onContextMenu={(e) => {
                                  e.preventDefault()
                                  setBuildScaffoldBlock(name)
                                  notify(`Bloque scaffold fijado a ${name}`)
                                }}
                                title="Clic: usar para escribir · Clic derecho: usar para scaffold"
                                className={`px-2 py-0.5 rounded border text-[11px] font-mono tabular-nums ${buildBlock.trim().toLowerCase() === name ? 'vs-accent-pill' : buildScaffoldBlock.trim().toLowerCase() === name ? 'border-emerald-500/60 bg-emerald-950/40 text-emerald-200' : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-300'}`}
                              >
                                {name} x{cnt}
                              </button>
                            ))
                          })()}
                        </div>
                      </div>
                    </div>

                    <div className="lg:col-span-7 flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="text-zinc-400">Plantillas:</span>
                          {([
                            ['Marco', 'frame'],
                            ['Muro', 'wall'],
                            ['Puente', 'bridge'],
                            ['Escalera', 'stairs'],
                            ['Cruz', 'cross'],
                            ['Corazón', 'heart'],
                            ['Limpiar', 'clear']
                          ] as const).map(([label, key]) => (
                            <button
                              key={key}
                              onClick={() => applyBuildPreset(key)}
                              className="px-2.5 py-1 rounded-lg border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 text-xs whitespace-nowrap shrink-0"
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <span className="text-xs font-mono text-zinc-400 tabular-nums">
                          {buildCells.length} px · {buildWidth}x{buildHeight}
                        </span>
                      </div>

                      <div className="vs-glass-sub p-2.5 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={buildText}
                          onChange={(e) => {
                            const val = e.target.value
                            setBuildText(val)
                            setBuildSourceMode('text')
                            if (val.trim()) {
                              applyTextToBuildGrid(val, true)
                            } else {
                              setBuildCells([])
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              applyTextToBuildGrid()
                            }
                          }}
                          placeholder="Escribe cualquier texto aquí (usa / para varias líneas)..."
                          className="vs-input flex-1 min-w-[200px] px-2.5 py-1.5 text-xs font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => applyTextToBuildGrid()}
                          className="px-2.5 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          Texto a bloques
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBuildText('OPTIC IS BEST')
                            applyTextToBuildGrid('OPTIC IS BEST')
                          }}
                          className="px-2 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 text-[11px] font-mono whitespace-nowrap shrink-0"
                        >
                          OPTIC IS BEST
                        </button>
                      </div>

                      <div className="vs-glass-sub p-3 overflow-x-auto flex justify-center">
                        <div className={`flex flex-col select-none ${buildWidth > 20 ? 'gap-0.5' : 'gap-1'}`}>
                          {Array.from({ length: buildHeight }).map((_, r) => (
                            <div key={r} className={`flex ${buildWidth > 20 ? 'gap-0.5' : 'gap-1'}`}>
                              {Array.from({ length: buildWidth }).map((__, c) => {
                                const key = `${c},${r}`
                                const active = buildCells.includes(key)
                                const cellSizeClass = buildWidth > 32
                                  ? 'w-2.5 h-2.5 sm:w-3 sm:h-3'
                                  : buildWidth > 18
                                    ? 'w-3.5 h-3.5 sm:w-4 sm:h-4'
                                    : 'w-5 h-5 sm:w-6 sm:h-6'
                                return (
                                  <button
                                    key={key}
                                    type="button"
                                    onMouseDown={() => {
                                      const mode = active ? 'erase' : 'paint'
                                      setBuildBrushMode(mode)
                                      toggleBuildCell(c, r, mode)
                                    }}
                                    onMouseEnter={() => {
                                      if (buildBrushMode) toggleBuildCell(c, r, buildBrushMode)
                                    }}
                                    aria-label={`Celda ${c},${r}`}
                                    className={`${cellSizeClass} shrink-0 rounded-sm border transition-colors ${active ? 'border-[var(--vs-accent)] bg-[rgba(var(--vs-accent-rgb),0.82)]' : 'border-white/[0.08] bg-black/60 hover:border-white/25'}`}
                                  />
                                )
                              })}
                            </div>
                          ))}
                        </div>
                      </div>

                      {(() => {
                        const pb = detail?.companion.pixelBuild
                        if (!pb) {
                          return (
                            <div className="text-xs font-mono text-zinc-400">
                              Listo: el bot subirá {buildHeightOffset} bloques bajo sus pies y empezará el plano desde Y+{buildHeightOffset}.
                            </div>
                          )
                        }
                        const phaseText = pb.phase === 'climbing'
                          ? `Subiendo scaffold (${pb.climbed}/${pb.targetClimb}b)`
                          : pb.phase === 'scaffolding'
                            ? `Extendiendo scaffold en pies (+${pb.scaffoldPlaced}b)`
                            : pb.phase === 'building'
                              ? `Construyendo en altura (${pb.placed}/${pb.total})`
                              : pb.phase === 'done'
                                ? `Completado (${pb.placed}/${pb.total})`
                                : pb.phase === 'cancelled'
                                  ? 'Cancelado'
                                  : 'Detenido'
                        return (
                          <div className={`rounded-lg border px-3 py-2 text-xs font-mono flex flex-wrap items-center justify-between gap-2 tabular-nums ${pb.error ? 'border-rose-500/40 bg-rose-950/35 text-rose-200' : pb.active ? 'border-[rgba(var(--vs-accent-rgb),0.45)] bg-[rgba(var(--vs-accent-rgb),0.14)] text-white' : 'border-emerald-500/35 bg-emerald-950/30 text-emerald-200'}`}>
                            <span>
                              {phaseText} · Mural: {pb.block}{pb.scaffoldBlock ? ` · Scaffold: ${pb.scaffoldBlock}` : ''} · Y={pb.yBottom}..{pb.yTop}
                            </span>
                            <span>
                              Subido: {pb.climbed}/{pb.targetClimb} · Pies scaffold: {pb.scaffoldPlaced} · Plano: {pb.placed}/{pb.total}
                            </span>
                            {pb.error && <div className="w-full text-rose-300">{pb.error}</div>}
                          </div>
                        )
                      })()}
                    </div>
                  </div>
                </section>
              )}

              {/* SECCION 5: INVENTARIOS EN TIEMPO REAL */}
              {showSection('inventory') && (
                <section className={`vs-glass-panel ${panelPad} flex flex-col gap-4`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Package className="w-4 h-4 text-[var(--vs-accent)]" />
                      <h2 className="font-display text-sm font-semibold text-white">
                        Inventarios en tiempo real ({bots.length} bots)
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => handleDeliverOres(true)}
                        className="px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.09] text-zinc-200 text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        Todos: soltar minerales
                      </button>
                      <button
                        onClick={() => handleDropAllToMe(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        <ArrowDownToLine className="w-3.5 h-3.5" />
                        Todos: soltar todo a mí
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    {bots.map((b) => {
                      const invItems = (b.companion.inventorySlots || []).slice().sort((a, c) => a.slot - c.slot)
                      const armorItems = b.companion.armorSlots || []
                      const totalQty = invItems.reduce((acc, it) => acc + (it.count || 1), 0)
                      const isOnline = b.status === 'joined' || b.status === 'teleporting'
                      const meta = STATUS_META[b.status] || STATUS_META.offline
                      return (
                        <div key={b.account} className="vs-glass-sub p-4 flex flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-semibold text-white">{b.account}</span>
                              <span className="text-[11px] font-mono text-zinc-400 truncate">
                                {b.profile?.name || b.botName}
                              </span>
                              <span className={`text-[11px] font-medium ${meta.colorClass}`}>
                                · {meta.label}
                              </span>
                              <span className="text-[11px] font-mono text-zinc-400">
                                ({invItems.length}/36 · {totalQty} items)
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5">
                              {b.companion.dropAllRequested ? (
                                <button
                                  onClick={() => handleCancelDropAll(b.account)}
                                  className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold whitespace-nowrap"
                                >
                                  Cancelar entrega
                                </button>
                              ) : (
                                <button
                                  onClick={() => handleDropAllToMe(false, b.account)}
                                  disabled={!isOnline || invItems.length === 0}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg vs-accent-btn disabled:opacity-40 disabled:cursor-not-allowed text-white text-[11px] font-semibold whitespace-nowrap"
                                >
                                  <ArrowDownToLine className="w-3 h-3" />
                                  Soltar todo
                                </button>
                              )}
                            </div>
                          </div>

                          {armorItems.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {armorItems.map((ar) => (
                                <span
                                  key={ar.slot}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/[0.1] bg-black/50 text-[11px] font-mono text-zinc-200"
                                >
                                  <span className="text-zinc-500">{ar.label}:</span>
                                  {ar.name}
                                </span>
                              ))}
                            </div>
                          )}

                          {invItems.length > 0 ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-60 overflow-y-auto pr-1">
                              {invItems.map((it) => {
                                const isHotbar = it.slot <= 8
                                const isHeld = isHotbar && (b.companion.selectedSlot ?? 0) === it.slot
                                const slotLabel = isHotbar ? `H${it.slot + 1}` : `M${it.slot - 8}`
                                const badgeColor = it.isOre
                                  ? 'text-emerald-300 border-emerald-500/30 bg-emerald-950/25'
                                  : (it.isWeapon || it.isPickaxe)
                                    ? 'text-rose-200 border-[rgba(var(--vs-accent-rgb),0.35)] bg-[rgba(var(--vs-accent-rgb),0.1)]'
                                    : 'text-zinc-200 border-white/[0.08] bg-black/45'
                                return (
                                  <div
                                    key={it.slot}
                                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${badgeColor} ${isHeld ? 'ring-1 ring-[var(--vs-accent)]' : ''}`}
                                  >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="font-mono text-[10px] text-zinc-500 shrink-0">{slotLabel}</span>
                                      <span className="font-mono truncate" title={it.name}>
                                        {it.name}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span className="font-mono font-semibold text-amber-300">x{it.count}</span>
                                      <button
                                        onClick={() => handleDropSlot(b.account, it.slot, it.name)}
                                        disabled={!isOnline}
                                        title="Soltar este stack hacia ti"
                                        className="px-1.5 py-0.5 rounded border border-white/[0.1] bg-white/[0.06] hover:bg-[var(--vs-accent)] hover:border-transparent hover:text-white disabled:opacity-40 text-[10px] font-medium text-zinc-200 transition-colors"
                                      >
                                        Soltar
                                      </button>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <div className="rounded-lg border border-dashed border-white/[0.1] bg-black/40 px-3 py-4 text-center text-xs text-zinc-500">
                              {isOnline ? 'Mochila vacía' : 'Conecta este bot para ver su inventario en tiempo real'}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}
            </>
          )}

          {activeTab === 'findings' && (
            <section className={`vs-glass-panel ${panelPad} flex flex-col gap-4`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <MapPin className="w-4 h-4 text-[var(--vs-accent)]" />
                  <div>
                    <h2 className="font-display text-sm font-semibold text-white">
                      SMStashFinder — Panel de Cosas Encontradas y Coordenadas ({filteredFindings.length} / {findings.length})
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      Detecta automáticamente cofres, shulkers, barriles, spawners, bases, bloques valiosos, vetas raras y jugadores con coordenadas exactas.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-black/40 text-xs text-rose-200 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smStashFinder}
                      onChange={async (e) => {
                        const next = e.target.checked
                        setSmStashFinder(next)
                        await fetch('/api/companion/config', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ smStashFinder: next, smStashFinderPatrol, applyToAll: true })
                        })
                        await fetchBots()
                      }}
                      className="rounded accent-[var(--vs-accent)]"
                    />
                    SMStashFinder
                  </label>
                  <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-black/40 text-xs text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smStashFinderPatrol}
                      onChange={async (e) => {
                        const next = e.target.checked
                        setSmStashFinderPatrol(next)
                        if (next && !smStashFinder) setSmStashFinder(true)
                        await fetch('/api/companion/config', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            smStashFinder: next ? true : smStashFinder,
                            smStashFinderPatrol: next,
                            applyToAll: true
                          })
                        })
                        await fetchBots()
                      }}
                      className="rounded accent-[var(--vs-accent)]"
                    />
                    Patrullar mapa
                  </label>
                  <button
                    type="button"
                    onClick={handleScanStashes}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Escanear chunks
                  </button>
                  <button
                    type="button"
                    onClick={handleExportFindingsJson}
                    disabled={findings.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-40 text-xs text-zinc-200"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Exportar JSON
                  </button>
                  <button
                    type="button"
                    onClick={handleClearFindings}
                    disabled={findings.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-950/40 hover:bg-rose-900/55 disabled:opacity-40 text-xs text-rose-200"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Limpiar
                  </button>
                </div>
              </div>

              {/* Navegacion activa hacia hallazgo */}
              {detail?.companion.manualGoto && (
                <div className="vs-glass-sub border-[rgba(var(--vs-accent-rgb),0.4)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <span className="font-mono text-rose-200">
                    Navegando ({selectedAccount}) hacia ({Math.round(detail.companion.manualGoto.x)}, {Math.round(detail.companion.manualGoto.y)}, {Math.round(detail.companion.manualGoto.z)})
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await fetch('/api/companion/action', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ all: true, action: 'cancelGoTo' })
                      })
                      notify('Navegación cancelada')
                      await fetchBots()
                      await fetchDetail(selectedAccount)
                    }}
                    className="px-2.5 py-1 rounded border border-rose-500/40 bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 font-semibold"
                  >
                    Cancelar navegación
                  </button>
                </div>
              )}

              {/* Resumen por categoria */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {[
                  ['Total Hallazgos', findingsStats.total, 'text-white border-white/[0.1]'],
                  ['Stashes / Cofres', findingsStats.stashes, 'text-amber-300 border-amber-500/30'],
                  ['Spawners', findingsStats.spawners, 'text-rose-300 border-rose-500/30'],
                  ['Bases / Tesoros', findingsStats.bases, 'text-fuchsia-300 border-fuchsia-500/30'],
                  ['Minerales / Jugadores', findingsStats.ores + findingsStats.players, 'text-emerald-300 border-emerald-500/30']
                ].map(([label, val, cls]) => (
                  <div key={String(label)} className={`vs-glass-sub px-3.5 py-2.5 border ${cls} flex flex-col gap-0.5`}>
                    <span className="text-[11px] text-zinc-400">{label}</span>
                    <span className="text-lg font-display font-bold tabular-nums">{val}</span>
                  </div>
                ))}
              </div>

              {/* Filtros y buscador */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    ['all', 'Todos'],
                    ['stash', 'Stashes / Cofres'],
                    ['spawner', 'Spawners'],
                    ['bases', 'Bases / Tesoros'],
                    ['ore', 'Vetas Raras'],
                    ['player', 'Jugadores']
                  ] as const).map(([catKey, catLabel]) => {
                    const active = findingsCategory === catKey
                    return (
                      <button
                        key={catKey}
                        type="button"
                        onClick={() => setFindingsCategory(catKey)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${active ? 'vs-accent-pill' : 'border border-white/[0.08] bg-black/40 text-zinc-400 hover:text-zinc-200'}`}
                      >
                        {catLabel}
                      </button>
                    )
                  })}
                </div>
                <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-sm">
                  <input
                    type="text"
                    value={findingsQuery}
                    onChange={(e) => setFindingsQuery(e.target.value)}
                    placeholder="Buscar bloque, jugador, bot o coords..."
                    className="vs-input w-full px-3 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>

              {/* Tabla de coordenadas y hallazgos */}
              <div className="overflow-x-auto border border-white/[0.08] rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-zinc-400 bg-black/45">
                      <th className="py-2.5 px-4 font-medium">Tipo</th>
                      <th className="py-2.5 px-4 font-medium">Qué se encontró</th>
                      <th className="py-2.5 px-4 font-medium">Coordenadas (X, Y, Z)</th>
                      <th className="py-2.5 px-4 font-medium">Distancia / Bot</th>
                      <th className="py-2.5 px-4 font-medium text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {filteredFindings.length ? (
                      filteredFindings.map((item) => {
                        const botPos = detail?.companion.botPos
                        const dist = botPos ? Math.hypot(item.x - botPos.x, item.y - botPos.y, item.z - botPos.z) : null
                        const coordText = `${item.x} ${item.y} ${item.z}`
                        const catBadge =
                          item.category === 'spawner'
                            ? 'text-rose-300 border-rose-500/40 bg-rose-950/50'
                            : item.category === 'stash'
                              ? 'text-amber-300 border-amber-500/40 bg-amber-950/45'
                              : item.category === 'valuable' || item.category === 'base'
                                ? 'text-fuchsia-300 border-fuchsia-500/40 bg-fuchsia-950/45'
                                : item.category === 'ore'
                                  ? 'text-sky-300 border-sky-500/40 bg-sky-950/45'
                                  : 'text-emerald-300 border-emerald-500/40 bg-emerald-950/45'
                        const catName =
                          item.category === 'spawner' ? 'SPAWNER' :
                          item.category === 'stash' ? 'STASH' :
                          item.category === 'valuable' ? 'TESORO' :
                          item.category === 'base' ? 'BASE' :
                          item.category === 'ore' ? 'MINERAL' : 'JUGADOR'

                        return (
                          <tr key={item.id} className="hover:bg-white/[0.03]">
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${catBadge}`}>
                                {catName}
                              </span>
                            </td>
                            <td className="py-2.5 px-4">
                              <div className="font-semibold text-white">{item.title}</div>
                              {item.counts && Object.keys(item.counts).length > 0 && (
                                <div className="text-[11px] font-mono text-zinc-400 mt-0.5">
                                  {Object.entries(item.counts)
                                    .sort((a, b) => b[1] - a[1])
                                    .slice(0, 5)
                                    .map(([k, v]) => `${k.replace(/^minecraft:/, '')} x${v}`)
                                    .join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                              <span className="px-2 py-1 rounded bg-black/50 border border-white/[0.08] text-rose-200 font-semibold select-all">
                                {item.x}, {item.y}, {item.z}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 font-mono text-zinc-300 whitespace-nowrap">
                              <div>{dist != null ? `${dist.toFixed(0)}b de ${selectedAccount}` : (item.server || '—')}</div>
                              <div className="text-[10px] text-zinc-500">
                                Por {item.foundByName || item.foundBy || 'bot'} · {item.updatedAt ? item.updatedAt.slice(11, 19) : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleCopyCode(coordText)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 text-xs font-mono"
                                  title="Copiar X Y Z"
                                >
                                  {copiedCode === coordText ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                                  Coords
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleGoToFinding(item, false)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded vs-accent-btn text-white text-xs font-medium"
                                  title={`Enviar a ${selectedAccount} a (${item.x}, ${item.y}, ${item.z})`}
                                >
                                  <Navigation className="w-3 h-3" />
                                  Ir ({selectedAccount})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleGoToFinding(item, true)}
                                  className="px-2 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 text-xs"
                                  title="Enviar a todo el escuadrón"
                                >
                                  Todos
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteFinding(item.id)}
                                  className="p-1.5 rounded border border-white/[0.08] hover:border-rose-500/40 hover:bg-rose-950/40 text-zinc-400 hover:text-rose-300"
                                  title="Eliminar hallazgo"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })
                    ) : (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-zinc-500">
                          Sin hallazgos registrados aún. Activa <span className="text-rose-300 font-semibold">SMStashFinder</span> o pulsa <span className="text-zinc-300">Escanear chunks</span> cuando un bot esté en Survival.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'camera' && (
            <BotCameraViewport
              bots={bots}
              selectedAccount={selectedAccount}
              onSelectAccount={setSelectedAccount}
              onNotify={notify}
            />
          )}

          {activeTab === 'players' && (
            <section className={`vs-glass-panel ${panelPad} flex flex-col gap-4`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Search className="w-4 h-4 text-[var(--vs-accent)]" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Buscador de jugadores en vivo ({filteredPlayers.length} / {serverPlayers.length})
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {huntPlayer && (
                    <button
                      onClick={() => handleHuntPlayer(huntPlayer)}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      Soltar objetivo: {huntPlayer}
                    </button>
                  )}
                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={huntFly}
                      onChange={(e) => handleSaveHuntSettings(e.target.checked, huntMapSize)}
                      className="rounded accent-[var(--vs-accent)]"
                    />
                    Vuelo libre al cazar
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-zinc-300">
                    <span>Mapa (b):</span>
                    <input
                      type="number"
                      min={200}
                      max={4000}
                      step={100}
                      value={huntMapSize}
                      onChange={(e) => handleSaveHuntSettings(huntFly, Math.max(200, Math.min(4000, parseInt(e.target.value, 10) || 1100)))}
                      className="vs-input w-20 px-2 py-1 text-xs font-mono"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onlyInRangePlayers}
                      onChange={(e) => setOnlyInRangePlayers(e.target.checked)}
                      className="rounded accent-[var(--vs-accent)]"
                    />
                    Solo en rango
                  </label>
                </div>
              </div>

              {huntPlayer && (
                <div className="vs-glass-sub border-[rgba(var(--vs-accent-rgb),0.4)] px-4 py-2.5 text-xs text-zinc-200 flex flex-wrap items-center justify-between gap-3">
                  <span>
                    Caza activa sobre <span className="font-mono font-semibold text-[var(--vs-accent)]">{huntPlayer}</span> · Barrido {huntMapSize}x{huntMapSize} por escuadrón
                  </span>
                  <div className="flex flex-wrap items-center gap-4 font-mono text-zinc-300">
                    {bots.map((b) => (
                      <span key={b.account}>
                        {b.account}: {b.companion.huntProgress ? `WP ${b.companion.huntProgress.waypoint}/${b.companion.huntProgress.total}` : (b.lastAction || '—')}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <input
                  type="text"
                  value={playerQuery}
                  onChange={(e) => setPlayerQuery(e.target.value)}
                  placeholder="Buscar jugador por gamertag..."
                  className="vs-input flex-1 min-w-0 px-3 py-2 text-xs font-mono"
                />
              </div>

              <div className="overflow-x-auto border border-white/[0.08] rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.08] text-zinc-400 bg-black/40">
                      <th className="py-2.5 px-4 font-medium">Jugador</th>
                      <th className="py-2.5 px-4 font-medium">Estado / Distancia</th>
                      <th className="py-2.5 px-4 font-medium">Coordenadas (X, Y, Z)</th>
                      <th className="py-2.5 px-4 font-medium text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {filteredPlayers.length ? (
                      filteredPlayers.map((p) => {
                        const isHunting = huntPlayer.toLowerCase() === p.name.toLowerCase()
                        return (
                          <tr key={p.name} className="hover:bg-white/[0.03]">
                            <td className="py-2.5 px-4 font-mono text-white whitespace-nowrap">
                              <span className="font-semibold">{p.name}</span>
                              {p.isMaster && <span className="ml-2 text-emerald-400">[Amo]</span>}
                              {p.isFellowBot && <span className="ml-2 text-[var(--vs-accent)]">[Bot]</span>}
                              {p.excluded && !p.isMaster && !p.isFellowBot && <span className="ml-2 text-amber-300">[Aliado]</span>}
                            </td>
                            <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                              {p.inRange ? (
                                <span className="text-emerald-400">
                                  En rango {p.dist != null ? `(${p.dist.toFixed(1)}b)` : ''}
                                </span>
                              ) : p.pos ? (
                                <span className="text-amber-300">
                                  Visto por {p.spottedBy || 'bot'}
                                </span>
                              ) : (
                                <span className="text-zinc-500">En servidor (fuera de rango)</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-zinc-300 whitespace-nowrap">
                              {p.pos ? `${p.pos.x.toFixed(1)}, ${p.pos.y.toFixed(1)}, ${p.pos.z.toFixed(1)}` : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                {!p.isMaster && !p.isFellowBot && (
                                  <>
                                    <button
                                      onClick={() => handleHuntPlayer(p.name)}
                                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${isHunting ? 'bg-rose-600 text-white' : 'vs-accent-btn text-white'}`}
                                    >
                                      <Crosshair className="w-3 h-3" />
                                      {isHunting ? 'Soltar' : 'Cazar'}
                                    </button>
                                    <button
                                      onClick={() => handleToggleExcludePlayer(p.name)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 text-xs"
                                    >
                                      <UserCheck className="w-3 h-3" />
                                      {p.excluded ? 'Quitar aliado' : 'Aliado'}
                                    </button>
                                  </>
                                )}
                                <button
                                  onClick={() => handleTpaPlayer(p.name)}
                                  className="px-2.5 py-1 rounded border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-zinc-200 text-xs font-mono"
                                >
                                  /tpa
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })
                    ) : (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-zinc-500">
                          Sin jugadores listados todavía. Conecta un bot al servidor para poblar el buscador en vivo.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {activeTab === 'radar' && (
            <section className={`vs-glass-panel ${panelPad} flex flex-col gap-4`}>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <Compass className="w-4 h-4 text-[var(--vs-accent)]" />
                  <h2 className="font-display text-sm font-semibold text-white">Vista superior de formación en U</h2>
                </div>
                <div className="text-xs text-zinc-400 font-mono">
                  Verde: {master} · Azul: Bots · Anillos rojos: Slots U · Rojo/Ámbar: Entidades
                </div>
              </div>
              <FormationRadar bots={bots} masterName={master} entities={radarEntities} />
            </section>
          )}

          {activeTab === 'console' && (
            <section className="vs-glass-panel overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-[var(--vs-accent)]" />
                  <h2 className="font-display text-sm font-semibold text-white">Consola en vivo — {selectedAccount}</h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {bots.map((b) => (
                    <button
                      key={b.account}
                      onClick={() => setSelectedAccount(b.account)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${b.account === selectedAccount ? 'vs-accent-btn text-white' : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.1]'}`}
                    >
                      {b.account}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-black/60 p-4 font-mono text-xs h-[460px] overflow-y-auto space-y-1.5">
                {detail?.logs?.length ? (
                  detail.logs.map((entry) => (
                    <div key={entry.id} className="flex gap-3 leading-relaxed">
                      <span className="text-zinc-600 shrink-0">{entry.ts.slice(11, 19)}</span>
                      <span className={
                        entry.level === 'error' ? 'text-rose-400 shrink-0' :
                        entry.level === 'auth' ? 'text-amber-300 shrink-0' :
                        entry.level === 'cmd' ? 'text-[var(--vs-accent)] shrink-0' :
                        entry.level === 'chat' ? 'text-emerald-400 shrink-0' :
                        'text-zinc-500 shrink-0'
                      }>
                        [{entry.level}]
                      </span>
                      <span className="text-zinc-200 break-all">{entry.text}</span>
                    </div>
                  ))
                ) : (
                  <div className="text-zinc-500">Sin eventos todavía. Conecta el bot para ver el flujo en tiempo real.</div>
                )}
              </div>
            </section>
          )}
        </main>
      </div>
      )}

      {themePrefs.showRadio && <CocoteoRadio />}

      <ThemeCustomizerDrawer
        open={customizerOpen}
        prefs={themePrefs}
        onChange={setThemePrefs}
        onClose={() => setCustomizerOpen(false)}
      />

      {driveConfirmModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md vs-glass-panel p-5 shadow-2xl flex flex-col gap-4">
            <h3 className="font-display text-base font-semibold text-white">
              {driveConfirmModal.kind === 'overwrite-drive'
                ? '¿Sobrescribir respaldo en Google Drive?'
                : '¿Restaurar cookies desde Google Drive?'}
            </h3>

            {driveConfirmModal.kind === 'overwrite-drive' ? (
              <div className="text-xs text-zinc-300 space-y-2 leading-relaxed">
                <p>
                  Ya existe el archivo <span className="font-mono text-[var(--vs-accent)]">{driveConfirmModal.existingMeta.name}</span> en tu Google Drive
                  {driveConfirmModal.existingMeta.modifiedTime ? ` (modificado: ${new Date(driveConfirmModal.existingMeta.modifiedTime).toLocaleString()})` : ''}.
                </p>
                <p>
                  Si confirmas, se reemplazará con el respaldo actual de{' '}
                  <span className="font-semibold text-emerald-300">
                    {driveConfirmModal.localBackup.summary?.readyAccounts ?? 0} cuenta(s) lista(s)
                  </span>{' '}
                  ({driveConfirmModal.localBackup.summary?.fileCount ?? 0} archivos):{' '}
                  <span className="font-mono text-zinc-200">
                    {(driveConfirmModal.localBackup.summary?.readyProfiles || []).map(p => `${p.account}:${p.gamertag || '?'}`).join(', ')}
                  </span>
                </p>
              </div>
            ) : (
              <div className="text-xs text-zinc-300 space-y-2 leading-relaxed">
                <p>
                  Se detendrán los bots activos y se restaurarán las cookies y configuraciones guardadas en{' '}
                  <span className="font-mono text-[var(--vs-accent)]">{driveConfirmModal.remoteMeta.name}</span>.
                </p>
                <p>
                  Cuentas incluidas en el respaldo:{' '}
                  <span className="font-semibold text-emerald-300">
                    {driveConfirmModal.remoteBackup.summary?.readyAccounts ?? driveConfirmModal.remoteBackup.squad?.length ?? 0}
                  </span>{' '}
                  ({(driveConfirmModal.remoteBackup.summary?.readyProfiles || []).map(p => `${p.account}:${p.gamertag || '?'}`).join(', ') || (driveConfirmModal.remoteBackup.squad || []).join(', ')})
                </p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setDriveConfirmModal(null)}
                className="px-3.5 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200"
              >
                Cancelar
              </button>
              <button
                onClick={driveConfirmModal.kind === 'overwrite-drive' ? handleConfirmOverwriteDrive : handleConfirmRestoreLocal}
                className="px-3.5 py-2 rounded-lg vs-accent-btn text-xs font-semibold text-white"
              >
                {driveConfirmModal.kind === 'overwrite-drive' ? 'Confirmar y sobrescribir' : 'Confirmar y restaurar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
