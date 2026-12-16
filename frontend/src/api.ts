import { hostedSharing, hostedInfo } from './hosted'
import { ApiError } from './apiError'
import { browserId } from './sharingIdentity'
import { trackTransfer, type IncomingTransfer, type TransferPosition } from './transfer'
export { ApiError }
export const hosted = import.meta.env.MODE === 'hosted'
const API = (import.meta.env.VITE_API_URL ?? '').trim().replace(/\/+$/, '')
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try { response = await fetch(`${API}${path}`, init) } catch { throw new Error('Could not connect to ClipTrim. Check your connection and try again.') }
  const body = await response.json().catch(() => null)
  if (!body) throw new ApiError('The server is temporarily unavailable. Please retry in a minute.', response.status)
  if (!response.ok) throw new ApiError(typeof body.detail === 'string' ? body.detail : 'The request could not be completed. Please check your input and retry.', response.status)
  return body as T
}

export type SharedFile = { id: string; name: string; size: number; created_at: number }
export type RoomStatus = { code: string; expires_at: number; online_count: number; sender_present: boolean; files: SharedFile[]; incoming?: IncomingTransfer|null; max_file_bytes: number; max_room_bytes: number; used_bytes: number }
export type RoomSession = { code: string; token: string; role: 'sender'|'receiver' }
export type RoomConnection = RoomStatus & RoomSession
const roomAuth = (session: RoomSession) => ({ Authorization: `Bearer ${session.token}` })
const roomPath = (session: RoomSession) => `/api/share/rooms/${encodeURIComponent(session.code)}`
export const sharingApi = hosted ? hostedSharing : {
  create: () => request<RoomConnection>('/api/share/rooms', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({browserId:browserId()}) }),
  join: (code: string) => request<RoomConnection>('/api/share/join', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({code,browserId:browserId()}) }),
  status: (session: RoomSession) => request<RoomStatus>(roomPath(session), { headers: roomAuth(session) }),
  clip: (session: RoomSession, jobId: string) => request<{file_id:string}>(`${roomPath(session)}/clip`, { method: 'POST', headers: {...roomAuth(session), 'Content-Type':'application/json'}, body: JSON.stringify({job_id:jobId}) }),
  leave: (session: RoomSession) => request(`${roomPath(session)}/leave`, { method: 'POST', headers: roomAuth(session), keepalive:true }),
  close: (session: RoomSession) => request(`${roomPath(session)}`, { method: 'DELETE', headers: roomAuth(session), keepalive:true }),
  ticket: (session: RoomSession, fileId: string) => request<{download_url:string}>(`${roomPath(session)}/files/${encodeURIComponent(fileId)}/ticket`, { method: 'POST', headers: roomAuth(session) }),
  downloadUrl: (path: string) => `${API}${path}`,
  upload: async (session: RoomSession, file: File, onProgress: (percent:number)=>void, signal: AbortSignal, position:TransferPosition) => {
    const url=roomPath(session)+'/transfers'
    const headers={...roomAuth(session),'Content-Type':'application/json'}
    const {receipt}=await request<{receipt:string}>(url,{method:'POST',headers,
      body:JSON.stringify({name:file.name,size:file.size,...position})})
    return trackTransfer(file,signal,onProgress,{
      report:update=>request(url+'/update',{method:'POST',headers,body:JSON.stringify({receipt,...update}),signal:AbortSignal.timeout(6000)}),
      send:progress=>new Promise<{file_id:string}>((resolve,reject) => {
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    const finish = () => signal.removeEventListener('abort',abort)
    if (signal.aborted) { reject(new Error('Upload cancelled.')); return }
    xhr.open('POST', `${API}${roomPath(session)}/files`)
    xhr.setRequestHeader('Authorization', `Bearer ${session.token}`)
    signal.addEventListener('abort',abort,{once:true})
    xhr.upload.onprogress = event => { if(event.lengthComputable) progress(Math.floor(file.size*event.loaded/event.total)) }
    xhr.onerror = () => { finish(); reject(new Error('Upload interrupted. Check your connection and retry.')) }
    xhr.onabort = () => { finish(); reject(new Error('Upload cancelled.')) }
    xhr.onload = () => {
      finish()
      let body: {file_id?:string;detail?:string} = {}
      try { body=JSON.parse(xhr.responseText) } catch { /* handled below */ }
      if(xhr.status<200||xhr.status>=300) reject(new ApiError(typeof body.detail==='string'?body.detail:'The upload could not be completed.',xhr.status))
      else if(!body.file_id) reject(new Error('The server did not confirm this upload. Please retry.'))
      else resolve({file_id:body.file_id})
    }
    const form = new FormData(); form.append('transfer_id',receipt); form.append('file',file); xhr.send(form)
      })
    })
  },
}
export type VideoInfo = { title: string; thumbnail: string | null; duration_seconds: number; video_id: string; max_clip_seconds: number; available_qualities: number[]; default_quality: number | null }
export type Job = { job_id: string }
export type JobStatus = { status: 'queued'|'downloading'|'processing'|'done'|'error'; phase: string; progress: number; error_message: string|null; filename: string|null }
export const api = {
  info: (url: string) => hosted ? hostedInfo(url) : request<VideoInfo>('/api/info', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({url}) }),
  trim: (url: string, start: string, end: string, quality: number) => request<Job>('/api/trim', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({url,start,end,quality}) }),
  localTrim: (file: File, start: string, end: string, quality: number, onProgress: (percent: number) => void) => new Promise<Job>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API}/api/local/trim`)
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)) }
    xhr.onerror = () => reject(new Error('The upload was interrupted. Check your connection and try again.'))
    xhr.onload = () => {
      let body: Partial<Job> & { detail?: string } = {}
      try { body = JSON.parse(xhr.responseText || '{}') } catch { /* handled below */ }
      if (xhr.status < 200 || xhr.status >= 300) reject(new Error(body.detail || 'Could not upload this video.'))
      else if (!body.job_id) reject(new Error('The server returned an invalid response. Please try again.'))
      else resolve(body as Job)
    }
    const form = new FormData()
    form.append('file', file)
    form.append('start', start)
    form.append('end', end)
    form.append('quality', String(quality))
    xhr.send(form)
  }),
  job: (id: string) => request<JobStatus>(`/api/jobs/${id}`),
  downloadUrl: (id: string) => hosted ? '/api/cliptrim?clip='+encodeURIComponent(id) : `${API}/api/download/${id}`,
}
