import { useCallback, useEffect, useState } from 'react'
import {
  Play,
  Square,
  Crosshair,
  Pickaxe,
  Wind,
  Shield,
  Terminal,
  Send,
  Copy,
  Check,
  ExternalLink,
  RefreshCw,
  Flame,
  Eye,
  Compass,
  Ban,
  Save,
  LayoutGrid,
  Sliders
} from 'lucide-react'
import { ProxyClickGui, type ClickGuiModulesState } from './ProxyClickGui'

interface ProxyConfig {
  proxyHost: string
  proxyPort: number
  nethernetUdpPort?: number
  version: string
  motd: string
  destHost: string
  destPort: number
  offline: boolean
}

interface ProxyEntity {
  rid: string
  name: string
  tipo: string
  dist: number
  x: number
  y: number
  z: number
}

interface ProxyModulesState {
  killaura: boolean
  beastMode: boolean
  beastOrbit: boolean
  kaRange: number
  beastRange: number
  kaCps: number
  kaMobs: boolean
  kaCrit: boolean
  tpaura: boolean
  activeTarget: { rid: string; name: string; dist: number } | null
  tpMine: boolean
  tpMineTp: boolean
  tpMineHop: number
  tpMineRadius: number
  tpMineOres: string[]
  tpMineMinVein: number
  tpMineDistance: number
  tpMineMinHealth: number
  tpMineAutoCollect: boolean
  tpMineState: string
  tpMineMinedCount: number
  tpMineLastAction: string
  tpMineTarget: { key: string; x: number; y: number; z: number; name: string } | null
  autoMine: boolean
  autoMineTypes: Record<string, boolean>
  autoMineMinVein: number
  autoMineRadius: number
  autoMineWalkSpeed: number
  autoMineTpSpeed: number
  autoMineDistance: number
  autoMineAutoEat: boolean
  autoMineAutoCollect: boolean
  autoMineMinHealth: number
  autoMineState: string
  autoMineMinedCount: number
  autoMineLastAction: string
  autoMineTarget: { key: string; x: number; y: number; z: number; name: string } | null
  nearestOre: { key: string; x: number; y: number; z: number; name: string; runtimeId?: number | null; uid?: number | null; dist?: number } | null
  fly: boolean
  flyHSpeed: number
  flyVSpeed: number
  flyMotion: boolean
  flyAscendSpeed: number
  flyDescendSpeed: number
  flyAntiborder: boolean
  creativeFly: boolean
  disabler: boolean
  disablerMode: 'lifeboat' | 'sml' | 'sm'
  noFall: boolean
  fullbright: boolean
  arraylist: boolean
  oreEsp: boolean
  storageEsp: boolean
  tracers: boolean
  radar: boolean
  infinitereach?: boolean
  aimbot?: boolean
  noclip?: boolean
  joinMessage?: boolean
  clickGuiSneak?: boolean
}

const DEFAULT_CLICKGUI_MODULES: ClickGuiModulesState = {
  killaura: false,
  beastMode: false,
  beastOrbit: true,
  kaRange: 7,
  beastRange: 12,
  kaCps: 12,
  kaMobs: false,
  kaCrit: true,
  tpaura: false,
  tpMine: false,
  tpMineTp: true,
  tpMineHop: 4.5,
  tpMineRadius: 48,
  tpMineOres: ['all'],
  tpMineMinVein: 1,
  tpMineDistance: 4.2,
  tpMineMinHealth: 8,
  tpMineAutoCollect: true,
  autoMine: false,
  autoMineTypes: { diamond: true, iron: true },
  autoMineMinVein: 1,
  autoMineRadius: 48,
  autoMineWalkSpeed: 0.38,
  autoMineTpSpeed: 4,
  autoMineDistance: 4.2,
  autoMineAutoEat: true,
  autoMineAutoCollect: true,
  autoMineMinHealth: 8,
  autoMineState: 'idle',
  fly: false,
  flyHSpeed: 1.5,
  flyVSpeed: 1.0,
  flyMotion: true,
  flyAscendSpeed: 1.5,
  flyDescendSpeed: 1.5,
  flyAntiborder: false,
  creativeFly: false,
  disabler: false,
  disablerMode: 'lifeboat',
  noFall: false,
  fullbright: false,
  arraylist: false,
  oreEsp: false,
  storageEsp: false,
  tracers: false,
  radar: false,
  infinitereach: false,
  aimbot: false,
  noclip: false,
  joinMessage: true,
  clickGuiSneak: true
}

interface ProxyPlayer {
  key: string
  name: string
  xuid: string
  accountLinked?: boolean
  hasUpstream: boolean
  pos: { x: number; y: number; z: number } | null
  health: number
  hunger: number
  worldReady: boolean
  chunkCount: number
  oreScanStats?: { columns: number; sections: number; matches: number; runtimeIds: number }
  oreCount: number
  corrections: number
  activeModules: string[]
  modules: ProxyModulesState
  nearbyEntities: ProxyEntity[]
  excluded: string[]
}

interface ProxyLog {
  id: string
  ts: string
  level: string
  text: string
}

interface ProxyStatusResponse {
  ok: boolean
  status: 'stopped' | 'starting' | 'running' | 'error'
  lastError: string | null
  msaCode: { url: string; code: string; createdAt: number } | null
  nethernetActive?: boolean
  nethernetError?: string | null
  xboxLinking?: boolean
  xboxLinked?: boolean
  linkedGamertag?: string | null
  uptimeMs: number
  config: ProxyConfig
  loadedModules: Array<{ name: string; description: string; category: string }>
  players: ProxyPlayer[]
  logs: ProxyLog[]
}

const ORE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'Todos' },
  { id: 'diamond', label: 'Diamante' },
  { id: 'ancient_debris', label: 'Netherite' },
  { id: 'emerald', label: 'Esmeralda' },
  { id: 'iron', label: 'Hierro' },
  { id: 'gold', label: 'Oro' },
  { id: 'coal', label: 'Carbón' },
  { id: 'lapis', label: 'Lapislázuli' },
  { id: 'redstone', label: 'Redstone' },
  { id: 'copper', label: 'Cobre' },
  { id: 'quartz', label: 'Cuarzo' }
]

const VERSIONS = ['1.26.65', '1.26.60', '1.26.51', '1.26.45', '1.26.40', '1.26.30', '1.21.80', '1.21.60', '1.21.50', '1.21.0']

export function VanishProxyPage () {
  const [proxyState, setProxyState] = useState<ProxyStatusResponse | null>(null)
  const [selectedPlayerKey, setSelectedPlayerKey] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)
  const [viewMode, setViewMode] = useState<'clickgui' | 'panel'>('clickgui')

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.code !== 'Insert' || target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName || '')) return
      event.preventDefault()
      setViewMode(value => value === 'clickgui' ? 'panel' : 'clickgui')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Form config
  const [proxyPort, setProxyPort] = useState('19132')
  const [destHost, setDestHost] = useState('127.0.0.1')
  const [destPort, setDestPort] = useState('19133')
  const [version, setVersion] = useState('1.26.60')
  const [configDirty, setConfigDirty] = useState(false)

  // Console command
  const [cmdInput, setCmdInput] = useState('')
  const [excludeInput, setExcludeInput] = useState('')
  const [gamertagInput, setGamertagInput] = useState('')

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/proxy/status')
      const data: ProxyStatusResponse = await res.json()
      if (data && data.ok) {
        setProxyState(data)
        if (!configDirty && data.config) {
          setProxyPort(String(data.config.proxyPort))
          setDestHost(data.config.destHost)
          setDestPort(String(data.config.destPort))
          setVersion(data.config.version)
        }
        if (data.players.length && (!selectedPlayerKey || !data.players.some(p => p.key === selectedPlayerKey))) {
          setSelectedPlayerKey(data.players[0].key)
        }
      }
    } catch {
      /* ignore poll errors */
    }
  }, [configDirty, selectedPlayerKey])

  useEffect(() => {
    fetchStatus()
    const id = setInterval(fetchStatus, 1000)
    return () => clearInterval(id)
  }, [fetchStatus])

  const activePlayer = proxyState?.players.find(p => p.key === selectedPlayerKey) || proxyState?.players[0] || null

  const postJson = async (url: string, body: Record<string, unknown>) => {
    setErrorMsg(null)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'Error en petición al proxy')
    }
    if (data.status && data.status.ok) setProxyState(data.status)
    else if (data.ok && 'players' in data) setProxyState(data as ProxyStatusResponse)
    return data
  }

  const handleSaveConfig = async () => {
    setBusy(true)
    try {
      await postJson('/api/proxy/config', {
        proxyPort: Number(proxyPort) || 19132,
        destHost: destHost.trim() || '127.0.0.1',
        destPort: Number(destPort) || 19133,
        version,
      })
      setConfigDirty(false)
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleStart = async () => {
    setBusy(true)
    try {
      await postJson('/api/proxy/start', {
        proxyPort: Number(proxyPort) || 19132,
        destHost: destHost.trim() || '127.0.0.1',
        destPort: Number(destPort) || 19133,
        version,
      })
      setConfigDirty(false)
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleStop = async () => {
    setBusy(true)
    try {
      await postJson('/api/proxy/stop', {})
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleXboxLogin = async () => {
    const gt = gamertagInput.trim() || proxyState?.linkedGamertag || ''
    if (!gt) {
      setErrorMsg('Escribe tu Gamertag exacto de Minecraft para iniciar sesión en Xbox Live.')
      return
    }
    setBusy(true)
    setErrorMsg(null)
    try {
      await postJson('/api/proxy/xbox-login', { gamertag: gt })
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleXboxLogout = async () => {
    setBusy(true)
    try {
      await postJson('/api/proxy/xbox-logout', {})
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const updateModule = async (patch: Record<string, unknown>) => {
    if (!activePlayer) {
      setErrorMsg('Conecta primero tu cliente Minecraft al puerto del proxy para activar módulos en vivo.')
      return
    }
    try {
      await postJson('/api/proxy/module', { playerKey: activePlayer.key, ...patch })
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    }
  }

  const sendProxyCommand = async (raw?: string) => {
    const command = (raw ?? cmdInput).trim()
    if (!command) return
    try {
      await postJson('/api/proxy/command', {
        playerKey: activePlayer?.key,
        command
      })
      if (!raw) setCmdInput('')
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e))
    }
  }

  const toggleOre = (oreId: string) => {
    if (!activePlayer) return
    const cur = activePlayer.modules.tpMineOres || ['all']
    if (oreId === 'all') {
      updateModule({ tpMineOres: ['all'] })
      return
    }
    const clean = cur.filter(x => x !== 'all')
    const exists = clean.includes(oreId)
    const next = exists ? clean.filter(x => x !== oreId) : [...clean, oreId]
    updateModule({ tpMineOres: next.length ? next : ['all'] })
  }

  const toggleAutoMineOre = (oreId: string) => {
    if (!activePlayer) return
    const current = activePlayer.modules.autoMineTypes || { diamond: true, iron: true }
    const keys = ORE_OPTIONS.filter(ore => ore.id !== 'all').map(ore => ore.id)
    const next = oreId === 'all'
      ? Object.fromEntries(keys.map(id => [id, true]))
      : { ...current, [oreId]: !current[oreId] }
    updateModule({ autoMineTypes: next })
  }

  const copyMsaCode = () => {
    if (!proxyState?.msaCode?.code) return
    navigator.clipboard?.writeText(proxyState.msaCode.code)
    setCopiedCode(true)
    setTimeout(() => setCopiedCode(false), 1800)
  }

  const isRunning = proxyState?.status === 'running'
  const mod = activePlayer?.modules

  return (
    <div className="flex-1 w-full max-w-[1460px] mx-auto px-4 lg:px-6 py-5 flex flex-col gap-5">
      {/* Cabecera de Relay + Estado en vivo */}
      <section className="vs-glass-panel p-5 flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/[0.07] pb-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="font-display text-xl lg:text-2xl font-bold text-white tracking-tight">
                Vanish Proxy <span className="text-[var(--vs-accent)]">Relay Bedrock</span>
              </h1>
              <span className={`px-2 py-0.5 text-[11px] font-mono rounded border ${
                isRunning
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : proxyState?.status === 'error'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : 'border-white/10 bg-white/[0.04] text-zinc-400'
              }`}>
                {isRunning ? `ACTIVO · :${proxyState?.config.proxyPort}` : proxyState?.status === 'starting' ? 'INICIANDO...' : proxyState?.status === 'error' ? 'ERROR' : 'DETENIDO'}
              </span>
              {isRunning && (
                <span className={`px-2 py-0.5 text-[11px] font-mono rounded border ${
                  proxyState?.nethernetActive
                    ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                }`}>
                  {proxyState?.nethernetActive
                    ? `NetherNet TCP:${proxyState?.config.proxyPort} · UDP:${proxyState?.config.nethernetUdpPort || 19134}`
                    : 'Solo RakNet'}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Conecta Minecraft Bedrock a <span className="font-mono text-zinc-200">127.0.0.1:{proxyPort}</span> y el proxy reenvía hacia <span className="font-mono text-zinc-200">{destHost}:{destPort}</span> con TP-Mine, Modo Bestia, Fly y Disabler.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-white/10 bg-black/40 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('clickgui')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  viewMode === 'clickgui'
                    ? 'bg-red-700/80 text-white border border-red-500/60'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                ClickGUI
              </button>
              <button
                type="button"
                onClick={() => setViewMode('panel')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  viewMode === 'panel'
                    ? 'bg-white/12 text-white border border-white/20'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                Panel
              </button>
            </div>

            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-200 transition-colors disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5 text-zinc-300" />
              Guardar
            </button>

            {isRunning ? (
              <button
                type="button"
                onClick={handleStop}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-rose-500/40 bg-rose-500/20 hover:bg-rose-500/30 text-xs font-semibold text-rose-100 transition-colors disabled:opacity-50"
              >
                <Square className="w-3.5 h-3.5" />
                Detener Proxy
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStart}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg vs-accent-btn text-white text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Iniciar Vanish Proxy
              </button>
            )}
          </div>
        </div>

        {/* Inputs de configuracion */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
            <span>Puerto Local (UDP)</span>
            <input
              type="number"
              value={proxyPort}
              onChange={(e) => { setProxyPort(e.target.value); setConfigDirty(true) }}
              className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/10 text-zinc-100 font-mono text-xs tabular-nums focus:outline-none focus:border-[var(--vs-accent)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-zinc-400 sm:col-span-2">
            <span>Servidor Destino (IP / Dominio)</span>
            <input
              type="text"
              value={destHost}
              onChange={(e) => { setDestHost(e.target.value); setConfigDirty(true) }}
              placeholder="play.lbsg.net"
              className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/10 text-zinc-100 font-mono text-xs focus:outline-none focus:border-[var(--vs-accent)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
            <span>Puerto Destino</span>
            <input
              type="number"
              value={destPort}
              onChange={(e) => { setDestPort(e.target.value); setConfigDirty(true) }}
              className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/10 text-zinc-100 font-mono text-xs tabular-nums focus:outline-none focus:border-[var(--vs-accent)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-zinc-400">
            <span>Versión Protocolo</span>
            <select
              value={version}
              onChange={(e) => { setVersion(e.target.value); setConfigDirty(true) }}
              className="px-2.5 py-1.5 rounded-lg bg-black/45 border border-white/10 text-zinc-100 font-mono text-xs focus:outline-none focus:border-[var(--vs-accent)]"
            >
              {VERSIONS.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
        </div>

        {/* Inicio de sesion Xbox Live */}
        {(
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg bg-black/30 border border-white/[0.07]">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                proxyState?.xboxLinked
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
              }`}>
                {proxyState?.xboxLinked
                  ? `Xbox listo${proxyState?.linkedGamertag ? ` (${proxyState.linkedGamertag})` : ''}`
                  : 'Sin vincular Xbox'}
              </span>
              <input
                type="text"
                value={gamertagInput}
                onChange={(e) => setGamertagInput(e.target.value)}
                placeholder="Tu Gamertag exacto de Minecraft"
                className="w-56 px-2.5 py-1 rounded bg-black/45 border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-sky-500/60"
              />
              <button
                type="button"
                onClick={handleXboxLogin}
                disabled={busy}
                className="px-3 py-1 rounded bg-sky-600/80 hover:bg-sky-500/80 border border-sky-400/40 text-xs font-semibold text-white transition-colors disabled:opacity-50"
              >
                {proxyState?.xboxLinking ? 'Esperando código...' : 'Iniciar sesión Xbox'}
              </button>
              {proxyState?.xboxLinked && (
                <button
                  type="button"
                  onClick={handleXboxLogout}
                  disabled={busy}
                  className="px-2.5 py-1 rounded border border-white/10 bg-white/[0.04] hover:bg-rose-500/20 text-[11px] text-zinc-300 transition-colors"
                >
                  Cerrar sesión
                </button>
              )}
            </div>
            <span className="text-[11px] text-zinc-400">
              También aparece el código automáticamente al entrar con Minecraft a 127.0.0.1:{proxyPort}.
            </span>
          </div>
        )}

        {/* Errores o Codigo MSA */}
        {(errorMsg || proxyState?.lastError) && (
          <div className="px-3 py-2 rounded-lg border border-rose-500/35 bg-rose-950/35 text-xs text-rose-200 flex items-center justify-between gap-2">
            <span>{errorMsg || proxyState?.lastError}</span>
            <button type="button" onClick={() => setErrorMsg(null)} className="text-[11px] underline text-rose-300">Cerrar</button>
          </div>
        )}

        {isRunning && !proxyState?.nethernetActive && proxyState?.nethernetError && (
          <div className="px-3 py-2 rounded-lg border border-amber-500/35 bg-amber-950/30 text-xs text-amber-200">
            <span className="font-semibold">NetherNet WebRTC inactivo en este runtime:</span> {proxyState.nethernetError}
          </div>
        )}

        {proxyState?.msaCode && (
          <div className="px-4 py-3 rounded-lg border border-amber-500/40 bg-amber-950/30 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-amber-100">
              <span className="font-semibold">Vinculación Xbox requerida:</span> abre{' '}
              <a href={proxyState.msaCode.url} target="_blank" rel="noreferrer" className="underline text-amber-300 inline-flex items-center gap-1">
                {proxyState.msaCode.url} <ExternalLink className="w-3 h-3" />
              </a>{' '}
              e ingresa el código <span className="font-mono font-bold text-white ml-1">{proxyState.msaCode.code}</span>
            </div>
            <button
              type="button"
              onClick={copyMsaCode}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-amber-400/30 bg-amber-500/15 text-xs text-amber-100"
            >
              {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCode ? 'Copiado' : 'Copiar código'}
            </button>
          </div>
        )}

        {/* Telemetria del jugador conectado */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-white/[0.06] text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-zinc-400">Cliente conectado:</span>
            {proxyState?.players.length ? (
              proxyState.players.map(pl => (
                <button
                  key={pl.key}
                  type="button"
                  onClick={() => setSelectedPlayerKey(pl.key)}
                  className={`px-2.5 py-1 rounded border font-medium transition-colors ${
                    activePlayer?.key === pl.key
                      ? 'border-[var(--vs-accent)] bg-white/10 text-white'
                      : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {pl.name} {pl.hasUpstream ? '· En juego' : '· Handshake'}
                </button>
              ))
            ) : (
              <span className="text-zinc-500 font-mono">Esperando conexión en Minecraft (127.0.0.1:{proxyPort})...</span>
            )}
          </div>

          {activePlayer && (
            <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-zinc-300 tabular-nums">
              <span>XYZ: {activePlayer.pos ? `${activePlayer.pos.x}, ${activePlayer.pos.y}, ${activePlayer.pos.z}` : '--'}</span>
              <span>HP: {activePlayer.health.toFixed(1)}</span>
              <span>Chunks: {activePlayer.chunkCount}</span>
              <span>Secciones: {activePlayer.oreScanStats?.sections ?? 0}</span>
              <span>UID menas: {activePlayer.oreScanStats?.runtimeIds ?? 0}</span>
              <span>Objetivo: {activePlayer.modules.autoMineTarget ? `${activePlayer.modules.autoMineTarget.name} ${activePlayer.modules.autoMineTarget.x},${activePlayer.modules.autoMineTarget.y},${activePlayer.modules.autoMineTarget.z} · UID ${activePlayer.modules.nearestOre?.runtimeId ?? activePlayer.modules.nearestOre?.uid ?? '—'}` : activePlayer.modules.nearestOre ? `${activePlayer.modules.nearestOre.name} ${activePlayer.modules.nearestOre.x},${activePlayer.modules.nearestOre.y},${activePlayer.modules.nearestOre.z} · UID ${activePlayer.modules.nearestOre.runtimeId ?? activePlayer.modules.nearestOre.uid ?? '—'}` : 'buscando'}</span>
              <span>AC Setbacks: {activePlayer.corrections}</span>
            </div>
          )}
        </div>
      </section>

      {viewMode === 'clickgui' ? (
        <ProxyClickGui
          modules={mod ? { ...DEFAULT_CLICKGUI_MODULES, ...mod } : DEFAULT_CLICKGUI_MODULES}
          connected={Boolean(activePlayer)}
          onUpdateModule={updateModule}
          onRunCommand={(command) => sendProxyCommand(command)}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* 1. KillAura + Modo Bestia */}
          <section className="vs-glass-panel p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-rose-500/15 border border-rose-500/30 flex items-center justify-center">
                <Crosshair className="w-4 h-4 text-rose-400" />
              </div>
              <div>
                <h2 className="font-display text-sm font-bold text-white">KillAura + Modo Bestia</h2>
                <p className="text-[11px] text-zinc-400">Críticos forzados (-0.0784), Blink Burst y Órbita adaptativa</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => updateModule({ kaEnabled: !mod?.killaura })}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                  mod?.killaura
                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                    : 'border-white/10 bg-white/[0.04] text-zinc-400'
                }`}
              >
                {mod?.killaura ? 'KillAura ON' : 'KillAura OFF'}
              </button>
              <button
                type="button"
                onClick={() => updateModule({ beastMode: !mod?.beastMode })}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                  mod?.beastMode
                    ? 'border-rose-500/60 bg-rose-500/25 text-rose-100'
                    : 'border-white/10 bg-white/[0.04] text-zinc-400'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                {mod?.beastMode ? 'Bestia ON' : 'Modo Bestia'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <button
              type="button"
              onClick={() => updateModule({ beastOrbit: !(mod?.beastOrbit !== false) })}
              className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                mod?.beastOrbit !== false ? 'border-[var(--vs-accent)] bg-white/10 text-white' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              Órbita Bestia: {mod?.beastOrbit !== false ? 'ON' : 'Blink'}
            </button>
            <button
              type="button"
              onClick={() => updateModule({ kaCrit: !(mod?.kaCrit !== false) })}
              className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                mod?.kaCrit !== false ? 'border-[var(--vs-accent)] bg-white/10 text-white' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              Auto-Crit: {mod?.kaCrit !== false ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => updateModule({ kaMobs: !mod?.kaMobs })}
              className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                mod?.kaMobs ? 'border-[var(--vs-accent)] bg-white/10 text-white' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              Atacar Mobs: {mod?.kaMobs ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs">
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>Rango</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.kaRange ?? 6}b</span></span>
              <input
                type="range"
                min={3}
                max={24}
                step={0.5}
                value={mod?.kaRange ?? 6}
                onChange={(e) => updateModule({ kaRange: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>Rango Bestia</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.beastRange ?? 12}b</span></span>
              <input
                type="range"
                min={4}
                max={28}
                step={0.5}
                value={mod?.beastRange ?? 12}
                onChange={(e) => updateModule({ beastRange: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>CPS</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.kaCps ?? 12}</span></span>
              <input
                type="range"
                min={1}
                max={20}
                step={1}
                value={mod?.kaCps ?? 12}
                onChange={(e) => updateModule({ kaCps: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs pt-2 border-t border-white/[0.06]">
            <span className="text-zinc-400">
              Objetivo:{' '}
              <span className="font-mono text-zinc-100">
                {mod?.activeTarget ? `${mod.activeTarget.name} (${mod.activeTarget.dist}b)` : 'Ninguno en rango'}
              </span>
            </span>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={excludeInput}
                onChange={(e) => setExcludeInput(e.target.value)}
                placeholder="Excluir amigo..."
                className="w-32 px-2 py-1 rounded bg-black/35 border border-white/10 text-xs text-zinc-200 focus:outline-none focus:border-[var(--vs-accent)]"
              />
              <button
                type="button"
                onClick={() => {
                  const name = excludeInput.trim().toLowerCase()
                  if (!name || !activePlayer) return
                  const next = Array.from(new Set([...(activePlayer.excluded || []), name]))
                  updateModule({ excluded: next })
                  setExcludeInput('')
                }}
                className="px-2 py-1 rounded border border-white/10 bg-white/[0.05] text-zinc-200 hover:bg-white/10"
              >
                +
              </button>
            </div>
          </div>
          {activePlayer && activePlayer.excluded.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {activePlayer.excluded.map(ex => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => updateModule({ excluded: activePlayer.excluded.filter(x => x !== ex) })}
                  className="px-2 py-0.5 rounded border border-white/10 bg-white/[0.04] text-zinc-300 hover:border-rose-500/40"
                  title="Clic para quitar de excluidos"
                >
                  {ex} ×
                </button>
              ))}
            </div>
          )}
        </section>

        {/* 2. AutoMine: mined blocks are within normal reach; no player movement */}
        <section className="vs-glass-panel p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
                <Pickaxe className="w-4 h-4 text-amber-400" />
              </div>
              <div>
                <h2 className="font-display text-sm font-bold text-white">AutoMine</h2>
                <p className="text-[11px] text-zinc-400">Minerales cargados al alcance normal; sin movimiento automático</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => updateModule({ autoMine: !mod?.autoMine })}
              className={`px-3.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                mod?.autoMine
                  ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                  : 'border-white/10 bg-white/[0.04] text-zinc-400'
              }`}
            >
              {mod?.autoMine ? 'AutoMine ON' : 'AutoMine OFF'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <button
              type="button"
              onClick={() => updateModule({ autoMineAutoCollect: !(mod?.autoMineAutoCollect !== false) })}
              className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors ${
                mod?.autoMineAutoCollect !== false ? 'border-[var(--vs-accent)] bg-white/10 text-white' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              AutoCollect: {mod?.autoMineAutoCollect !== false ? 'ON' : 'OFF'}
            </button>
            <button type="button" onClick={() => updateModule({ autoMineAutoEat: !(mod?.autoMineAutoEat !== false) })} className={`px-2.5 py-1.5 rounded-lg border text-left ${mod?.autoMineAutoEat !== false ? 'border-[var(--vs-accent)] bg-white/10 text-white' : 'border-white/10 bg-white/[0.02] text-zinc-400'}`}>
              AutoEat: {mod?.autoMineAutoEat !== false ? 'ON' : 'OFF'}
            </button>
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>Veta mínima</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.autoMineMinVein ?? 1}</span></span>
              <input
                type="range"
                min={1}
                max={16}
                step={1}
                value={mod?.autoMineMinVein ?? 1}
                onChange={(e) => updateModule({ autoMineMinVein: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            {([
              ['Radio', 'autoMineRadius', 8, 128, 4, 'b'],
              ['Velocidad al caminar', 'autoMineWalkSpeed', 0.12, 0.6, 0.04, ''],
              ['Distancia de minería', 'autoMineDistance', 2.5, 5, 0.1, 'b'],
              ['Salud mínima', 'autoMineMinHealth', 1, 20, 1, '/20']
            ] as const).map(([label, key, min, max, step, suffix]) => {
              const value = Number(mod?.[key] ?? min)
              return <label key={key} className="flex flex-col gap-1 text-zinc-400">
                <span className="flex justify-between"><span>{label}</span><span className="font-mono text-zinc-200">{value}{suffix}</span></span>
                <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => updateModule({ [key]: Number(e.target.value) })} className="accent-[var(--vs-accent)]" />
              </label>
            })}
          </div>

          <div>
            <div className="text-[11px] text-zinc-400 mb-1.5">Minerales objetivo:</div>
            <div className="flex flex-wrap gap-1.5">
              {ORE_OPTIONS.map(o => {
                const selected = o.id === 'all'
                  ? ORE_OPTIONS.filter(option => option.id !== 'all').every(option => mod?.autoMineTypes?.[option.id] === true)
                  : mod?.autoMineTypes?.[o.id] === true
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => toggleAutoMineOre(o.id)}
                    className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors ${
                      selected
                        ? 'border-amber-500/50 bg-amber-500/20 text-amber-100'
                        : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {o.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-2 border-t border-white/[0.06] font-mono tabular-nums">
            <span className="text-zinc-300">
              Estado: <span className="text-amber-300">{mod?.autoMineState || 'idle'}</span> · {mod?.autoMineLastAction || 'Inactivo'}
            </span>
            <span className="text-emerald-300">Minados: {mod?.autoMineMinedCount ?? 0}</span>
          </div>
        </section>

        {/* 3. Fly & CreativeFly (Corregido) */}
        <section className="vs-glass-panel p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
                <Wind className="w-4 h-4 text-sky-400" />
              </div>
              <div>
                <h2 className="font-display text-sm font-bold text-white">Fly & CreativeFly (Corregido)</h2>
                <p className="text-[11px] text-zinc-400">Habilidades reales + control de delta/hover anti-kick en servidor</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => updateModule({ fly: !mod?.fly })}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                  mod?.fly
                    ? 'border-sky-500/50 bg-sky-500/20 text-sky-100'
                    : 'border-white/10 bg-white/[0.04] text-zinc-400'
                }`}
              >
                {mod?.fly ? 'Fly ON' : 'Fly OFF'}
              </button>
              <button
                type="button"
                onClick={() => updateModule({ creativeFly: !mod?.creativeFly })}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                  mod?.creativeFly
                    ? 'border-indigo-500/50 bg-indigo-500/20 text-indigo-100'
                    : 'border-white/10 bg-white/[0.04] text-zinc-400'
                }`}
              >
                {mod?.creativeFly ? 'Doble Salto ON' : 'Doble Salto'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>Velocidad Horizontal</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.flyHSpeed ?? 2}</span></span>
              <input
                type="range"
                min={0.5}
                max={10}
                step={0.5}
                value={mod?.flyHSpeed ?? 2}
                onChange={(e) => updateModule({ flyHSpeed: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>Velocidad Ascenso</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.flyAscendSpeed ?? mod?.flyVSpeed ?? 1.5}</span></span>
              <input
                type="range"
                min={0.5}
                max={10}
                step={0.5}
                value={mod?.flyAscendSpeed ?? mod?.flyVSpeed ?? 1.5}
                onChange={(e) => updateModule({ flyAscendSpeed: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-zinc-400">
              <span className="flex justify-between"><span>Velocidad Descenso</span><span className="font-mono text-zinc-200 tabular-nums">{mod?.flyDescendSpeed ?? 1.5}</span></span>
              <input
                type="range"
                min={0.5}
                max={10}
                step={0.5}
                value={mod?.flyDescendSpeed ?? 1.5}
                onChange={(e) => updateModule({ flyDescendSpeed: Number(e.target.value) })}
                className="accent-[var(--vs-accent)]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <button
              type="button"
              onClick={() => updateModule({ flyMotion: !mod?.flyMotion })}
              className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                mod?.flyMotion !== false ? 'border-sky-500/50 bg-sky-500/15 text-sky-100' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              Fly Motion: {mod?.flyMotion !== false ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => updateModule({ flyAntiborder: !mod?.flyAntiborder })}
              className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                mod?.flyAntiborder ? 'border-sky-500/50 bg-sky-500/15 text-sky-100' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              Anti-Borde (0..1200): {mod?.flyAntiborder ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => updateModule({ noFall: !mod?.noFall })}
              className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                mod?.noFall ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-100' : 'border-white/10 bg-white/[0.02] text-zinc-400'
              }`}
            >
              NoFall (Anti-Caída): {mod?.noFall ? 'ON' : 'OFF'}
            </button>
          </div>
        </section>

        {/* 4. HUD / diagnostics */}
        <section className="vs-glass-panel p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-500/30 flex items-center justify-center">
                <Shield className="w-4 h-4 text-violet-400" />
              </div>
              <div>
                <h2 className="font-display text-sm font-bold text-white">HUD / ESP</h2>
                <p className="text-[11px] text-zinc-400">Estado del Arraylist y herramientas de visualización</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-[11px]">
            {([
              ['arraylist', 'Arraylist', Compass],
              ['fullbright', 'Fullbright', Eye],
              ['oreEsp', 'OreESP', Pickaxe],
              ['storageEsp', 'StorageESP', Save],
              ['tracers', 'Tracers', Crosshair],
              ['radar', 'Radar', RefreshCw]
            ] as const).map(([key, label]) => {
              const active = !!mod?.[key]
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => updateModule({ [key]: !active })}
                  className={`px-2 py-1.5 rounded border font-medium transition-colors ${
                    active ? 'border-[var(--vs-accent)] bg-white/10 text-white' : 'border-white/10 bg-white/[0.02] text-zinc-400'
                  }`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </section>
      </div>
      )}

      {/* Consola de comandos & Entidades cercanas */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="vs-glass-panel p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-display font-bold text-white">
              <Terminal className="w-4 h-4 text-[var(--vs-accent)]" />
              Consola & Comandos de Chat (.tpmine, .bestia, .fly, .disabler)
            </div>
            <div className="flex gap-1.5 text-[11px]">
              {['.bestia on', '.tpmine on', '.fly on', '.disabler lifeboat'].map(q => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendProxyCommand(q)}
                  className="px-2 py-0.5 rounded border border-white/10 bg-white/[0.04] hover:bg-white/10 font-mono text-zinc-300"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          <div className="h-52 overflow-y-auto rounded-lg bg-black/45 border border-white/[0.06] p-3 font-mono text-[11px] space-y-1">
            {(proxyState?.logs || []).length === 0 ? (
              <div className="text-zinc-500">Sin registros aún. Inicia el Vanish Proxy para ver actividad del relay.</div>
            ) : (
              proxyState?.logs.map(l => (
                <div key={l.id} className="flex gap-2 leading-relaxed">
                  <span className="text-zinc-500 shrink-0">{l.ts}</span>
                  <span className={
                    l.level === 'error' ? 'text-rose-400' : l.level === 'auth' ? 'text-amber-300' : 'text-zinc-200'
                  }>
                    {l.text}
                  </span>
                </div>
              ))
            )}
          </div>

          <form
            onSubmit={(e) => { e.preventDefault(); sendProxyCommand() }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="Ej: .tpmine ores diamond,iron  |  .bestia on  |  .tp 100 70 100"
              className="flex-1 px-3 py-2 rounded-lg bg-black/40 border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-[var(--vs-accent)]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg vs-accent-btn text-white text-xs font-semibold"
            >
              <Send className="w-3.5 h-3.5" />
              Enviar
            </button>
          </form>
        </section>

        <section className="vs-glass-panel p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-white">
              Entidades Cercanas ({activePlayer?.nearbyEntities.length || 0})
            </h2>
            <span className="text-[11px] font-mono text-zinc-400">Rango ≤ 96b</span>
          </div>
          <div className="h-64 overflow-y-auto rounded-lg border border-white/[0.06] bg-black/30">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-zinc-950/90 text-[11px] text-zinc-400 border-b border-white/[0.06]">
                <tr>
                  <th className="px-3 py-2 font-medium">Entidad / Jugador</th>
                  <th className="px-3 py-2 font-medium">Tipo</th>
                  <th className="px-3 py-2 font-medium text-right">Dist.</th>
                  <th className="px-3 py-2 font-medium text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] font-mono tabular-nums">
                {!activePlayer || activePlayer.nearbyEntities.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-8 text-center text-zinc-500 font-sans">
                      Sin entidades cercanas detectadas.
                    </td>
                  </tr>
                ) : (
                  activePlayer.nearbyEntities.map(ent => (
                    <tr key={ent.rid} className="hover:bg-white/[0.03]">
                      <td className="px-3 py-1.5 text-zinc-100 font-sans truncate max-w-[160px]">{ent.name}</td>
                      <td className="px-3 py-1.5 text-zinc-400">{ent.tipo}</td>
                      <td className="px-3 py-1.5 text-right text-amber-300">{ent.dist}m</td>
                      <td className="px-3 py-1.5 text-right">
                        {ent.tipo === 'player' && ent.name && (
                          <button
                            type="button"
                            onClick={() => {
                              const clean = ent.name.toLowerCase()
                              const next = Array.from(new Set([...(activePlayer.excluded || []), clean]))
                              updateModule({ excluded: next })
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/10 bg-white/[0.04] hover:border-rose-500/40 text-[11px] text-zinc-300 font-sans"
                            title="Excluir de KillAura"
                          >
                            <Ban className="w-3 h-3" /> Excluir
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  )
}
