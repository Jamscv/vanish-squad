export type AuroraIntensity = 'subtle' | 'vivid' | 'off'
export type SurfaceMode = 'glass' | 'solid'
export type DensityMode = 'compact' | 'normal' | 'spacious'
export type CornerMode = 'rounded' | 'sharp'
export type SquadLayoutMode = 'organized' | 'all-in-one'

export interface ThemePreferences {
  panelTitle: string
  accentPreset: string
  accentHex: string
  aurora: AuroraIntensity
  surface: SurfaceMode
  density: DensityMode
  corners: CornerMode
  showSidebar: boolean
  squadLayout: SquadLayoutMode
  showRadio: boolean
  showDriveBanner: boolean
}

export interface AccentPreset {
  id: string
  label: string
  hex: string
  secondaryHex: string
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'dark-red', label: 'Rojo Oscuro', hex: '#991b1b', secondaryHex: '#450a0a' },
  { id: 'blood', label: 'Sangre', hex: '#7f1d1d', secondaryHex: '#3b0707' },
  { id: 'garnet', label: 'Granate', hex: '#881337', secondaryHex: '#3f0718' },
  { id: 'crimson-dark', label: 'Carmesí', hex: '#b91c1c', secondaryHex: '#5c0d0d' },
  { id: 'ruby-dark', label: 'Rubí Oscuro', hex: '#9f1239', secondaryHex: '#4c0519' }
]

export const DEFAULT_THEME_PREFS: ThemePreferences = {
  panelTitle: 'Vanish Squad',
  accentPreset: 'dark-red',
  accentHex: '#991b1b',
  aurora: 'vivid',
  surface: 'glass',
  density: 'normal',
  corners: 'rounded',
  showSidebar: true,
  squadLayout: 'organized',
  showRadio: true,
  showDriveBanner: true
}

const STORAGE_KEY = 'vs_theme_prefs_v3'

export function hexToRgbTuple (hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim()
  const full = clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6)
  const num = parseInt(full, 16)
  if (!Number.isFinite(num)) return [153, 27, 27]
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

export function loadThemePreferences (): ThemePreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_THEME_PREFS
    const parsed = JSON.parse(raw)
    return {
      ...DEFAULT_THEME_PREFS,
      ...(parsed && typeof parsed === 'object' ? parsed : {})
    }
  } catch {
    return DEFAULT_THEME_PREFS
  }
}

export function saveThemePreferences (prefs: ThemePreferences) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch { /* ignorar si storage está bloqueado */ }
}

export function applyThemeCssVariables (prefs: ThemePreferences) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const preset = ACCENT_PRESETS.find(p => p.id === prefs.accentPreset)
  const primaryHex = prefs.accentPreset === 'custom' ? prefs.accentHex : (preset?.hex || prefs.accentHex || '#991b1b')
  const secondaryHex = prefs.accentPreset === 'custom' ? prefs.accentHex : (preset?.secondaryHex || '#450a0a')
  const [r, g, b] = hexToRgbTuple(primaryHex)
  const [r2, g2, b2] = hexToRgbTuple(secondaryHex)

  root.style.setProperty('--vs-accent', primaryHex)
  root.style.setProperty('--vs-accent-rgb', `${r}, ${g}, ${b}`)
  root.style.setProperty('--vs-accent-2-rgb', `${r2}, ${g2}, ${b2}`)
  root.style.setProperty('--vs-blur', prefs.surface === 'glass' ? '18px' : '0px')
  root.style.setProperty('--vs-surface-alpha', prefs.surface === 'glass' ? '0.74' : '0.97')
  root.style.setProperty('--vs-radius', prefs.corners === 'rounded' ? '16px' : '8px')
  root.style.setProperty('--vs-radius-sm', prefs.corners === 'rounded' ? '10px' : '6px')
  root.style.setProperty(
    '--vs-glow-alpha',
    prefs.aurora === 'vivid' ? '0.28' : prefs.aurora === 'subtle' ? '0.14' : '0'
  )
}
