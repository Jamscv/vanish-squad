import { useEffect, useState } from 'react'
import {
  Radio,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Mic,
  Zap,
  Search,
  ChevronDown,
  ChevronUp,
  ListMusic
} from 'lucide-react'
import { COCOTEO_STATIONS, cocoteoRadio, type RadioStation } from '../lib/cocoteoRadio'

export function CocoteoRadio () {
  const [snap, setSnap] = useState(() => cocoteoRadio.getState())
  const [collapsed, setCollapsed] = useState(false)
  const [showQueue, setShowQueue] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [bars, setBars] = useState<number[]>(() => Array.from({ length: 18 }, () => 0.08))

  useEffect(() => {
    const unsub = cocoteoRadio.subscribe(() => {
      setSnap(cocoteoRadio.getState())
    })
    // Precargar la lista de Cocoteo FM al abrir la app
    if (cocoteoRadio.getState().tracks.length === 0) {
      void cocoteoRadio.loadPlaylist(COCOTEO_STATIONS[0].id)
    }
    return unsub
  }, [])

  useEffect(() => {
    let raf = 0
    let last = 0
    const loop = (ts: number) => {
      if (ts - last > 55) {
        last = ts
        setBars(cocoteoRadio.getSpectrumBars(18))
      }
      raf = requestAnimationFrame(loop)
    }
    if (snap.playing || snap.djSpeaking) {
      raf = requestAnimationFrame(loop)
    } else {
      setBars(Array.from({ length: 18 }, () => 0.08))
    }
    return () => cancelAnimationFrame(raf)
  }, [snap.playing, snap.djSpeaking])

  const handleSelectStation = (st: RadioStation) => {
    void cocoteoRadio.setStation(st)
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    if (!searchText.trim()) return
    void cocoteoRadio.searchAndPlay(searchText)
  }

  if (collapsed) {
    return (
      <div className="fixed bottom-4 right-4 z-40">
        <button
          onClick={() => setCollapsed(false)}
          className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl border border-white/[0.1] bg-[#0e0709]/90 backdrop-blur-xl shadow-lg text-xs font-medium text-zinc-100 hover:border-[var(--vs-accent)] transition-colors"
        >
          <Radio className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
          <span className="font-display font-semibold">{snap.station.freq} {snap.station.name}</span>
          <span className="text-zinc-400 font-mono truncate max-w-[160px]">
            {snap.currentTrack ? `${snap.currentTrack.artist} - ${snap.currentTrack.title}` : (snap.playing ? 'AL AIRE' : 'PAUSA')}
          </span>
          <ChevronUp className="w-3.5 h-3.5 text-zinc-400" />
        </button>
      </div>
    )
  }

  const track = snap.currentTrack
  const progressPct = snap.duration > 0 ? Math.min(100, (snap.currentTime / snap.duration) * 100) : 0

  return (
    <footer className="sticky bottom-0 z-30 border-t border-white/[0.08] bg-[#0a0507]/85 backdrop-blur-xl px-4 lg:px-6 py-2.5">
      {/* Cola de canciones + buscador expandible */}
      {showQueue && (
        <div className="max-w-7xl mx-auto mb-3 vs-glass-panel p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-display font-semibold text-zinc-200">
              Cola en vivo · {snap.station.name} ({snap.tracks.length} rolas)
            </div>
            <form onSubmit={handleSearch} className="flex items-center gap-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Buscar rola o artista..."
                  className="vs-input pl-8 pr-3 py-1.5 text-xs w-56"
                />
              </div>
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg vs-accent-btn text-white text-xs font-semibold"
              >
                Buscar
              </button>
            </form>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-48 overflow-y-auto pr-1">
            {snap.tracks.map((item, idx) => {
              const active = idx === snap.currentIndex
              return (
                <button
                  key={item.id + '-' + idx}
                  onClick={() => void cocoteoRadio.playTrackAt(idx, true)}
                  className={`flex items-center gap-2.5 p-2 rounded-lg border text-left transition-colors ${active ? 'vs-accent-pill' : 'border-white/[0.07] bg-black/40 hover:border-white/20'}`}
                >
                  {item.cover ? (
                    <img src={item.cover} alt={item.title} className="w-8 h-8 rounded object-cover shrink-0" />
                  ) : (
                    <div className="w-8 h-8 rounded bg-white/[0.06] shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className={`text-xs font-semibold truncate ${active ? 'text-white' : 'text-zinc-100'}`}>
                      {item.title}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">{item.artist}</div>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {(snap.djSubtitle || snap.djErrorMsg || snap.errorMsg) && (
        <div className="max-w-7xl mx-auto mb-2 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 rounded bg-black/50 border border-white/[0.08]">
          {snap.djSubtitle ? (
            <span className="text-rose-200 truncate">
              <span className="font-semibold text-[var(--vs-accent)] mr-1.5">[DJ EL CONEJO]</span>
              {snap.djSubtitle}
            </span>
          ) : snap.djErrorMsg ? (
            <span className="text-amber-300 truncate">{snap.djErrorMsg}</span>
          ) : (
            <span className="text-rose-300 truncate">{snap.errorMsg}</span>
          )}
        </div>
      )}

      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {track?.cover ? (
            <img
              src={track.cover}
              alt={track.title}
              className="w-10 h-10 rounded-lg object-cover border border-white/[0.12] shrink-0"
            />
          ) : (
            <div className="w-10 h-10 rounded-lg bg-white/[0.04] border border-white/[0.1] flex items-center justify-center shrink-0">
              <Radio className="w-4 h-4 text-[var(--vs-accent)]" />
            </div>
          )}

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => void cocoteoRadio.prevTrack()}
              className="p-1.5 rounded-lg border border-white/[0.08] bg-black/40 hover:bg-white/[0.08] text-zinc-300"
              title="Canción anterior"
            >
              <SkipBack className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void cocoteoRadio.togglePlay()}
              disabled={snap.loading}
              className="w-9 h-9 rounded-lg flex items-center justify-center vs-accent-btn disabled:opacity-50 text-white shrink-0"
              title={snap.playing ? 'Pausar Cocoteo FM' : 'Escuchar Cocoteo FM'}
            >
              {snap.playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <button
              onClick={() => void cocoteoRadio.nextTrack()}
              className="p-1.5 rounded-lg border border-white/[0.08] bg-black/40 hover:bg-white/[0.08] text-zinc-300"
              title="Siguiente canción"
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="min-w-0 max-w-[230px]">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-display font-bold text-[var(--vs-accent)] whitespace-nowrap">
                {snap.station.freq}
              </span>
              <span className="text-zinc-600">·</span>
              <span className="font-semibold text-white truncate">
                {track ? track.title : (snap.loading ? 'Cargando rolas...' : snap.station.name)}
              </span>
            </div>
            <div className="text-[11px] text-zinc-400 truncate">
              {track ? `${track.artist}${snap.djSpeaking ? ' · DJ Hablando' : ''}` : snap.station.genre}
            </div>
            <div className="mt-1 h-1 w-full rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className="h-full bg-[var(--vs-accent)] transition-[width] duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="hidden md:flex items-end gap-0.5 h-7 px-2 border-l border-white/[0.08]" aria-hidden="true">
            {bars.map((v, i) => (
              <div
                key={i}
                className="w-1 rounded-t-sm transition-[height] duration-75"
                style={{
                  height: `${Math.round(v * 26)}px`,
                  backgroundColor: snap.playing || snap.djSpeaking ? 'var(--vs-accent)' : 'rgba(255,255,255,0.14)'
                }}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-xl bg-black/50 border border-white/[0.08] overflow-x-auto">
          {COCOTEO_STATIONS.map((st) => {
            const active = st.id === snap.station.id
            return (
              <button
                key={st.id}
                onClick={() => handleSelectStation(st)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${active ? 'bg-white/[0.1] text-white' : 'text-zinc-400 hover:text-zinc-200'}`}
              >
                <span className="font-mono text-[var(--vs-accent)] mr-1">{st.freq}</span>
                {st.name.replace('Cocoteo ', '')}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => void cocoteoRadio.speakDj(track ? 'track' : 'intro', track)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${snap.djSpeaking ? 'vs-accent-btn border-transparent text-white' : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200'}`}
            title="Hacer hablar al DJ presentando Cocoteo FM y la rola"
          >
            <Mic className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
            Voz DJ
          </button>

          <button
            onClick={() => cocoteoRadio.triggerAirhorn()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 text-xs font-semibold whitespace-nowrap shrink-0"
            title="Disparar corneta DJ Cocoteo FM"
          >
            <Zap className="w-3.5 h-3.5 text-[var(--vs-accent)]" />
            Cocoteo!
          </button>

          <button
            onClick={() => setShowQueue((v) => !v)}
            className={`p-2 rounded-lg border transition-colors ${showQueue ? 'vs-accent-pill' : 'border-white/[0.08] bg-black/40 hover:bg-white/[0.08] text-zinc-300'}`}
            title="Ver lista de canciones y buscar"
          >
            <ListMusic className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => cocoteoRadio.setMuted(!snap.muted)}
            className="p-2 rounded-lg border border-white/[0.08] bg-black/40 hover:bg-white/[0.08] text-zinc-300"
            title={snap.muted ? 'Activar audio' : 'Silenciar'}
          >
            {snap.muted || snap.volume === 0 ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>

          <input
            type="range"
            min={0}
            max={100}
            value={snap.muted ? 0 : Math.round(snap.volume * 100)}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10)
              if (snap.muted && v > 0) cocoteoRadio.setMuted(false)
              cocoteoRadio.setVolume(v / 100)
            }}
            className="w-16 sm:w-20 accent-[var(--vs-accent)] cursor-pointer"
            aria-label="Volumen Cocoteo FM"
          />

          <button
            onClick={() => setCollapsed(true)}
            className="p-2 rounded-lg border border-white/[0.08] bg-black/40 hover:bg-white/[0.08] text-zinc-400 hover:text-zinc-200"
            title="Minimizar radio"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </footer>
  )
}
