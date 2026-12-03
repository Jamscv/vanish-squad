import { initializeApp, getApps } from 'firebase/app'
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User
} from 'firebase/auth'
import firebaseConfig from '../../firebase-applet-config.json'

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig)
const auth = getAuth(app)

const provider = new GoogleAuthProvider()
provider.addScope('https://www.googleapis.com/auth/drive.file')

let isSigningIn = false
let cachedAccessToken: string | null = null

export const DRIVE_BACKUP_FILENAME = 'vanish-squad-cookies-backup.json'

export interface DriveBackupMeta {
  id: string
  name: string
  modifiedTime?: string
  size?: string
}

export const initDriveAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedAccessToken) {
      onAuthSuccess?.(user, cachedAccessToken)
    } else {
      if (!isSigningIn) cachedAccessToken = null
      onAuthFailure?.(user)
    }
  })
}

export const googleDriveSignIn = async (): Promise<{ user: User; accessToken: string }> => {
  try {
    isSigningIn = true
    const result = await signInWithPopup(auth, provider)
    const credential = GoogleAuthProvider.credentialFromResult(result)
    if (!credential?.accessToken) {
      throw new Error('No se obtuvo el token de acceso de Google Drive')
    }
    cachedAccessToken = credential.accessToken
    return { user: result.user, accessToken: cachedAccessToken }
  } finally {
    isSigningIn = false
  }
}

export const getDriveAccessToken = (): string | null => cachedAccessToken

export const clearDriveAccessToken = () => {
  cachedAccessToken = null
}

export const googleDriveLogout = async () => {
  cachedAccessToken = null
  await auth.signOut()
}

export class DriveUnauthorizedError extends Error {
  constructor () {
    super('La sesion de Google Drive expiro. Inicia sesion nuevamente.')
    this.name = 'DriveUnauthorizedError'
  }
}

export class DriveApiDisabledError extends Error {
  enableUrl: string
  constructor (enableUrl: string) {
    super('La API de Google Drive aun esta desactivada en tu proyecto de Google Cloud. Habilitala y espera 1 minuto.')
    this.name = 'DriveApiDisabledError'
    this.enableUrl = enableUrl
  }
}

function throwIfDriveApiDisabled (data: any) {
  const msg = String(data?.error?.message || '')
  if (/has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(msg)) {
    const match = msg.match(/https:\/\/console\.developers\.google\.com\/[^\s"']+/)
    const fallbackUrl = 'https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=' + encodeURIComponent(firebaseConfig.projectId || '')
    throw new DriveApiDisabledError(match ? match[0] : fallbackUrl)
  }
}

async function driveFetch (url: string, token: string, init?: RequestInit) {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.headers || {}),
      Authorization: `Bearer ${token}`
    }
  })
  if (res.status === 401) {
    cachedAccessToken = null
    throw new DriveUnauthorizedError()
  }
  return res
}

export async function findDriveBackupFile (token: string): Promise<DriveBackupMeta | null> {
  const q = `name='${DRIVE_BACKUP_FILENAME}' and trashed=false`
  const url =
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
    `&spaces=drive&fields=${encodeURIComponent('files(id,name,modifiedTime,size)')}` +
    `&orderBy=modifiedTime desc&pageSize=5`
  const res = await driveFetch(url, token)
  const data = await res.json()
  if (!res.ok) {
    throwIfDriveApiDisabled(data)
    throw new Error(data?.error?.message || 'Error consultando archivos en Google Drive')
  }
  const files: DriveBackupMeta[] = Array.isArray(data.files) ? data.files : []
  return files[0] || null
}

export async function downloadDriveBackupFile (token: string, fileId: string): Promise<unknown> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`
  const res = await driveFetch(url, token)
  if (!res.ok) {
    const txt = await res.text()
    throw new Error(`Error descargando respaldo de Drive (${res.status}): ${txt.slice(0, 140)}`)
  }
  return res.json()
}

function buildMultipartBody (metadata: Record<string, unknown>, jsonContent: string) {
  const boundary = 'vanish_squad_drive_boundary_' + Math.random().toString(36).slice(2)
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`
  return { boundary, body }
}

export async function createDriveBackupFile (token: string, backupData: unknown): Promise<DriveBackupMeta> {
  const metadata = {
    name: DRIVE_BACKUP_FILENAME,
    mimeType: 'application/json',
    description: 'Vanish Squad: respaldo permanente de cookies Xbox/Bedrock y configuracion de bots'
  }
  const { boundary, body } = buildMultipartBody(metadata, JSON.stringify(backupData, null, 2))
  const res = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    }
  )
  const data = await res.json()
  if (!res.ok) {
    throwIfDriveApiDisabled(data)
    throw new Error(data?.error?.message || 'Error guardando respaldo en Google Drive')
  }
  return data as DriveBackupMeta
}

export async function updateDriveBackupFile (
  token: string,
  fileId: string,
  backupData: unknown
): Promise<DriveBackupMeta> {
  const metadata = {
    name: DRIVE_BACKUP_FILENAME,
    mimeType: 'application/json',
    description: 'Vanish Squad: respaldo permanente de cookies Xbox/Bedrock y configuracion de bots'
  }
  const { boundary, body } = buildMultipartBody(metadata, JSON.stringify(backupData, null, 2))
  const res = await driveFetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,modifiedTime,size`,
    token,
    {
      method: 'PATCH',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    }
  )
  const data = await res.json()
  if (!res.ok) {
    throwIfDriveApiDisabled(data)
    throw new Error(data?.error?.message || 'Error actualizando respaldo en Google Drive')
  }
  return data as DriveBackupMeta
}
