import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import {
  Camera,
  Eye,
  Gamepad2,
  MousePointer2,
  Crosshair,
  Hand,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Feather,
  Download
} from 'lucide-react'

interface Vec3 {
  x: number
  y: number
  z: number
}

interface SnapshotPlayer {
  rid: string
  name: string
  pos: Vec3
  yaw: number
  hp: number | null
  isMaster: boolean
  isBot: boolean
  isTarget: boolean
}

interface SnapshotMob {
  rid: string
  tipo: string
  pos: Vec3
  hp: number | null
  isTarget: boolean
}

interface VoxelSnapshot {
  cx: number
  cy: number
  cz: number
  palette: string[]
  blocks: number[]
}

export interface CameraSnapshot {
  ok: boolean
  account: string
  botName: string
  status: string
  phase: string
  lastAction: string | null
  manualControl: boolean
  botPos: Vec3 | null
  botYaw: number
  botPitch: number
  botHealth: number
  botHunger: number
  selectedSlot: number
  heldItemName: string
  worldReady: boolean
  chunkCount: number
  subchunkCount: number
  inventorySlots: Array<{ slot: number; name: string; count: number; isWeapon?: boolean; isPickaxe?: boolean; isOre?: boolean }>
  players: SnapshotPlayer[]
  mobs: SnapshotMob[]
  voxels: VoxelSnapshot | null
}

interface BotOption {
  account: string
  botName: string
  status: string
  profile?: { name?: string } | null
}

interface BotCameraViewportProps {
  bots: BotOption[]
  selectedAccount: string
  onSelectAccount: (acc: string) => void
  onNotify: (msg: string) => void
}

// Reutilizables fuera del loop de render (Zero-GC)
const _mat4 = new THREE.Matrix4()
const _pos = new THREE.Vector3()
const _quat = new THREE.Quaternion()
const _scale = new THREE.Vector3(1, 1, 1)
const _color = new THREE.Color()

function getBlockHexColor (rawName: string): number {
  const n = rawName.toLowerCase()
  if (n.includes('diamond_ore') || n.includes('diamond_block')) return 0x2dd4bf
  if (n.includes('emerald')) return 0x10b981
  if (n.includes('gold_ore') || n.includes('gold_block')) return 0xfacc15
  if (n.includes('iron_ore')) return 0xd6b094
  if (n.includes('redstone')) return 0xef4444
  if (n.includes('lapis')) return 0x2563eb
  if (n.includes('coal')) return 0x27272a
  if (n.includes('ancient_debris') || n.includes('netherite')) return 0x5c4033
  if (n.includes('lava')) return 0xf97316
  if (n.includes('water')) return 0x2563eb
  if (n.includes('grass_block') || n === 'grass') return 0x4d9e3a
  if (n.includes('leaves') || n.includes('foliage')) return 0x2f7d32
  if (n.includes('dirt') || n.includes('podzol') || n.includes('farmland')) return 0x7a5230
  if (n.includes('sandstone')) return 0xd9c796
  if (n.includes('sand')) return 0xe5d49c
  if (n.includes('deepslate')) return 0x3b4048
  if (n.includes('bedrock')) return 0x1c1c21
  if (n.includes('obsidian')) return 0x231636
  if (n.includes('cobblestone') || n.includes('stone_brick')) return 0x6b7280
  if (n.includes('stone') || n.includes('andesite') || n.includes('diorite') || n.includes('granite')) return 0x7e8591
  if (n.includes('log') || n.includes('bark') || n.includes('wood')) return 0x5c3d22
  if (n.includes('planks') || n.includes('chest') || n.includes('crafting')) return 0xa87c4f
  if (n.includes('netherrack')) return 0x6e2828
  if (n.includes('end_stone')) return 0xdbd79c
  if (n.includes('snow') || n.includes('quartz') || n.includes('white')) return 0xe2e8f0
  if (n.includes('glass')) return 0x93c5fd
  if (n.includes('terracotta') || n.includes('brick')) return 0xa4543d
  return 0x64748b
}

function createVoxelNoiseTexture (): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 16
  canvas.height = 16
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#e8edf5'
  ctx.fillRect(0, 0, 16, 16)
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const edge = x === 0 || y === 0 || x === 15 || y === 15
      const n = ((x * 73 + y * 139) % 29) - 14
      const v = edge ? 205 : Math.max(185, Math.min(255, 232 + n))
      ctx.fillStyle = `rgb(${v},${v},${v})`
      ctx.fillRect(x, y, 1, 1)
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.NearestFilter
  tex.minFilter = THREE.NearestMipmapLinearFilter
  return tex
}

function createNametagSprite (label: string, colorHex: string): THREE.Sprite {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, 256, 64)
  ctx.fillStyle = 'rgba(8, 12, 20, 0.82)'
  ctx.beginPath()
  ctx.roundRect(14, 12, 228, 40, 10)
  ctx.fill()
  ctx.strokeStyle = colorHex
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.fillStyle = '#f8fafc'
  ctx.font = 'bold 22px monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label.slice(0, 16), 128, 33)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false })
  const sprite = new THREE.Sprite(mat)
  sprite.scale.set(1.9, 0.48, 1)
  sprite.position.set(0, 2.35, 0)
  return sprite
}

interface CharacterRig {
  group: THREE.Group
  leftArm: THREE.Mesh
  rightArm: THREE.Mesh
  leftLeg: THREE.Mesh
  rightLeg: THREE.Mesh
  tag?: THREE.Sprite
  targetPos: THREE.Vector3
  targetYaw: number
  lastLabel: string
  lastColor: string
}

function buildCharacterRig (bodyHex: number, headHex: number, visorHex: number, swordColor: number | null, label: string, tagColor: string): CharacterRig {
  const group = new THREE.Group()

  const legMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.78, metalness: 0.08 })
  const torsoMat = new THREE.MeshStandardMaterial({ color: bodyHex, roughness: 0.55, metalness: 0.18 })
  const headMat = new THREE.MeshStandardMaterial({ color: headHex, roughness: 0.65, metalness: 0.05 })
  const visorMat = new THREE.MeshStandardMaterial({ color: visorHex, roughness: 0.25, metalness: 0.55, emissive: visorHex, emissiveIntensity: 0.25 })

  const legGeo = new THREE.BoxGeometry(0.24, 0.72, 0.24)
  const leftLeg = new THREE.Mesh(legGeo, legMat)
  leftLeg.position.set(-0.13, 0.36, 0)
  leftLeg.castShadow = true

  const rightLeg = new THREE.Mesh(legGeo, legMat)
  rightLeg.position.set(0.13, 0.36, 0)
  rightLeg.castShadow = true

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.72, 0.28), torsoMat)
  torso.position.set(0, 1.08, 0)
  torso.castShadow = true

  const armGeo = new THREE.BoxGeometry(0.2, 0.68, 0.22)
  const leftArm = new THREE.Mesh(armGeo, torsoMat)
  leftArm.position.set(-0.37, 1.08, 0)
  leftArm.castShadow = true

  const rightArm = new THREE.Mesh(armGeo, torsoMat)
  rightArm.position.set(0.37, 1.08, 0)
  rightArm.castShadow = true

  if (swordColor != null) {
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.62, 0.08),
      new THREE.MeshStandardMaterial({ color: swordColor, roughness: 0.25, metalness: 0.85 })
    )
    blade.position.set(0, -0.34, 0.28)
    blade.rotation.x = Math.PI * 0.35
    rightArm.add(blade)
  }

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.46), headMat)
  head.position.set(0, 1.67, 0)
  head.castShadow = true

  // Visor orientado hacia +Z (yaw=0 en Bedrock)
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.11, 0.06), visorMat)
  visor.position.set(0, 1.7, 0.22)

  group.add(leftLeg, rightLeg, torso, leftArm, rightArm, head, visor)

  let tag: THREE.Sprite | undefined
  if (label) {
    tag = createNametagSprite(label, tagColor)
    group.add(tag)
  }

  return {
    group,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    tag,
    targetPos: new THREE.Vector3(),
    targetYaw: 0,
    lastLabel: label,
    lastColor: tagColor
  }
}

function buildOfflinePreviewVoxels (): VoxelSnapshot {
  const palette = ['grass_block', 'dirt', 'stone', 'oak_log', 'oak_leaves', 'diamond_ore', 'cobblestone']
  const blocks: number[] = []
  for (let dx = -9; dx <= 9; dx++) {
    for (let dz = -9; dz <= 9; dz++) {
      const h = (Math.abs(dx) >= 7 || Math.abs(dz) >= 7) ? 0 : -1
      if (h === 0) {
        blocks.push(dx, -1, dz, 1) // dirt
        blocks.push(dx, 0, dz, 0) // grass
      } else {
        blocks.push(dx, -1, dz, Math.abs(dx + dz) % 4 === 0 ? 6 : 0)
      }
    }
  }
  // Pilares / arbol tactico y mena de diamante de muestra
  for (let y = 0; y <= 3; y++) blocks.push(5, y, 5, 3)
  for (let lx = 4; lx <= 6; lx++) {
    for (let lz = 4; lz <= 6; lz++) {
      blocks.push(lx, 4, lz, 4)
    }
  }
  blocks.push(-5, 0, 4, 2, -5, 1, 4, 5, -4, 0, 4, 2)
  return { cx: 0, cy: 64, cz: 0, palette, blocks }
}

export function BotCameraViewport ({
  bots,
  selectedAccount,
  onSelectAccount,
  onNotify
}: BotCameraViewportProps) {
  const mountRef = useRef<HTMLDivElement | null>(null)
  const [snap, setSnap] = useState<CameraSnapshot | null>(null)
  const [thirdPerson, setThirdPerson] = useState(false)
  const [manualMode, setManualMode] = useState(false)
  const [manualFly, setManualFly] = useState(false)
  const [pointerLocked, setPointerLocked] = useState(false)
  const [lastCaptureUrl, setLastCaptureUrl] = useState<string | null>(null)
  const [contextLost, setContextLost] = useState(false)

  const snapRef = useRef<CameraSnapshot | null>(null)
  const thirdPersonRef = useRef(false)
  const manualModeRef = useRef(false)
  const manualFlyRef = useRef(false)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const selectedAccountRef = useRef(selectedAccount)

  // Estado local de entrada de teclado/raton para piloto manual sin latencia
  const keysRef = useRef<Record<string, boolean>>({})
  const manualYawRef = useRef(0)
  const manualPitchRef = useRef(8)
  const draggingRef = useRef(false)
  const touchButtonsRef = useRef({ forward: 0, strafe: 0, jump: false, sprint: false })

  useEffect(() => { thirdPersonRef.current = thirdPerson }, [thirdPerson])
  useEffect(() => { manualModeRef.current = manualMode }, [manualMode])
  useEffect(() => { manualFlyRef.current = manualFly }, [manualFly])
  useEffect(() => { selectedAccountRef.current = selectedAccount }, [selectedAccount])

  // Poll de cámara (~115ms) para bloques + entidades + pose en tiempo real
  useEffect(() => {
    let active = true
    let inFlight = false
    const pull = async () => {
      if (!active || inFlight || !selectedAccount) return
      inFlight = true
      try {
        const r = await fetch('/api/bot/camera-view?account=' + encodeURIComponent(selectedAccount))
        const d = await r.json()
        if (active && d && d.ok) {
          snapRef.current = d
          setSnap(d)
          if (!manualModeRef.current) {
            manualYawRef.current = d.botYaw || 0
            manualPitchRef.current = d.botPitch || 0
          }
        }
      } catch { /* red ocupada */ }
      finally { inFlight = false }
    }
    void pull()
    const id = window.setInterval(pull, 115)
    return () => {
      active = false
      clearInterval(id)
    }
  }, [selectedAccount])

  // Bucle de envío de controles WASD + Yaw/Pitch cuando Piloto Manual está activo
  useEffect(() => {
    if (!manualMode) return
    const sendTick = () => {
      const k = keysRef.current
      const tb = touchButtonsRef.current
      const forward = (k['KeyW'] || k['ArrowUp'] ? 1 : 0) - (k['KeyS'] || k['ArrowDown'] ? 1 : 0) || tb.forward
      const strafe = (k['KeyD'] || k['ArrowRight'] ? 1 : 0) - (k['KeyA'] || k['ArrowLeft'] ? 1 : 0) || tb.strafe
      const jump = !!(k['Space'] || tb.jump)
      const sneak = !!(k['ShiftLeft'] || k['ShiftRight'])
      const sprint = !!(k['ControlLeft'] || k['KeyR'] || tb.sprint || forward > 0)
      void fetch('/api/bot/manual-input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account: selectedAccountRef.current,
          forward,
          strafe,
          jump,
          sneak,
          sprint,
          fly: manualFlyRef.current,
          yaw: manualYawRef.current,
          pitch: manualPitchRef.current
        })
      }).catch(() => {})
    }
    sendTick()
    const iv = window.setInterval(sendTick, 65)
    return () => clearInterval(iv)
  }, [manualMode, selectedAccount])

  // Listeners de teclado (WASD + 1-9 hotbar)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      keysRef.current[e.code] = true
      if (manualModeRef.current && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault()
      }
      if (e.code.startsWith('Digit') && manualModeRef.current) {
        const slot = parseInt(e.code.replace('Digit', ''), 10) - 1
        if (slot >= 0 && slot <= 8) {
          void fetch('/api/companion/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account: selectedAccountRef.current, action: 'selectSlot', slot })
          })
        }
      }
      if (e.code === 'KeyF' && manualModeRef.current) {
        void fetch('/api/companion/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: selectedAccountRef.current, action: 'manualAttack' })
        })
      }
      if (e.code === 'KeyE' && manualModeRef.current) {
        void fetch('/api/companion/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: selectedAccountRef.current, action: 'manualUse' })
        })
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current[e.code] = false
    }
    const onPointerLockChange = () => {
      const locked = !!document.pointerLockElement
      setPointerLocked(locked)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    document.addEventListener('pointerlockchange', onPointerLockChange)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('pointerlockchange', onPointerLockChange)
    }
  }, [])

  // Escena Three.js aislada en mountRef
  useEffect(() => {
    const container = mountRef.current
    if (!container) return

    const isSoftwareGl = (() => {
      try {
        const gl = document.createElement('canvas').getContext('webgl2')
        if (!gl) return true
        const ext = gl.getExtension('WEBGL_debug_renderer_info')
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER
        const gpu = String(gl.getParameter(param))
        gl.getExtension('WEBGL_lose_context')?.loseContext()
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu)
      } catch {
        return true
      }
    })()

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false
    })
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.08
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2))
    renderer.shadowMap.enabled = !isSoftwareGl
    renderer.shadowMap.type = THREE.PCFSoftShadowMap

    const width = container.clientWidth || 960
    const height = container.clientHeight || 520
    renderer.setSize(width, height)
    container.innerHTML = ''
    container.appendChild(renderer.domElement)
    rendererRef.current = renderer

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x132036)
    scene.fog = new THREE.FogExp2(0x132036, 0.026)
    sceneRef.current = scene

    const pmremGenerator = new THREE.PMREMGenerator(renderer)
    const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = envTex
    pmremGenerator.dispose()

    const camera = new THREE.PerspectiveCamera(74, width / height, 0.1, 140)
    camera.position.set(0, 66, -4)
    cameraRef.current = camera

    const hemi = new THREE.HemisphereLight(0x9bd2ff, 0x263245, 1.05)
    scene.add(hemi)
    const sun = new THREE.DirectionalLight(0xfff1d6, 1.65)
    sun.position.set(16, 28, 12)
    if (!isSoftwareGl) {
      sun.castShadow = true
      sun.shadow.mapSize.set(1024, 1024)
      sun.shadow.camera.near = 2
      sun.shadow.camera.far = 65
      sun.shadow.camera.left = -16
      sun.shadow.camera.right = 16
      sun.shadow.camera.top = 16
      sun.shadow.camera.bottom = -16
      sun.shadow.bias = -0.0005
    }
    scene.add(sun)
    const rim = new THREE.DirectionalLight(0x38bdf8, 0.55)
    rim.position.set(-14, 10, -18)
    scene.add(rim)

    // InstancedMesh unico para los bloques del mundo alrededor del bot
    const blockTex = createVoxelNoiseTexture()
    blockTex.anisotropy = renderer.capabilities.getMaxAnisotropy()
    const blockGeo = new THREE.BoxGeometry(1, 1, 1)
    const blockMat = new THREE.MeshStandardMaterial({
      map: blockTex,
      roughness: 0.86,
      metalness: 0.05
    })
    const MAX_INSTANCES = 3000
    const voxelMesh = new THREE.InstancedMesh(blockGeo, blockMat, MAX_INSTANCES)
    voxelMesh.count = 0
    voxelMesh.frustumCulled = false
    voxelMesh.receiveShadow = !isSoftwareGl
    voxelMesh.castShadow = !isSoftwareGl
    scene.add(voxelMesh)

    // Rig 3D del propio bot (visible en 3ª persona)
    const selfRig = buildCharacterRig(0x0284c7, 0x38bdf8, 0xe0f2fe, 0x22d3ee, '', '#38bdf8')
    selfRig.group.visible = false
    scene.add(selfRig.group)

    // Rigs de jugadores/mobs cercanos
    const entityRigs = new Map<string, CharacterRig>()
    const previewRigs = [
      buildCharacterRig(0x16a34a, 0x4ade80, 0xdcfce7, 0x2dd4bf, 'RustyFire9697 [Amo]', '#34d399'),
      buildCharacterRig(0xe11d48, 0xfb7185, 0xfef08a, 0x94a3b8, 'Objetivo Demo', '#fb7185')
    ]
    previewRigs[0].group.position.set(-2.2, 64, 3.6)
    previewRigs[0].group.rotation.y = Math.PI
    previewRigs[1].group.position.set(2.4, 64, 4.4)
    previewRigs[1].group.rotation.y = Math.PI * 0.85
    scene.add(previewRigs[0].group, previewRigs[1].group)

    const fallbackVoxels = buildOfflinePreviewVoxels()

    // Sombra de contacto debajo del bot
    const contactShadowGeo = new THREE.PlaneGeometry(1.1, 1.1)
    contactShadowGeo.rotateX(-Math.PI / 2)
    const contactShadowMat = new THREE.MeshBasicMaterial({ color: 0x020617, transparent: true, opacity: 0.42, depthWrite: false })
    const contactShadow = new THREE.Mesh(contactShadowGeo, contactShadowMat)
    scene.add(contactShadow)

    if (!isSoftwareGl) {
      renderer.compile(scene, camera)
    }

    const onContextLost = (ev: Event) => {
      ev.preventDefault()
      setContextLost(true)
    }
    const onContextRestored = () => {
      setContextLost(false)
    }
    const canvas = renderer.domElement
    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)

    // Eventos de raton sobre canvas para mirar/atacar en Piloto Manual o inspeccion
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0) {
        if (document.pointerLockElement === canvas && manualModeRef.current) {
          void fetch('/api/companion/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account: selectedAccountRef.current, action: 'manualAttack' })
          })
          return
        }
        draggingRef.current = true
      } else if (e.button === 2 && manualModeRef.current) {
        e.preventDefault()
        void fetch('/api/companion/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: selectedAccountRef.current, action: 'manualUse' })
        })
      }
    }
    const onMouseUp = () => {
      draggingRef.current = false
    }
    const onMouseMove = (e: MouseEvent) => {
      const locked = document.pointerLockElement === canvas
      if (!locked && !draggingRef.current) return
      const sens = 0.22
      manualYawRef.current = (manualYawRef.current + e.movementX * sens) % 360
      manualPitchRef.current = Math.max(-89, Math.min(89, manualPitchRef.current + e.movementY * sens))
    }
    const onContextMenu = (e: MouseEvent) => {
      if (manualModeRef.current) e.preventDefault()
    }
    canvas.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('mousemove', onMouseMove)
    canvas.addEventListener('contextmenu', onContextMenu)

    const onResize = () => {
      if (!container) return
      const w = container.clientWidth || 960
      const h = container.clientHeight || 520
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }
    const ro = new ResizeObserver(onResize)
    ro.observe(container)

    const clock = new THREE.Clock()
    const smoothedBotPos = new THREE.Vector3(0, 64, 0)
    let smoothedYaw = 0
    let smoothedPitch = 8
    let lastVoxelRef: VoxelSnapshot | null = null
    let disposed = false
    let frameId = 0

    function afterDraw (cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      gl.flush()
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync)
          return
        }
        const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS)
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5)
        } else {
          if (sync) gl.deleteSync(sync)
          frameId = window.setTimeout(cb, 80)
        }
      }
      frameId = window.setTimeout(poll, 5)
    }

    function applyVoxels (voxels: VoxelSnapshot) {
      const arr = voxels.blocks
      const count = Math.min(MAX_INSTANCES, Math.floor(arr.length / 4))
      for (let i = 0; i < count; i++) {
        const idx = i * 4
        const wx = voxels.cx + arr[idx] + 0.5
        const wy = voxels.cy + arr[idx + 1] + 0.5
        const wz = voxels.cz + arr[idx + 2] + 0.5
        const palName = voxels.palette[arr[idx + 3]] || 'stone'
        _pos.set(wx, wy, wz)
        _mat4.compose(_pos, _quat, _scale)
        voxelMesh.setMatrixAt(i, _mat4)
        _color.setHex(getBlockHexColor(palName))
        voxelMesh.setColorAt(i, _color)
      }
      voxelMesh.count = count
      voxelMesh.instanceMatrix.needsUpdate = true
      if (voxelMesh.instanceColor) voxelMesh.instanceColor.needsUpdate = true
      voxelMesh.computeBoundingSphere()
    }

    applyVoxels(fallbackVoxels)

    function tick () {
      if (disposed) return
      const delta = Math.min(0.1, clock.getDelta())
      const elapsed = clock.getElapsedTime()
      const data = snapRef.current
      const liveOnline = !!(data && data.botPos && data.status !== 'offline')

      if (liveOnline && data.voxels) {
        if (lastVoxelRef !== data.voxels) {
          lastVoxelRef = data.voxels
          applyVoxels(data.voxels)
        }
      } else if (lastVoxelRef !== fallbackVoxels) {
        lastVoxelRef = fallbackVoxels
        applyVoxels(fallbackVoxels)
      }

      previewRigs[0].group.visible = !liveOnline
      previewRigs[1].group.visible = !liveOnline
      if (!liveOnline) {
        previewRigs[0].leftArm.rotation.x = Math.sin(elapsed * 2.2) * 0.18
        previewRigs[0].rightArm.rotation.x = -Math.sin(elapsed * 2.2) * 0.25
        previewRigs[1].leftLeg.rotation.x = Math.sin(elapsed * 3.0) * 0.22
        previewRigs[1].rightLeg.rotation.x = -Math.sin(elapsed * 3.0) * 0.22
      }

      const targetX = liveOnline && data.botPos ? data.botPos.x : Math.sin(elapsed * 0.35) * 0.35
      const targetY = liveOnline && data.botPos ? data.botPos.y : 64
      const targetZ = liveOnline && data.botPos ? data.botPos.z : -1.5
      smoothedBotPos.x = THREE.MathUtils.damp(smoothedBotPos.x, targetX, 14, delta)
      smoothedBotPos.y = THREE.MathUtils.damp(smoothedBotPos.y, targetY, 14, delta)
      smoothedBotPos.z = THREE.MathUtils.damp(smoothedBotPos.z, targetZ, 14, delta)

      const useClientAim = manualModeRef.current || draggingRef.current || document.pointerLockElement === canvas
      const targetYaw = useClientAim ? manualYawRef.current : (liveOnline ? data.botYaw : Math.sin(elapsed * 0.4) * 18)
      const targetPitch = useClientAim ? manualPitchRef.current : (liveOnline ? data.botPitch : 6)

      // Interpolacion angular corta
      const yawDiff = ((targetYaw - smoothedYaw + 540) % 360) - 180
      smoothedYaw += yawDiff * Math.min(1, delta * 18)
      smoothedPitch = THREE.MathUtils.damp(smoothedPitch, targetPitch, 18, delta)

      const yRad = smoothedYaw * Math.PI / 180
      const pRad = smoothedPitch * Math.PI / 180
      const dirX = -Math.sin(yRad) * Math.cos(pRad)
      const dirY = -Math.sin(pRad)
      const dirZ = Math.cos(yRad) * Math.cos(pRad)

      const eyeY = smoothedBotPos.y + 1.62
      if (thirdPersonRef.current) {
        selfRig.group.visible = true
        selfRig.group.position.copy(smoothedBotPos)
        selfRig.group.rotation.y = -yRad
        camera.position.set(
          smoothedBotPos.x - dirX * 4.2,
          eyeY - dirY * 2.4 + 0.9,
          smoothedBotPos.z - dirZ * 4.2
        )
        camera.lookAt(smoothedBotPos.x + dirX * 4, eyeY + dirY * 2, smoothedBotPos.z + dirZ * 4)
      } else {
        selfRig.group.visible = false
        camera.position.set(smoothedBotPos.x, eyeY, smoothedBotPos.z)
        camera.lookAt(smoothedBotPos.x + dirX * 12, eyeY + dirY * 12, smoothedBotPos.z + dirZ * 12)
      }

      sun.position.set(smoothedBotPos.x + 14, smoothedBotPos.y + 24, smoothedBotPos.z + 10)
      sun.target.position.copy(smoothedBotPos)
      sun.target.updateMatrixWorld()
      contactShadow.position.set(smoothedBotPos.x, smoothedBotPos.y + 0.02, smoothedBotPos.z)
      contactShadow.visible = thirdPersonRef.current || !liveOnline

      // Sincronizar jugadores y mobs visibles en 3D
      const seenRids = new Set<string>()
      if (liveOnline && data) {
        for (const p of data.players) {
          seenRids.add('p:' + p.rid)
          let rig = entityRigs.get('p:' + p.rid)
          const tagCol = p.isMaster ? '#34d399' : (p.isBot ? '#38bdf8' : (p.isTarget ? '#ef4444' : '#f59e0b'))
          if (!rig) {
            const bodyCol = p.isMaster ? 0x16a34a : (p.isBot ? 0x0284c7 : 0xdc2626)
            const headCol = p.isMaster ? 0x4ade80 : (p.isBot ? 0x38bdf8 : 0xf87171)
            rig = buildCharacterRig(bodyCol, headCol, 0xfef08a, 0x38bdf8, p.name, tagCol)
            rig.group.position.set(p.pos.x, p.pos.y, p.pos.z)
            entityRigs.set('p:' + p.rid, rig)
            scene.add(rig.group)
          }
          rig.targetPos.set(p.pos.x, p.pos.y, p.pos.z)
          rig.targetYaw = -(p.yaw || 0) * Math.PI / 180
          rig.group.position.x = THREE.MathUtils.damp(rig.group.position.x, rig.targetPos.x, 12, delta)
          rig.group.position.y = THREE.MathUtils.damp(rig.group.position.y, rig.targetPos.y, 12, delta)
          rig.group.position.z = THREE.MathUtils.damp(rig.group.position.z, rig.targetPos.z, 12, delta)
          rig.group.rotation.y = rig.targetYaw
          rig.leftLeg.rotation.x = Math.sin(elapsed * 7) * 0.35
          rig.rightLeg.rotation.x = -Math.sin(elapsed * 7) * 0.35
          rig.rightArm.rotation.x = p.isTarget ? Math.sin(elapsed * 14) * 0.6 : -Math.sin(elapsed * 5) * 0.2
        }
        for (const m of data.mobs) {
          seenRids.add('m:' + m.rid)
          let rig = entityRigs.get('m:' + m.rid)
          if (!rig) {
            rig = buildCharacterRig(0x7c3aed, 0xa78bfa, 0xfde047, null, m.tipo, '#c084fc')
            rig.group.position.set(m.pos.x, m.pos.y, m.pos.z)
            entityRigs.set('m:' + m.rid, rig)
            scene.add(rig.group)
          }
          rig.group.position.x = THREE.MathUtils.damp(rig.group.position.x, m.pos.x, 10, delta)
          rig.group.position.y = THREE.MathUtils.damp(rig.group.position.y, m.pos.y, 10, delta)
          rig.group.position.z = THREE.MathUtils.damp(rig.group.position.z, m.pos.z, 10, delta)
        }
      }
      for (const [k, rig] of entityRigs) {
        if (!seenRids.has(k)) {
          scene.remove(rig.group)
          entityRigs.delete(k)
        }
      }

      renderer.render(scene, camera)
      if (isSoftwareGl) afterDraw(tick)
      else frameId = requestAnimationFrame(tick)
    }

    if (isSoftwareGl) afterDraw(tick)
    else frameId = requestAnimationFrame(tick)

    return () => {
      disposed = true
      cancelAnimationFrame(frameId)
      clearTimeout(frameId)
      ro.disconnect()
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
      canvas.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('mousemove', onMouseMove)
      canvas.removeEventListener('contextmenu', onContextMenu)
      blockGeo.dispose()
      blockMat.dispose()
      blockTex.dispose()
      contactShadowGeo.dispose()
      contactShadowMat.dispose()
      envTex.dispose()
      renderer.dispose()
    }
  }, [])

  const handleToggleManualMode = async () => {
    const next = !manualMode
    setManualMode(next)
    if (!next && document.pointerLockElement) {
      document.exitPointerLock()
    }
    const r = await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, action: 'manualControl', enabled: next, fly: manualFly })
    })
    const d = await r.json().catch(() => ({ ok: false }))
    if (d && d.ok === false) {
      setManualMode(false)
      onNotify(d.error || 'Conecta el bot primero para tomar el control manual')
      return
    }
    onNotify(next ? (`Piloto manual activo en ${selectedAccount} (WASD + Mouse)`) : (`IA autonoma restaurada en ${selectedAccount}`))
  }

  const handleLockPointer = () => {
    const canvas = rendererRef.current?.domElement
    if (!canvas) return
    if (!manualMode) void handleToggleManualMode()
    canvas.requestPointerLock?.()
  }

  const handleCaptureScreenshot = () => {
    const renderer = rendererRef.current
    const scene = sceneRef.current
    const camera = cameraRef.current
    if (!renderer || !scene || !camera) return
    renderer.render(scene, camera)
    const dataUrl = renderer.domElement.toDataURL('image/png')
    setLastCaptureUrl(dataUrl)
    const a = document.createElement('a')
    a.href = dataUrl
    a.download = `vanish-cam-${selectedAccount}-${Date.now()}.png`
    document.body.appendChild(a)
    a.click()
    a.remove()
    onNotify(`Captura guardada de la camara de ${selectedAccount}`)
  }

  const handleSelectHotbarSlot = async (slot: number) => {
    await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, action: 'selectSlot', slot })
    })
  }

  const handleQuickAction = async (action: 'manualAttack' | 'manualUse') => {
    await fetch('/api/companion/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: selectedAccount, action })
    })
  }

  const isBotOnline = !!(snap && snap.botPos && snap.status !== 'offline')
  const hotbarItems = Array.from({ length: 9 }, (_, slot) => {
    const found = snap?.inventorySlots?.find(it => it.slot === slot)
    return { slot, item: found || null }
  })

  return (
    <section className="vs-glass-panel overflow-hidden flex flex-col">
      {/* Barra superior compacta de camara */}
      <div className="px-4 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-[var(--vs-accent)]" />
            <h2 className="font-display text-sm font-semibold text-white">
              Cámara en vivo y juego desde navegador
            </h2>
          </div>

          <select
            value={selectedAccount}
            onChange={(e) => onSelectAccount(e.target.value)}
            className="vs-input px-2.5 py-1.5 text-xs font-mono"
          >
            {bots.map((b) => (
              <option key={b.account} value={b.account}>
                {b.account} · {b.profile?.name || b.botName} ({b.status === 'offline' ? 'offline' : 'en vivo'})
              </option>
            ))}
          </select>

          <span className="text-xs font-mono text-zinc-400">
            {isBotOnline && snap?.botPos
              ? `${snap.botPos.x.toFixed(1)}, ${snap.botPos.y.toFixed(1)}, ${snap.botPos.z.toFixed(1)} · ${snap.chunkCount} ch`
              : 'Vista previa offline'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setThirdPerson(v => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${thirdPerson ? 'vs-accent-pill text-white' : 'border-white/[0.1] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]'}`}
          >
            <Eye className="w-3.5 h-3.5" />
            {thirdPerson ? '3ª Persona' : '1ª Persona'}
          </button>

          <button
            onClick={handleToggleManualMode}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${manualMode ? 'bg-amber-600 hover:bg-amber-500 text-white' : 'vs-accent-btn text-white'}`}
          >
            <Gamepad2 className="w-3.5 h-3.5" />
            {manualMode ? 'Soltar control (volver IA)' : 'Tomar control (WASD)'}
          </button>

          <button
            onClick={handleLockPointer}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 text-xs font-medium whitespace-nowrap"
            title="Activa puntero FPS para girar la camara con el raton y atacar con clic izquierdo"
          >
            <MousePointer2 className="w-3.5 h-3.5" />
            {pointerLocked ? 'Ratón bloqueado (ESC salir)' : 'Modo FPS ratón'}
          </button>

          <button
            onClick={handleCaptureScreenshot}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/35 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-200 text-xs font-semibold whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Capturar PNG
          </button>
        </div>
      </div>

      {/* Viewport WebGL 3D (100% libre de estorbos en el centro) */}
      <div className="relative w-full h-[520px] bg-[#0b0709] select-none overflow-hidden">
        <div ref={mountRef} className="w-full h-full cursor-crosshair" />

        {contextLost && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/85 text-xs text-amber-300 font-mono">
            Contexto WebGL pausado; restaurando cámara...
          </div>
        )}

        {/* Mira central minimalista */}
        {!thirdPerson && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
            <div className="relative w-5 h-5 opacity-80">
              <div className="absolute left-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-white/90" />
              <div className="absolute top-1/2 left-0 right-0 h-px -translate-y-1/2 bg-white/90" />
            </div>
          </div>
        )}

        {/* HUD Superior Izquierdo (HP, Hambre, Mano) */}
        <div className="pointer-events-none absolute top-3 left-3 z-10 flex flex-col gap-1 bg-black/70 backdrop-blur-md border border-white/[0.1] rounded-lg px-3 py-2 text-xs font-mono">
          <div className="flex items-center gap-3 text-zinc-100">
            <span>HP <span className="text-rose-400 font-semibold">{Math.round(snap?.botHealth ?? 20)}/20</span></span>
            <span className="text-zinc-600">·</span>
            <span>Hambre <span className="text-amber-300 font-semibold">{Math.round(snap?.botHunger ?? 20)}/20</span></span>
            <span className="text-zinc-600">·</span>
            <span>{manualMode ? <span className="text-amber-400 font-semibold">PILOTO MANUAL</span> : <span className="text-emerald-400">IA ACTIVA</span>}</span>
          </div>
          <div className="text-[11px] text-zinc-300 truncate max-w-md">
            {isBotOnline ? (snap?.lastAction || 'En línea') : `Bot ${selectedAccount} desconectado — conecta el bot para transmitir bloques y jugadores reales`}
          </div>
        </div>

        {/* Vista previa miniatura de la ultima foto capturada */}
        {lastCaptureUrl && (
          <div className="absolute top-3 right-3 z-10 bg-black/80 backdrop-blur-md border border-emerald-500/40 rounded-lg p-1.5 flex items-center gap-2">
            <img src={lastCaptureUrl} alt="Última captura del bot" className="w-20 h-12 object-cover rounded" />
            <button
              onClick={() => setLastCaptureUrl(null)}
              className="text-[11px] text-zinc-300 hover:text-white px-1.5"
            >
              Cerrar
            </button>
          </div>
        )}

        {/* Dock inferior colapsado en la escena: Hotbar 1-9 + Controles tactiles/clic */}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 w-[min(900px,96%)] flex flex-wrap items-center justify-between gap-2 bg-black/75 backdrop-blur-md border border-white/[0.1] rounded-xl px-3 py-2">
          {/* Hotbar 1-9 clicable */}
          <div className="flex items-center gap-1 overflow-x-auto">
            {hotbarItems.map(({ slot, item }) => {
              const selected = (snap?.selectedSlot ?? 0) === slot
              return (
                <button
                  key={slot}
                  onClick={() => handleSelectHotbarSlot(slot)}
                  title={item ? `${item.name} x${item.count}` : `Slot ${slot + 1}`}
                  className={`w-10 h-10 rounded-md border flex flex-col items-center justify-center text-[10px] font-mono transition-colors shrink-0 ${selected ? 'border-[var(--vs-accent)] bg-[rgba(var(--vs-accent-rgb),0.22)] text-white' : 'border-white/[0.1] bg-black/60 text-zinc-400 hover:border-white/30'}`}
                >
                  <span className="text-[9px] text-zinc-500 leading-none">{slot + 1}</span>
                  <span className="truncate w-9 text-center text-[9px] text-zinc-100 mt-0.5">
                    {item ? item.name.slice(0, 5) : '—'}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Controles rapidos en pantalla para jugar sin bloqueos */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center gap-1">
              <button
                onMouseDown={() => { touchButtonsRef.current.strafe = -1; if (!manualMode) void handleToggleManualMode() }}
                onMouseUp={() => { touchButtonsRef.current.strafe = 0 }}
                onMouseLeave={() => { touchButtonsRef.current.strafe = 0 }}
                className="p-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Izquierda (A)"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <button
                onMouseDown={() => { touchButtonsRef.current.forward = 1; if (!manualMode) void handleToggleManualMode() }}
                onMouseUp={() => { touchButtonsRef.current.forward = 0 }}
                onMouseLeave={() => { touchButtonsRef.current.forward = 0 }}
                className="p-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Adelante (W)"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                onMouseDown={() => { touchButtonsRef.current.forward = -1; if (!manualMode) void handleToggleManualMode() }}
                onMouseUp={() => { touchButtonsRef.current.forward = 0 }}
                onMouseLeave={() => { touchButtonsRef.current.forward = 0 }}
                className="p-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Atras (S)"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                onMouseDown={() => { touchButtonsRef.current.strafe = 1; if (!manualMode) void handleToggleManualMode() }}
                onMouseUp={() => { touchButtonsRef.current.strafe = 0 }}
                onMouseLeave={() => { touchButtonsRef.current.strafe = 0 }}
                className="p-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Derecha (D)"
              >
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              onMouseDown={() => { touchButtonsRef.current.jump = true; if (!manualMode) void handleToggleManualMode() }}
              onMouseUp={() => { touchButtonsRef.current.jump = false }}
              onMouseLeave={() => { touchButtonsRef.current.jump = false }}
              className="px-2.5 py-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] font-semibold"
            >
              Saltar
            </button>

            <button
              onClick={() => setManualFly(v => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-2 rounded text-[11px] font-semibold ${manualFly ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}
              title="Volar en piloto manual"
            >
              <Feather className="w-3 h-3" />
              Volar
            </button>

            <button
              onClick={() => handleQuickAction('manualAttack')}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded bg-rose-700 hover:bg-rose-600 text-white text-[11px] font-semibold"
              title="Atacar objetivo frente a la mira (F / Clic Izq)"
            >
              <Crosshair className="w-3 h-3" />
              Pegar
            </button>

            <button
              onClick={() => handleQuickAction('manualUse')}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded bg-emerald-700 hover:bg-emerald-600 text-white text-[11px] font-semibold"
              title="Usar item / comer (E / Clic Der)"
            >
              <Hand className="w-3 h-3" />
              Usar
            </button>
          </div>
        </div>
      </div>

      {/* Pie informativo corto de controles */}
      <div className="px-4 py-2 border-t border-slate-800/80 bg-[#0a0e17] text-[11px] text-slate-400 flex flex-wrap items-center justify-between gap-2">
        <span>
          Controles: <span className="font-mono text-slate-200">WASD</span> mover · <span className="font-mono text-slate-200">Espacio</span> saltar · <span className="font-mono text-slate-200">Arrastrar raton / Modo FPS</span> mirar · <span className="font-mono text-slate-200">F / Clic Izq</span> pegar · <span className="font-mono text-slate-200">E / Clic Der</span> usar · <span className="font-mono text-slate-200">1-9</span> hotbar
        </span>
        <span className="font-mono text-slate-500">
          Mano: {snap?.heldItemName || 'vacia'} · Escuadron: {bots.filter(b => b.status !== 'offline').length}/{bots.length} en linea
        </span>
      </div>
    </section>
  )
}
