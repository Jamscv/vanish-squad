import { useEffect, useRef } from 'react'

export interface Vec3Pos {
  x: number
  y: number
  z: number
}

export interface RadarBotItem {
  account: string
  slotIndex: number
  status: string
  profile?: { name?: string } | null
  companion: {
    botPos: Vec3Pos | null
    botYaw: number
    masterPos: Vec3Pos | null
    masterYaw: number | null
    walkTarget: Vec3Pos | null
    attackTarget: string | null
  }
}

export interface RadarEntity {
  rid: string
  label: string
  kind: 'player' | 'mob'
  pos: Vec3Pos | null
}

interface FormationRadarProps {
  bots: RadarBotItem[]
  masterName: string
  entities: RadarEntity[]
}

const U_SLOTS = [
  { b: 2.0, s: 0.0 },
  { b: 2.3, s: -1.6 },
  { b: 2.3, s: 1.6 },
  { b: 1.4, s: -2.9 },
  { b: 1.4, s: 2.9 }
]

export function FormationRadar ({ bots, masterName, entities }: FormationRadarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr
      canvas.height = h * dpr
    }

    ctx.save()
    ctx.scale(dpr, dpr)

    ctx.fillStyle = '#090507'
    ctx.fillRect(0, 0, w, h)

    const cx = w / 2
    const cy = h / 2
    const scale = 18 // 18px por bloque

    // Centro del radar: amo si esta visible, sino primer bot con posicion
    const masterBot = bots.find(b => b.companion.masterPos)
    const fallbackBot = bots.find(b => b.companion.botPos)
    const origin = masterBot?.companion.masterPos || fallbackBot?.companion.botPos || { x: 0, y: 64, z: 0 }
    const masterYaw = masterBot?.companion.masterYaw ?? 0

    // Rejilla de 1 bloque y anillos de distancia
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.08)'
    ctx.lineWidth = 1
    const cols = Math.ceil(w / scale)
    const rows = Math.ceil(h / scale)
    for (let i = -cols; i <= cols; i++) {
      const gx = cx + i * scale
      ctx.beginPath()
      ctx.moveTo(gx, 0)
      ctx.lineTo(gx, h)
      ctx.stroke()
    }
    for (let j = -rows; j <= rows; j++) {
      const gy = cy + j * scale
      ctx.beginPath()
      ctx.moveTo(0, gy)
      ctx.lineTo(w, gy)
      ctx.stroke()
    }

    for (const radiusBlocks of [5, 10, 15]) {
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.18)'
      ctx.setLineDash([4, 4])
      ctx.beginPath()
      ctx.arc(cx, cy, radiusBlocks * scale, 0, Math.PI * 2)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = '#a18b91'
      ctx.font = '11px "JetBrains Mono", monospace'
      ctx.fillText(radiusBlocks + 'b', cx + radiusBlocks * scale + 4, cy - 4)
    }

    const toScreen = (p: Vec3Pos) => ({
      sx: cx + (p.x - origin.x) * scale,
      sy: cy + (p.z - origin.z) * scale
    })

    // Slots ideales de formacion en U detras del amo
    if (masterBot?.companion.masterPos) {
      const mp = masterBot.companion.masterPos
      const yawRad = masterYaw * Math.PI / 180
      const fx = -Math.sin(yawRad)
      const fz = Math.cos(yawRad)
      const rx = -fz
      const rz = fx

      U_SLOTS.forEach((slot, idx) => {
        const tx = mp.x - fx * slot.b + rx * slot.s
        const tz = mp.z - fz * slot.b + rz * slot.s
        const { sx, sy } = toScreen({ x: tx, y: mp.y, z: tz })
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.5)'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(sx, sy, 8, 0, Math.PI * 2)
        ctx.stroke()
        ctx.fillStyle = '#fca5a5'
        ctx.font = '10px "JetBrains Mono", monospace'
        ctx.fillText('#' + (idx + 1), sx - 6, sy + 3)
      })

      // Marcador del amo con flecha de direccion
      const { sx, sy } = toScreen(mp)
      ctx.fillStyle = '#22c55e'
      ctx.beginPath()
      ctx.arc(sx, sy, 7, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#86efac'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(sx, sy)
      ctx.lineTo(sx + fx * 22, sy + fz * 22)
      ctx.stroke()
      ctx.fillStyle = '#e2e8f0'
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif'
      ctx.fillText(masterName || 'Amo', sx + 10, sy - 6)
    }

    // Entidades cercanas
    entities.forEach((ent) => {
      if (!ent.pos) return
      const { sx, sy } = toScreen(ent.pos)
      if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) return
      ctx.fillStyle = ent.kind === 'player' ? '#f59e0b' : '#ef4444'
      ctx.beginPath()
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#cbd5e1'
      ctx.font = '10px "JetBrains Mono", monospace'
      ctx.fillText(ent.label.slice(0, 14), sx + 7, sy + 3)
    })

    // Bots conectados
    bots.forEach((b) => {
      const bp = b.companion.botPos
      if (!bp) return
      const { sx, sy } = toScreen(bp)
      if (b.companion.walkTarget) {
        const wt = toScreen(b.companion.walkTarget)
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)'
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.lineTo(wt.sx, wt.sy)
        ctx.stroke()
      }

      const bYaw = (b.companion.botYaw || 0) * Math.PI / 180
      ctx.fillStyle = b.status === 'error' ? '#ef4444' : '#38bdf8'
      ctx.beginPath()
      ctx.arc(sx, sy, 6, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#bae6fd'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(sx, sy)
      ctx.lineTo(sx - Math.sin(bYaw) * 14, sy + Math.cos(bYaw) * 14)
      ctx.stroke()

      ctx.fillStyle = '#f8fafc'
      ctx.font = '600 11px "JetBrains Mono", monospace'
      ctx.fillText(b.account, sx + 9, sy + 4)
    })

    if (!masterBot?.companion.masterPos && !fallbackBot?.companion.botPos) {
      ctx.fillStyle = '#64748b'
      ctx.font = '13px "Plus Jakarta Sans", sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('Conecta al menos un bot para visualizar posiciones reales en vivo', cx, cy - 12)
    }

    ctx.restore()
  }, [bots, masterName, entities])

  return (
    <canvas
      ref={canvasRef}
      className="w-full h-[460px] rounded-xl border border-white/[0.08] block"
    />
  )
}
