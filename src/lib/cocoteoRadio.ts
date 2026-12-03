export interface RadioStation {
  id: string
  freq: string
  name: string
  genre: string
  accent: string
  showHost: string
}

export interface RadioTrack {
  id: string
  title: string
  artist: string
  album: string
  cover: string
  duration: number
  previewUrl: string
}

export const COCOTEO_STATIONS: RadioStation[] = [
  {
    id: 'cocoteo',
    freq: '104.7',
    name: 'Cocoteo FM',
    genre: 'Mix Estelar',
    accent: '#f97316',
    showHost: 'Cabina El Conejo'
  },
  {
    id: 'perreo',
    freq: '98.5',
    name: 'Cocoteo Urbano',
    genre: 'Bad Bunny · Anuel · Rauw · Jhayco',
    accent: '#ef4444',
    showHost: 'Perreo & Trap'
  },
  {
    id: 'corridos',
    freq: '101.3',
    name: 'Cocoteo Belico',
    genre: 'Jimmy Guzman · Hnos Espinoza · Chuyin',
    accent: '#10b981',
    showHost: 'Corridos VIP'
  }
]

type Listener = () => void

class CocoteoRadioEngine {
  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private musicGain: GainNode | null = null
  private voiceGain: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private audioEl: HTMLAudioElement | null = null
  private mediaSource: MediaElementAudioSourceNode | null = null
  private activeVoiceSource: AudioBufferSourceNode | null = null
  private freqBins = new Uint8Array(32)
  private listeners = new Set<Listener>()

  private station: RadioStation = COCOTEO_STATIONS[0]
  private tracks: RadioTrack[] = []
  private currentIndex = 0
  private playing = false
  private loading = false
  private djSpeaking = false
  private autoDjEnabled = true
  private muted = false
  private volume = 0.7
  private currentTime = 0
  private duration = 30
  private djSubtitle: string | null = null
  private errorMsg: string | null = null
  private djErrorMsg: string | null = null
  private tracksPlayedSinceDj = 0

  subscribe (fn: Listener) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit () {
    for (const fn of this.listeners) fn()
  }

  getState () {
    return {
      station: this.station,
      tracks: this.tracks,
      currentIndex: this.currentIndex,
      currentTrack: this.tracks[this.currentIndex] || null,
      playing: this.playing,
      loading: this.loading,
      djSpeaking: this.djSpeaking,
      autoDjEnabled: this.autoDjEnabled,
      muted: this.muted,
      volume: this.volume,
      currentTime: this.currentTime,
      duration: this.duration,
      djSubtitle: this.djSubtitle,
      errorMsg: this.errorMsg,
      djErrorMsg: this.djErrorMsg
    }
  }

  private ensureAudioGraph () {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      this.ctx = new AudioCtx()

      this.masterGain = this.ctx.createGain()
      this.musicGain = this.ctx.createGain()
      this.voiceGain = this.ctx.createGain()
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 64
      this.analyser.smoothingTimeConstant = 0.78

      const compressor = this.ctx.createDynamicsCompressor()
      compressor.threshold.value = -14
      compressor.ratio.value = 4

      this.musicGain.connect(this.masterGain)
      this.voiceGain.connect(this.masterGain)
      this.masterGain.connect(compressor)
      compressor.connect(this.analyser)
      this.analyser.connect(this.ctx.destination)
    }

    if (!this.audioEl) {
      const el = new Audio()
      el.crossOrigin = 'anonymous'
      el.preload = 'auto'
      el.addEventListener('timeupdate', () => {
        this.currentTime = el.currentTime || 0
        if (Number.isFinite(el.duration) && el.duration > 0) {
          this.duration = el.duration
        }
        this.emit()
      })
      el.addEventListener('ended', () => {
        void this.nextTrack()
      })
      el.addEventListener('error', () => {
        this.errorMsg = 'No se pudo cargar esta pista, saltando a la siguiente...'
        this.emit()
        setTimeout(() => {
          if (this.playing && this.tracks.length > 1) {
            void this.nextTrack()
          }
        }, 700)
      })
      this.audioEl = el
      if (this.ctx && this.musicGain) {
        this.mediaSource = this.ctx.createMediaElementSource(el)
        this.mediaSource.connect(this.musicGain)
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    this.applyVolume()
  }

  private applyVolume () {
    if (!this.masterGain || !this.ctx) return
    const target = this.muted ? 0 : Math.max(0, Math.min(1, this.volume))
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03)
  }

  private setMusicDucking (ducked: boolean) {
    if (!this.musicGain || !this.ctx) return
    this.musicGain.gain.setTargetAtTime(ducked ? 0.22 : 1.0, this.ctx.currentTime, 0.08)
  }

  async loadPlaylist (stationId: string, searchQuery?: string) {
    this.loading = true
    this.errorMsg = null
    this.emit()
    try {
      const url = searchQuery?.trim()
        ? '/api/radio/playlist?q=' + encodeURIComponent(searchQuery.trim())
        : '/api/radio/playlist?station=' + encodeURIComponent(stationId)
      const r = await fetch(url)
      const d = await r.json()
      if (!r.ok || !d.ok) {
        throw new Error(d.error || 'No se pudo cargar la lista de Cocoteo FM')
      }
      const list: RadioTrack[] = Array.isArray(d.tracks) ? d.tracks : []
      if (list.length === 0) {
        throw new Error('No se encontraron canciones para esta emisora')
      }
      this.tracks = list
      this.currentIndex = 0
      this.loading = false
      this.emit()
      return list
    } catch (e) {
      this.loading = false
      this.errorMsg = e instanceof Error ? e.message : 'Error cargando playlist'
      this.emit()
      return []
    }
  }

  async start (announceIntro = true) {
    this.ensureAudioGraph()
    this.errorMsg = null
    if (this.tracks.length === 0) {
      await this.loadPlaylist(this.station.id)
    }
    if (this.tracks.length === 0) return

    await this.playCurrentTrack()
    if (announceIntro && this.autoDjEnabled) {
      const track = this.tracks[this.currentIndex]
      void this.speakDj('intro', track)
    }
  }

  stop () {
    this.playing = false
    if (this.audioEl) {
      this.audioEl.pause()
    }
    this.stopDjVoice()
    this.emit()
  }

  async togglePlay () {
    if (this.playing) {
      this.stop()
    } else {
      await this.start(this.currentTime < 1)
    }
  }

  async setStation (station: RadioStation) {
    this.station = station
    this.tracks = []
    this.currentIndex = 0
    this.currentTime = 0
    this.emit()
    await this.loadPlaylist(station.id)
    if (this.tracks.length > 0) {
      this.ensureAudioGraph()
      await this.playCurrentTrack()
      if (this.autoDjEnabled) {
        void this.speakDj('intro', this.tracks[this.currentIndex])
      }
    }
  }

  async searchAndPlay (query: string) {
    const clean = query.trim()
    if (!clean) return
    const list = await this.loadPlaylist(this.station.id, clean)
    if (list.length > 0) {
      this.ensureAudioGraph()
      await this.playCurrentTrack()
      if (this.autoDjEnabled) {
        void this.speakDj('track', list[0])
      }
    }
  }

  async playTrackAt (index: number, announce = false) {
    if (index < 0 || index >= this.tracks.length) return
    this.currentIndex = index
    this.ensureAudioGraph()
    await this.playCurrentTrack()
    if (announce && this.autoDjEnabled) {
      void this.speakDj('track', this.tracks[this.currentIndex])
    }
  }

  async nextTrack () {
    if (this.tracks.length === 0) return
    this.currentIndex = (this.currentIndex + 1) % this.tracks.length
    this.tracksPlayedSinceDj += 1
    this.ensureAudioGraph()
    await this.playCurrentTrack()
    if (this.autoDjEnabled && this.tracksPlayedSinceDj >= 2) {
      this.tracksPlayedSinceDj = 0
      void this.speakDj('track', this.tracks[this.currentIndex])
    }
  }

  async prevTrack () {
    if (this.tracks.length === 0) return
    this.currentIndex = (this.currentIndex - 1 + this.tracks.length) % this.tracks.length
    this.ensureAudioGraph()
    await this.playCurrentTrack()
  }

  private async playCurrentTrack () {
    const track = this.tracks[this.currentIndex]
    if (!track || !this.audioEl) return
    this.errorMsg = null
    this.currentTime = 0
    this.duration = track.duration || 30
    this.audioEl.src = '/api/radio/stream?url=' + encodeURIComponent(track.previewUrl)
    try {
      await this.audioEl.play()
      this.playing = true
    } catch (e) {
      this.playing = false
      this.errorMsg = e instanceof Error ? e.message : 'Pulsa Play para iniciar el audio'
    }
    this.emit()
  }

  setAutoDj (enabled: boolean) {
    this.autoDjEnabled = enabled
    if (!enabled) this.stopDjVoice()
    this.emit()
  }

  setVolume (vol: number) {
    this.volume = Math.max(0, Math.min(1, vol))
    this.applyVolume()
    this.emit()
  }

  setMuted (muted: boolean) {
    this.muted = muted
    this.applyVolume()
    this.emit()
  }

  stopDjVoice () {
    if (this.activeVoiceSource) {
      try {
        this.activeVoiceSource.stop()
      } catch { /* ignorar */ }
      this.activeVoiceSource = null
    }
    this.djSpeaking = false
    this.djSubtitle = null
    this.setMusicDucking(false)
    this.emit()
  }

  async speakDj (kind: 'intro' | 'track' | 'drop', track?: RadioTrack | null) {
    this.ensureAudioGraph()
    if (!this.ctx || !this.voiceGain) return
    this.djErrorMsg = null
    this.emit()

    try {
      const r = await fetch('/api/radio/dj-voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind,
          stationName: this.station.name,
          artist: track?.artist || '',
          title: track?.title || ''
        })
      })
      const d = await r.json()
      if (!r.ok || !d.ok || !d.audioBase64) {
        throw new Error(d.error || 'Error generando voz DJ de Cocoteo FM')
      }

      const bin = atob(d.audioBase64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)

      let audioBuf: AudioBuffer
      const isRiff = bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      if (isRiff) {
        audioBuf = await this.ctx.decodeAudioData(bytes.buffer.slice(0))
      } else {
        const sampleCount = Math.floor(bytes.byteLength / 2)
        audioBuf = this.ctx.createBuffer(1, sampleCount, 24000)
        const channel = audioBuf.getChannelData(0)
        const view = new DataView(bytes.buffer)
        for (let i = 0; i < sampleCount; i++) {
          channel[i] = view.getInt16(i * 2, true) / 32768
        }
      }

      this.stopDjVoice()
      const src = this.ctx.createBufferSource()
      src.buffer = audioBuf

      // EQ de cabina radio (realce calido de graves y presencia vocal)
      const lowBoost = this.ctx.createBiquadFilter()
      lowBoost.type = 'lowshelf'
      lowBoost.frequency.value = 180
      lowBoost.gain.value = 4.5

      const presence = this.ctx.createBiquadFilter()
      presence.type = 'peaking'
      presence.frequency.value = 2600
      presence.Q.value = 1.1
      presence.gain.value = 2.5

      src.connect(lowBoost)
      lowBoost.connect(presence)
      presence.connect(this.voiceGain)

      this.activeVoiceSource = src
      this.djSpeaking = true
      this.djSubtitle = d.script || 'Al aire en Cocoteo FM'
      this.setMusicDucking(true)
      this.emit()

      src.onended = () => {
        if (this.activeVoiceSource === src) {
          this.activeVoiceSource = null
          this.djSpeaking = false
          this.djSubtitle = null
          this.setMusicDucking(false)
          this.emit()
        }
      }
      src.start()
    } catch (e) {
      try {
        if ('speechSynthesis' in window) {
          const script = track?.title
            ? `Ey... Estás escuchando Cocoteo FM, la ciento cuatro punto siete. Ahora suena ${track.title} de ${track.artist}. ¡Súbele al volumen!`
            : `Bienvenido a Cocoteo FM, ciento cuatro punto siete. El conejo en la cabina tirando Anuel, Bad Bunny, Jhayco, Rauw Alejandro, Jimmy Guzman y Blessd. ¡Prrr!`

          this.djSpeaking = true
          this.djSubtitle = script
          this.setMusicDucking(true)
          this.emit()

          const utter = new SpeechSynthesisUtterance(script)
          utter.lang = 'es-ES'
          utter.rate = 1.05
          utter.pitch = 0.65
          const voices = window.speechSynthesis.getVoices()
          const esVoice = voices.find(v => v.lang.startsWith('es'))
          if (esVoice) utter.voice = esVoice

          utter.onend = () => {
            this.djSpeaking = false
            this.djSubtitle = null
            this.setMusicDucking(false)
            this.emit()
          }
          window.speechSynthesis.speak(utter)
          return
        }
      } catch (err2) {
        // Ignorar
      }
      this.djSpeaking = false
      this.setMusicDucking(false)
      this.djErrorMsg = e instanceof Error ? e.message : 'Voz DJ no disponible'
      this.emit()
    }
  }

  triggerAirhorn () {
    this.ensureAudioGraph()
    if (!this.ctx || !this.voiceGain) return
    const now = this.ctx.currentTime
    const freqs = [370, 466.16, 554.37, 740]
    const hornGain = this.ctx.createGain()
    hornGain.gain.setValueAtTime(0.001, now)
    hornGain.gain.linearRampToValueAtTime(0.28, now + 0.025)
    hornGain.gain.setValueAtTime(0.28, now + 0.14)
    hornGain.gain.exponentialRampToValueAtTime(0.001, now + 0.55)

    const filter = this.ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.setValueAtTime(1150, now)
    filter.Q.value = 1.4

    hornGain.connect(filter)
    filter.connect(this.voiceGain)

    for (const f of freqs) {
      const osc = this.ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.setValueAtTime(f * 0.96, now)
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.04)
      osc.frequency.setValueAtTime(f, now + 0.35)
      osc.frequency.exponentialRampToValueAtTime(f * 0.91, now + 0.55)
      osc.connect(hornGain)
      osc.start(now)
      osc.stop(now + 0.58)
    }
  }

  getSpectrumBars (barCount = 18): number[] {
    if (!this.analyser || (!this.playing && !this.djSpeaking)) {
      return Array.from({ length: barCount }, () => 0.08)
    }
    this.analyser.getByteFrequencyData(this.freqBins)
    const out: number[] = []
    const usable = Math.min(this.freqBins.length, 24)
    for (let i = 0; i < barCount; i++) {
      const idx = Math.floor((i / barCount) * usable)
      const v = this.freqBins[idx] / 255
      out.push(Math.max(0.08, v))
    }
    return out
  }
}

export const cocoteoRadio = new CocoteoRadioEngine()
