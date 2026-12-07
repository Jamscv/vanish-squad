import { useEffect, useMemo, useRef, useState } from 'react'
import { RotateCcw, Search, Smartphone } from 'lucide-react'

export interface ClickGuiModulesState {
  killaura: boolean
  beastMode: boolean
  beastOrbit: boolean
  kaRange: number
  beastRange: number
  kaCps: number
  kaMobs: boolean
  kaCrit: boolean
  tpaura: boolean
  tpMine: boolean
  tpMineTp: boolean
  tpMineHop: number
  tpMineRadius: number
  tpMineOres: string[]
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
  tpMineMinVein: number
  tpMineDistance: number
  tpMineMinHealth: number
  tpMineAutoCollect: boolean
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

interface ProxyClickGuiProps {
  modules: ClickGuiModulesState
  connected: boolean
  onUpdateModule: (patch: Record<string, unknown>) => void
  onRunCommand: (command: string) => void
}

type CategoryId = 'Combat' | 'Exploits' | 'Movement' | 'World' | 'Render' | 'Other'

interface ColumnPos {
  x: number
  y: number
  collapsed: boolean
}

const DEFAULT_POSITIONS: Record<CategoryId, ColumnPos> = {
  Combat: { x: 0, y: 0, collapsed: false },
  Exploits: { x: 205, y: 0, collapsed: false },
  Movement: { x: 410, y: 0, collapsed: false },
  World: { x: 615, y: 0, collapsed: false },
  Render: { x: 820, y: 0, collapsed: false },
  Other: { x: 1025, y: 0, collapsed: false }
}

const STORAGE_KEY = 'vp_clickgui_layout_v1'
const KEYBIND_STORAGE_KEY = 'vp_clickgui_keybinds_v1'
const KEYBINDABLE_IDS = new Set(['automine', 'tpmine', 'arraylist', 'fullbright', 'oreesp', 'storageesp', 'tracers', 'radar', 'killaura', 'beastmode', 'crit', 'tpaura', 'infreach', 'aimbot', 'fly', 'creativefly', 'noclip', 'antiborder', 'nofall', 'clickguisneak', 'joinmsg', 'clickgui'])

interface SettingControl {
  kind: 'slider' | 'toggle' | 'choice' | 'ores'
  label: string
  key: string
  min?: number
  max?: number
  step?: number
  choices?: Array<{ id: string; label: string }>
}

interface GuiModuleDef {
  id: string
  name: string
  enabled: boolean
  onToggle: () => void
  settings?: SettingControl[]
}

const ORE_LIST = [
  { id: 'all', label: 'All' }, { id: 'diamond', label: 'Diamond' },
  { id: 'ancient_debris', label: 'Debris' }, { id: 'iron', label: 'Iron' },
  { id: 'gold', label: 'Gold' }, { id: 'emerald', label: 'Emerald' },
  { id: 'coal', label: 'Coal' }, { id: 'lapis', label: 'Lapis' },
  { id: 'redstone', label: 'Redstone' }, { id: 'copper', label: 'Copper' },
  { id: 'quartz', label: 'Quartz' }
]

export function ProxyClickGui ({
  modules,
  connected,
  onUpdateModule,
  onRunCommand
}: ProxyClickGuiProps) {
  const [query, setQuery] = useState('')
  const [expandedMod, setExpandedMod] = useState<string | null>('killaura')
  const [bindingId, setBindingId] = useState<string | null>(null)
  const [keybinds, setKeybinds] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem(KEYBIND_STORAGE_KEY) || '{}') } catch { return {} }
  })
  const [keybindsLoaded, setKeybindsLoaded] = useState(false)
  const [layout, setLayout] = useState<Record<CategoryId, ColumnPos>>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) return { ...DEFAULT_POSITIONS, ...JSON.parse(saved) }
    } catch { /* ignore */ }
    return DEFAULT_POSITIONS
  })

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(layout))
    } catch { /* ignore */ }
  }, [layout])

  useEffect(() => {
    let active = true
    void fetch('/api/proxy/keybinds').then(response => response.ok ? response.json() : null).then(payload => {
      if (active && payload?.keybinds && typeof payload.keybinds === 'object') setKeybinds(payload.keybinds)
    }).catch(() => {}).finally(() => { if (active) setKeybindsLoaded(true) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!keybindsLoaded) return
    try { localStorage.setItem(KEYBIND_STORAGE_KEY, JSON.stringify(keybinds)) } catch { /* ignore */ }
    void fetch('/api/proxy/keybinds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keybinds }) }).catch(() => {})
  }, [keybinds, keybindsLoaded])

  const dragRef = useRef<{
    cat: CategoryId
    startMouseX: number
    startMouseY: number
    startX: number
    startY: number
  } | null>(null)

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d) return
      const nx = Math.max(0, d.startX + (e.clientX - d.startMouseX))
      const ny = Math.max(0, d.startY + (e.clientY - d.startMouseY))
      setLayout(prev => ({
        ...prev,
        [d.cat]: { ...prev[d.cat], x: nx, y: ny }
      }))
    }
    const onUp = () => { dragRef.current = null }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [])

  const categories: Record<CategoryId, GuiModuleDef[]> = useMemo(() => ({
    Combat: [
      {
        id: 'killaura',
        name: 'KillAura',
        enabled: !!modules.killaura,
        onToggle: () => onUpdateModule({ kaEnabled: !modules.killaura }),
        settings: [
          { kind: 'slider', label: 'Range', key: 'kaRange', min: 3, max: 24, step: 0.5 },
          { kind: 'slider', label: 'CPS', key: 'kaCps', min: 1, max: 20, step: 1 },
          { kind: 'toggle', label: 'Target Mobs', key: 'kaMobs' }
        ]
      },
      {
        id: 'beastmode',
        name: 'ModoBestia',
        enabled: !!modules.beastMode,
        onToggle: () => onUpdateModule({ beastMode: !modules.beastMode }),
        settings: [
          { kind: 'slider', label: 'Beast Range', key: 'beastRange', min: 4, max: 28, step: 0.5 },
          { kind: 'toggle', label: 'Auto Orbit', key: 'beastOrbit' }
        ]
      },
      {
        id: 'crit',
        name: 'Criticals',
        enabled: modules.kaCrit !== false,
        onToggle: () => onUpdateModule({ kaCrit: !(modules.kaCrit !== false) })
      },
      {
        id: 'tpaura',
        name: 'TPAura',
        enabled: !!modules.tpaura,
        onToggle: () => onUpdateModule({ tpaura: !modules.tpaura })
      },
      {
        id: 'infreach',
        name: 'InfiniteReach',
        enabled: !!modules.infinitereach,
        onToggle: () => onUpdateModule({ infinitereach: !modules.infinitereach })
      },
      {
        id: 'aimbot',
        name: 'Aimbot',
        enabled: !!modules.aimbot,
        onToggle: () => onUpdateModule({ aimbot: !modules.aimbot })
      }
    ],
    Exploits: [
      {
        id: 'nofall',
        name: 'NoFall',
        enabled: !!modules.noFall,
        onToggle: () => onUpdateModule({ noFall: !modules.noFall })
      }
    ],
    Movement: [
      {
        id: 'fly',
        name: 'Flight',
        enabled: !!modules.fly,
        onToggle: () => onUpdateModule({ fly: !modules.fly }),
        settings: [
          { kind: 'slider', label: 'H-Speed', key: 'flyHSpeed', min: 0.5, max: 10, step: 0.5 },
          { kind: 'slider', label: 'Ascenso', key: 'flyAscendSpeed', min: 0.5, max: 10, step: 0.5 },
          { kind: 'slider', label: 'Descenso', key: 'flyDescendSpeed', min: 0.5, max: 10, step: 0.5 },
          { kind: 'toggle', label: 'Motion', key: 'flyMotion' },
          { kind: 'toggle', label: 'AntiBorder', key: 'flyAntiborder' }
        ]
      },
      {
        id: 'creativefly',
        name: 'CreativeFly',
        enabled: !!modules.creativeFly,
        onToggle: () => onUpdateModule({ creativeFly: !modules.creativeFly })
      },
      {
        id: 'noclip',
        name: 'NoClip',
        enabled: !!modules.noclip,
        onToggle: () => onUpdateModule({ noclip: !modules.noclip })
      },
      {
        id: 'antiborder',
        name: 'AntiBorder',
        enabled: !!modules.flyAntiborder,
        onToggle: () => onUpdateModule({ flyAntiborder: !modules.flyAntiborder })
      }
    ],
    World: [
      {
        id: 'automine',
        name: 'AutoMine',
        enabled: !!modules.autoMine,
        onToggle: () => onUpdateModule({ autoMine: !modules.autoMine }),
        settings: [
          { kind: 'slider', label: 'Veta mínima', key: 'autoMineMinVein', min: 1, max: 16, step: 1 },
          { kind: 'slider', label: 'Radio de búsqueda', key: 'autoMineRadius', min: 8, max: 128, step: 4 },
          { kind: 'slider', label: 'Velocidad al caminar', key: 'autoMineWalkSpeed', min: 0.12, max: 0.6, step: 0.04 },
          { kind: 'slider', label: 'Distancia de minería', key: 'autoMineDistance', min: 2.5, max: 5, step: 0.1 },
          { kind: 'slider', label: 'Salud mínima', key: 'autoMineMinHealth', min: 1, max: 20, step: 1 },
          { kind: 'toggle', label: 'AutoEat', key: 'autoMineAutoEat' },
          { kind: 'toggle', label: 'AutoCollect', key: 'autoMineAutoCollect' },
          { kind: 'ores', label: 'Minerales', key: 'autoMineTypes' }
        ]
      },
      {
        id: 'tpmine',
        name: 'TP-Mine',
        enabled: !!modules.tpMine,
        onToggle: () => onUpdateModule({ tpMine: !modules.tpMine }),
        settings: [
          { kind: 'toggle', label: 'Movimiento por teletransporte autorizado', key: 'tpMineTp' },
          { kind: 'slider', label: 'Velocidad de salto', key: 'tpMineHop', min: 1, max: 6, step: 0.5 },
          { kind: 'slider', label: 'Radio de búsqueda', key: 'tpMineRadius', min: 8, max: 128, step: 4 },
          { kind: 'slider', label: 'Veta mínima', key: 'tpMineMinVein', min: 1, max: 16, step: 1 },
          { kind: 'slider', label: 'Distancia de minería', key: 'tpMineDistance', min: 2.5, max: 5, step: 0.1 },
          { kind: 'slider', label: 'Salud mínima', key: 'tpMineMinHealth', min: 1, max: 20, step: 1 },
          { kind: 'toggle', label: 'AutoCollect', key: 'tpMineAutoCollect' },
          { kind: 'ores', label: 'Minerales', key: 'tpMineOres' }
        ]
      },
      {
        id: 'lifeboatdiagnostics',
        name: 'RelayDiagnostics',
        enabled: false,
        onToggle: () => onRunCommand('.lifeboatmode diagnose')
      },
      {
        id: 'surfacetp',
        name: 'SurfaceTP',
        enabled: false,
        onToggle: () => onRunCommand('.surfacetp')
      }
    ],
    Render: [
      {
        id: 'oreesp',
        name: 'OreESP',
        enabled: !!modules.oreEsp,
        onToggle: () => onUpdateModule({ oreEsp: !modules.oreEsp })
      },
      {
        id: 'storageesp',
        name: 'StorageESP',
        enabled: !!modules.storageEsp,
        onToggle: () => onUpdateModule({ storageEsp: !modules.storageEsp })
      },
      {
        id: 'tracers',
        name: 'Tracers',
        enabled: !!modules.tracers,
        onToggle: () => onUpdateModule({ tracers: !modules.tracers })
      },
      {
        id: 'fullbright',
        name: 'Fullbright',
        enabled: !!modules.fullbright,
        onToggle: () => onUpdateModule({ fullbright: !modules.fullbright })
      },
      {
        id: 'radar',
        name: 'RadarHUD',
        enabled: !!modules.radar,
        onToggle: () => onUpdateModule({ radar: !modules.radar })
      }
    ],
    Other: [
      {
        id: 'arraylist',
        name: 'Arraylist',
        enabled: modules.arraylist !== false,
        onToggle: () => onUpdateModule({ arraylist: !(modules.arraylist !== false) })
      },
      {
        id: 'clickguisneak',
        name: 'InGameSneakGUI',
        enabled: !!modules.clickGuiSneak,
        onToggle: () => onUpdateModule({ clickGuiSneak: !modules.clickGuiSneak })
      },
      {
        id: 'joinmsg',
        name: 'JoinMessage',
        enabled: !!modules.joinMessage,
        onToggle: () => onUpdateModule({ joinMessage: !modules.joinMessage })
      },
      {
        id: 'clickgui',
        name: 'OpenMCMenu',
        enabled: false,
        onToggle: () => onUpdateModule({ openInGameGui: true })
      }
    ]
  }), [modules, onRunCommand, onUpdateModule])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName || '')) return
      if (bindingId) {
        if (['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'].includes(event.code)) return
        event.preventDefault()
        if (event.key === 'Escape') { setBindingId(null); return }
        const code = event.code
        setKeybinds(previous => {
          const modifiers = [event.ctrlKey && 'CTRL', event.altKey && 'ALT', event.shiftKey && 'SHIFT'].filter(Boolean)
          const combo = [...modifiers, code].join('+')
          const next = Object.fromEntries(Object.entries(previous).filter(([id, bound]) => id !== bindingId && bound !== combo))
          if (code !== 'Escape' && code !== 'Insert') next[bindingId] = combo
          return next
        })
        setBindingId(null)
        return
      }
      if (event.code === 'Insert') return
      const modifiers = [event.ctrlKey && 'CTRL', event.altKey && 'ALT', event.shiftKey && 'SHIFT'].filter(Boolean)
      const combo = [...modifiers, event.code].join('+')
      const match = Object.entries(keybinds).find(([, code]) => code === combo)
      if (!match || event.repeat) return
      const mod = Object.values(categories).flat().find(item => item.id === match[0])
      if (mod) { event.preventDefault(); mod.onToggle() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bindingId, categories, keybinds])

  const getSettingValue = (key: string): unknown => {
    return (modules as unknown as Record<string, unknown>)[key]
  }

  const toggleOre = (oreId: string, key: string) => {
    if (key === 'autoMineTypes') {
      const current = modules.autoMineTypes || {}
      const next = oreId === 'all'
        ? Object.fromEntries(ORE_LIST.filter(o => o.id !== 'all').map(o => [o.id, !ORE_LIST.filter(option => option.id !== 'all').every(option => current[option.id] === true)]))
        : { ...current, [oreId]: !current[oreId], all: false }
      onUpdateModule({ autoMineTypes: next })
      return
    }
    const cur = modules.tpMineOres || ['all']
    if (oreId === 'all') {
      onUpdateModule({ tpMineOres: cur.includes('all') ? [] : ['all'] })
      return
    }
    const clean = cur.filter(x => x !== 'all')
    const next = clean.includes(oreId) ? clean.filter(x => x !== oreId) : [...clean, oreId]
    onUpdateModule({ tpMineOres: next.length ? next : ['all'] })
  }

  const qLower = query.trim().toLowerCase()

  return (
    <div className="flex flex-col gap-3">
      {/* Toolbar superior del ClickGUI */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#141417] border border-[#b91c1c]/80">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar módulo..."
              className="pl-8 pr-3 py-1 bg-[#0b0b0d] border border-white/10 text-xs text-zinc-100 focus:outline-none focus:border-[#dc2626] w-48"
            />
          </div>
          <span className="text-[11px] font-mono text-zinc-400">
            Clic izq: Activar · Clic der: Ajustes · Arrastra cabeceras · En juego: <span className="text-[#ff4a4a]">.gui</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onUpdateModule({ openInGameGui: true })}
            disabled={!connected}
            className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#991b1b] hover:bg-[#b91c1c] border border-[#ef4444]/60 text-[11px] font-semibold text-white disabled:opacity-45 transition-colors"
            title="Abre el menú de formularios nativos dentro de tu pantalla de Minecraft"
          >
            <Smartphone className="w-3.5 h-3.5" />
            Abrir Menú en Minecraft (.gui)
          </button>
          <button
            type="button"
            onClick={() => setLayout(DEFAULT_POSITIONS)}
            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1b1b20] hover:bg-[#25252c] border border-white/15 text-[11px] text-zinc-300"
          >
            <RotateCcw className="w-3 h-3" />
            Ordenar
          </button>
        </div>
      </div>

      {/* Lienzo de ClickGUI estilo clasico rojo arrastrable */}
      <div className="relative w-full min-h-[540px] overflow-x-auto overflow-y-auto bg-[#0c0c0e]/95 border border-white/10 p-3 select-none">
        <div className="relative min-w-[1230px] min-h-[510px]">
          {(Object.keys(categories) as CategoryId[]).map((cat) => {
            const pos = layout[cat] || DEFAULT_POSITIONS[cat]
            const list = categories[cat].filter(m => !qLower || m.name.toLowerCase().includes(qLower))
            return (
              <div
                key={cat}
                style={{ left: pos.x, top: pos.y, width: 192 }}
                className="absolute border border-[#b91c1c] bg-[#141417]/95 shadow-[0_8px_24px_rgba(0,0,0,0.65)]"
              >
                {/* Cabecera roja arrastrable */}
                <div
                  onPointerDown={(e) => {
                    if ((e.target as HTMLElement).dataset.collapse) return
                    dragRef.current = {
                      cat,
                      startMouseX: e.clientX,
                      startMouseY: e.clientY,
                      startX: pos.x,
                      startY: pos.y
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setLayout(prev => ({ ...prev, [cat]: { ...prev[cat], collapsed: !prev[cat].collapsed } }))
                  }}
                  className="px-2 py-1 bg-gradient-to-b from-[#b91c1c] to-[#7f1d1d] flex items-center justify-between cursor-grab active:cursor-grabbing border-b border-[#dc2626]"
                >
                  <span className="text-[12px] font-semibold text-white tracking-tight">{cat}</span>
                  <button
                    type="button"
                    data-collapse="1"
                    onClick={() => setLayout(prev => ({ ...prev, [cat]: { ...prev[cat], collapsed: !prev[cat].collapsed } }))}
                    className="text-[11px] font-mono text-red-100/90 hover:text-white tabular-nums"
                  >
                    [{list.length}]
                  </button>
                </div>

                {/* Lista de modulos */}
                {!pos.collapsed && (
                  <div className="flex flex-col divide-y divide-white/[0.04]">
                    {list.map((mod) => {
                      const isExpanded = expandedMod === mod.id && !!mod.settings?.length
                      return (
                        <div key={mod.id} className="flex flex-col">
                          <div
                            onClick={mod.onToggle}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              if (mod.settings?.length) {
                                setExpandedMod(isExpanded ? null : mod.id)
                              }
                            }}
                            className={`px-2 py-[5px] flex items-center justify-between cursor-pointer text-[12px] transition-colors ${
                              mod.enabled
                                ? 'text-[#ff3b3b] font-semibold bg-[#dc2626]/[0.10] hover:bg-[#dc2626]/[0.18]'
                                : 'text-[#8e8e98] hover:text-zinc-200 hover:bg-white/[0.04]'
                            }`}
                          >
                            <span className="truncate">{mod.name}</span>
                            <span className="flex items-center gap-1">
                              {KEYBINDABLE_IDS.has(mod.id) && <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); setBindingId(mod.id) }}
                                className={`text-[9px] font-mono px-1 py-0.5 border ${bindingId === mod.id ? 'border-amber-400 text-amber-200' : 'border-white/10 text-zinc-500 hover:text-zinc-200'}`}
                                title="Asignar atajo para el dashboard enfocado"
                              >{bindingId === mod.id ? 'PULSA' : keybinds[mod.id]?.replace(/^(CTRL|ALT|SHIFT)\+/g, '').replace(/^(Key|Digit|Numpad)/, '') || 'KEY'}</button>}
                            {mod.settings?.length ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setExpandedMod(isExpanded ? null : mod.id)
                                }}
                                className="text-[10px] font-mono text-zinc-500 hover:text-zinc-200 px-1"
                                title="Clic derecho para ajustes"
                              >
                                {isExpanded ? 'v' : '>'}
                              </button>
                            ) : null}
                            </span>
                          </div>

                          {/* Ajustes desplegables dentro de la columna */}
                          {isExpanded && mod.settings && (
                            <div className="bg-[#0d0d10] border-t border-[#b91c1c]/40 px-2 py-2 flex flex-col gap-2 text-[11px]">
                              {mod.settings.map((st) => {
                                if (st.kind === 'slider') {
                                  const val = Number(getSettingValue(st.key) ?? st.min ?? 1)
                                  return (
                                    <label key={st.key} className="flex flex-col gap-1 text-zinc-300">
                                      <div className="flex justify-between font-mono tabular-nums">
                                        <span>{st.label}</span>
                                        <span className="text-[#ff4a4a]">{val}</span>
                                      </div>
                                      <input
                                        type="range"
                                        min={st.min}
                                        max={st.max}
                                        step={st.step}
                                        value={val}
                                        onChange={(e) => onUpdateModule({ [st.key]: Number(e.target.value) })}
                                        className="w-full h-1.5 accent-[#dc2626] cursor-pointer"
                                      />
                                    </label>
                                  )
                                }
                                if (st.kind === 'toggle') {
                                  const on = !!getSettingValue(st.key)
                                  return (
                                    <button
                                      key={st.key}
                                      type="button"
                                      onClick={() => onUpdateModule({ [st.key]: !on })}
                                      className="flex items-center justify-between text-left py-0.5 text-zinc-300 hover:text-white"
                                    >
                                      <span>{st.label}</span>
                                      <span className={`font-mono ${on ? 'text-[#ff3b3b] font-semibold' : 'text-zinc-500'}`}>
                                        {on ? 'ON' : 'OFF'}
                                      </span>
                                    </button>
                                  )
                                }
                                if (st.kind === 'choice' && st.choices) {
                                  const cur = String(getSettingValue(st.key) || st.choices[0].id)
                                  return (
                                    <div key={st.key} className="flex flex-col gap-1">
                                      <span className="text-zinc-400">{st.label}</span>
                                      <div className="grid grid-cols-3 gap-1">
                                        {st.choices.map(c => (
                                          <button
                                            key={c.id}
                                            type="button"
                                            onClick={() => onUpdateModule({ [st.key]: c.id })}
                                            className={`px-1 py-0.5 border text-[10px] font-mono ${
                                              cur === c.id
                                                ? 'border-[#dc2626] bg-[#dc2626]/20 text-[#ff4a4a]'
                                                : 'border-white/10 text-zinc-400 hover:text-zinc-200'
                                            }`}
                                          >
                                            {c.label}
                                          </button>
                                        ))}
                                      </div>
                                    </div>
                                  )
                                }
                                if (st.kind === 'ores') {
                                  const curOres = st.key === 'autoMineTypes'
                                    ? Object.entries(modules.autoMineTypes || {}).filter(([, enabled]) => enabled).map(([id]) => id)
                                    : (modules.tpMineOres || ['all'])
                                  return (
                                    <div key={st.key} className="flex flex-col gap-1">
                                      <span className="text-zinc-400">{st.label}</span>
                                      <div className="flex flex-wrap gap-1">
                                        {ORE_LIST.map(o => {
                                          const active = o.id === 'all'
                                            ? (st.key === 'autoMineTypes' ? ORE_LIST.filter(option => option.id !== 'all').every(option => curOres.includes(option.id)) : curOres.includes('all'))
                                            : curOres.includes(o.id)
                                          return (
                                            <button
                                              key={o.id}
                                              type="button"
                                              onClick={() => toggleOre(o.id, st.key)}
                                              className={`px-1.5 py-0.5 border text-[10px] ${
                                                active
                                                  ? 'border-[#dc2626] bg-[#dc2626]/25 text-[#ff4a4a]'
                                                  : 'border-white/10 text-zinc-400'
                                              }`}
                                            >
                                              {o.label}
                                            </button>
                                          )
                                        })}
                                      </div>
                                    </div>
                                  )
                                }
                                return null
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
