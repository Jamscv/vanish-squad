import { X, RotateCcw, Palette, LayoutGrid, Sparkles, Sliders } from 'lucide-react'
import {
  ACCENT_PRESETS,
  DEFAULT_THEME_PREFS,
  type AuroraIntensity,
  type CornerMode,
  type DensityMode,
  type SquadLayoutMode,
  type SurfaceMode,
  type ThemePreferences
} from '../lib/themePrefs'

interface ThemeCustomizerDrawerProps {
  open: boolean
  prefs: ThemePreferences
  onChange: (next: ThemePreferences) => void
  onClose: () => void
}

export function ThemeCustomizerDrawer ({
  open,
  prefs,
  onChange,
  onClose
}: ThemeCustomizerDrawerProps) {
  if (!open) return null

  const update = <K extends keyof ThemePreferences>(key: K, value: ThemePreferences[K]) => {
    onChange({ ...prefs, [key]: value })
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-sm" onClick={onClose}>
      <aside
        className="w-full max-w-md h-full bg-[#0a0406]/95 backdrop-blur-2xl border-l border-red-950/60 flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-red-950/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg vs-accent-gradient flex items-center justify-center shadow-lg">
              <Palette className="w-4 h-4 text-white" />
            </div>
            <div>
              <h2 className="font-display text-sm font-semibold text-white">Personalización del panel</h2>
              <p className="text-[11px] text-zinc-400">Estilo rojo oscuro glass y organización del espacio</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg border border-white/[0.08] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-300 hover:text-white transition-colors"
            aria-label="Cerrar personalización"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Nombre del panel */}
          <div className="space-y-2">
            <label className="text-xs font-medium text-zinc-300 block">Nombre del panel</label>
            <input
              type="text"
              value={prefs.panelTitle}
              maxLength={28}
              onChange={(e) => update('panelTitle', e.target.value)}
              placeholder="Vanish Squad"
              className="w-full rounded-lg border border-white/[0.1] bg-black/40 px-3 py-2 text-xs text-white focus:outline-none focus:border-[var(--vs-accent)]"
            />
          </div>

          {/* Paleta de rojos y acento */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <Sparkles className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
                Tono rojo / acento
              </span>
              <span className="font-mono text-[11px] text-zinc-400 uppercase">{prefs.accentHex}</span>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {ACCENT_PRESETS.map((preset) => {
                const active = prefs.accentPreset === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChange({ ...prefs, accentPreset: preset.id, accentHex: preset.hex })}
                    className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border text-[11px] transition-all ${active ? 'border-white/50 bg-white/[0.08] text-white' : 'border-white/[0.08] bg-white/[0.02] text-zinc-400 hover:border-white/20 hover:text-zinc-200'}`}
                  >
                    <span
                      className="w-6 h-6 rounded-full border border-white/20 shadow-inner"
                      style={{ background: `linear-gradient(135deg, ${preset.hex}, ${preset.secondaryHex})` }}
                    />
                    <span className="truncate w-full text-center">{preset.label}</span>
                  </button>
                )
              })}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2">
              <span className="text-xs text-zinc-300">Color personalizado</span>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={prefs.accentHex}
                  onChange={(e) => onChange({ ...prefs, accentPreset: 'custom', accentHex: e.target.value })}
                  className="w-8 h-7 rounded border border-white/20 bg-transparent cursor-pointer"
                />
                <input
                  type="text"
                  value={prefs.accentHex}
                  onChange={(e) => onChange({ ...prefs, accentPreset: 'custom', accentHex: e.target.value })}
                  className="w-20 rounded border border-white/[0.1] bg-black/50 px-2 py-1 text-[11px] font-mono text-zinc-200"
                />
              </div>
            </div>
          </div>

          {/* Aurora y superficie */}
          <div className="space-y-3 pt-2 border-t border-white/[0.07]">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <Sliders className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
              Atmósfera y cristal
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-zinc-400 block">Aurora roja superior</span>
              <div className="grid grid-cols-3 gap-2">
                {([
                  ['vivid', 'Intensa'],
                  ['subtle', 'Sutil'],
                  ['off', 'Apagada']
                ] as Array<[AuroraIntensity, string]>).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => update('aurora', val)}
                    className={`py-2 rounded-lg border text-xs font-medium transition-colors ${prefs.aurora === val ? 'vs-accent-pill text-white' : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="text-[11px] text-zinc-400 block">Material de tarjetas</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    ['glass', 'Cristal'],
                    ['solid', 'Sólido']
                  ] as Array<[SurfaceMode, string]>).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => update('surface', val)}
                      className={`py-2 rounded-lg border text-xs font-medium transition-colors ${prefs.surface === val ? 'vs-accent-pill text-white' : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-zinc-400 block">Bordes</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    ['rounded', 'Suaves'],
                    ['sharp', 'Tácticos']
                  ] as Array<[CornerMode, string]>).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => update('corners', val)}
                      className={`py-2 rounded-lg border text-xs font-medium transition-colors ${prefs.corners === val ? 'vs-accent-pill text-white' : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Organizacion y densidad */}
          <div className="space-y-3 pt-2 border-t border-white/[0.07]">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <LayoutGrid className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
              Orden y distribución
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-zinc-400 block">Modo de escuadrón</span>
              <div className="grid grid-cols-2 gap-2">
                {([
                  ['organized', 'Ordenado por secciones'],
                  ['all-in-one', 'Todo apilado']
                ] as Array<[SquadLayoutMode, string]>).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => update('squadLayout', val)}
                    className={`py-2 px-2 rounded-lg border text-xs font-medium transition-colors ${prefs.squadLayout === val ? 'vs-accent-pill text-white' : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-zinc-400 block">Espaciado (densidad)</span>
              <div className="grid grid-cols-3 gap-2">
                {([
                  ['compact', 'Compacto'],
                  ['normal', 'Normal'],
                  ['spacious', 'Amplio']
                ] as Array<[DensityMode, string]>).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => update('density', val)}
                    className={`py-2 rounded-lg border text-xs font-medium transition-colors ${prefs.density === val ? 'vs-accent-pill text-white' : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 cursor-pointer">
                <span className="text-xs text-zinc-200">Mostrar barra lateral de cuentas</span>
                <input
                  type="checkbox"
                  checked={prefs.showSidebar}
                  onChange={(e) => update('showSidebar', e.target.checked)}
                  className="accent-[var(--vs-accent)]"
                />
              </label>

              <label className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 cursor-pointer">
                <span className="text-xs text-zinc-200">Mostrar acceso Google Drive en Escuadrón</span>
                <input
                  type="checkbox"
                  checked={prefs.showDriveBanner}
                  onChange={(e) => update('showDriveBanner', e.target.checked)}
                  className="accent-[var(--vs-accent)]"
                />
              </label>

              <label className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 cursor-pointer">
                <span className="text-xs text-zinc-200">Mostrar barra de Radio Cocoteo FM</span>
                <input
                  type="checkbox"
                  checked={prefs.showRadio}
                  onChange={(e) => update('showRadio', e.target.checked)}
                  className="accent-[var(--vs-accent)]"
                />
              </label>
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-white/[0.08] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_THEME_PREFS)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-zinc-300"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Restablecer
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg vs-accent-btn text-xs font-semibold text-white"
          >
            Listo
          </button>
        </div>
      </aside>
    </div>
  )
}
