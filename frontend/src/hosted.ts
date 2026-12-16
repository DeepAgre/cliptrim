import type { RoomSession, RoomConnection, RoomStatus, JobStatus, VideoInfo } from './api'
import { ApiError } from './apiError'
import { browserId } from './sharingIdentity'
import type { MultipartGrant } from './multipart'
import { trackTransfer, type TransferPosition } from './transfer'

const endpoint='/api/cliptrim'
async function post(action:string, body:object={}, room?:RoomSession, signal?:AbortSignal){
  const headers:Record<string,string>={'Content-Type':'application/json'}
  if(room)headers.Authorization='Bearer '+room.token
  const response=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({action,...body,...(room?{code:room.code}:{})}),signal,
    keepalive:action==='leave'||action==='close'})
  if(!response.ok){
    const failure=await response.json().catch(()=>null)
    throw new ApiError(failure?.detail || 'The server could not complete this request. Please retry.',response.status)
  }
  return response
}
async function command<T>(action:string,room?:RoomSession,data:object={}):Promise<T>{
  return (await post(action,data,room)).json()
}
async function upload(url:string,file:File,progress:(bytes:number)=>void,signal?:AbortSignal){
  await new Promise<void>((resolve,reject)=>{
    const xhr=new XMLHttpRequest()
    const abort=()=>xhr.abort()
    xhr.open('PUT',url)
    xhr.setRequestHeader('Content-Type','application/octet-stream')
    xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(e.loaded)}
    xhr.onerror=()=>reject(new Error('Upload failed. Check the connection and retry.'))
    xhr.onabort=()=>reject(new Error('Upload cancelled.'))
    xhr.onload=()=>xhr.status>=200&&xhr.status<300?resolve():reject(new Error('Storage rejected the upload. Please retry.'))
    xhr.onloadend=()=>signal?.removeEventListener('abort',abort)
    if(signal?.aborted){reject(new Error('Upload cancelled.'));return}
    signal?.addEventListener('abort',abort,{once:true})
    xhr.send(file)
  })
}
export const hostedSharing={
  create:()=>command<RoomConnection>('create',undefined,{browserId:browserId()}),
  join:(code:string)=>command<RoomConnection>('join',undefined,{code,browserId:browserId()}),
  status:(room:RoomSession)=>command<RoomStatus>('status',room),
  clip:(room:RoomSession,jobId:string)=>command<{file_id:string}>('shareClip',room,{jobId}),
  leave:(room:RoomSession)=>command('leave',room),
  close:(room:RoomSession)=>command('close',room),
  ticket:(room:RoomSession,fileId:string)=>command<{download_url:string}>('ticket',room,{fileId}),
  downloadUrl:(url:string)=>url,
  upload:async(room:RoomSession,file:File,progress:(v:number)=>void,signal:AbortSignal,position:TransferPosition)=>{
    const grant=await command<({url:string}|MultipartGrant)&{receipt:string}>('prepareFile',room,{name:file.name,size:file.size,...position})
    const {receipt}=grant
    return trackTransfer(file,signal,progress,{
      report:update=>post('loaded' in update?'progress':'stopUpload',{receipt,...update},room,AbortSignal.timeout(6500)),
      send:async track=>{
        if('url' in grant)await upload(grant.url,file,track,signal)
        else await (await import('./multipart')).uploadParts(grant,file,track,signal)
        if(signal.aborted)throw new Error('Upload cancelled.')
        return command<{file_id:string}>('publish',room,{receipt})
      },
    })
  },
}
export const hostedInfo=(url:string)=>command<VideoInfo>('info',undefined,{url})
export async function hostedTrim(source:File|string,start:string,end:string,quality:number,
    onUpload:(value:number)=>void,onStatus:(state:JobStatus)=>void){
  let input:{url:string}|{receipt:string}
  if(typeof source==='string')input={url:source}
  else {
    const grant=await command<{url:string;receipt:string}>('prepareVideo',undefined,{name:source.name,size:source.size})
    await upload(grant.url,source,bytes=>onUpload(Math.round(100*bytes/source.size)))
    input={receipt:grant.receipt}
  }
  const response=await post('trim',{...input,start,end,quality})
  const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let pending=''
  while(true){
    const {value,done}=await reader.read()
    if(done)break
    const lines=(pending+value).split('\n')
    pending=lines.pop()||''
    for(const line of lines){
      if(!line.trim())continue
      const event=JSON.parse(line)
      if(event.detail)throw new Error(event.detail)
      if(event.job_id)return event as {job_id:string;filename:string}
      onStatus({status:'processing',phase:event.progress<5?'preparing':'encoding',
        progress:event.progress,filename:null,error_message:null})
    }
  }
  throw new Error('Processing was interrupted. Please retry with a shorter section.')
}
