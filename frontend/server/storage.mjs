import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { get, put, head, copy, del, getDownloadUrl, issueSignedToken, presignUrl, BlobPreconditionFailedError } from '@vercel/blob'
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client'
import { getCache } from '@vercel/functions'

const maxVideo = 500 * 1024 ** 2
const maxFile = 15 * 1024 ** 3
const maxRoom = maxFile
const multipartThreshold = 32 * 1024 ** 2
const leaseSeconds = 180
const roomSeconds = 24 * 60 * 60
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const privateWrite = { access:'private', addRandomSuffix:false, ttlDays:1 }
const now = () => Math.floor(Date.now()/1000)
const uid = () => randomUUID().replaceAll('-','')
export function fail(status, message) { throw Object.assign(new Error(message), { httpStatus:status }) }
export function nameOf(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g,'_').trim().slice(0,140) || 'file'
}
function mac(value) {
  return createHmac('sha256',process.env.BLOB_READ_WRITE_TOKEN).update('cliptrim/v1/' + value).digest('base64url')
}
function sign(data) {
  const value = Buffer.from(JSON.stringify(data)).toString('base64url')
  return value + '.' + mac(value)
}
function decode(token, kind) {
  const [value,signature] = String(token||'').split('.')
  const expected = Buffer.from(mac(value))
  const actual = Buffer.from(signature || '')
  if (expected.length !== actual.length || !timingSafeEqual(expected,actual)) fail(403,'Invalid file access.')
  const data = JSON.parse(Buffer.from(value,'base64url').toString())
  if (data.kind !== kind || data.until <= now()) fail(403,'This link has expired. Please try again.')
  return data
}
const roomKey = code => 'rooms/' + code + '.json'
function browserKey(code,id) {
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))fail(400,'Refresh ClipTrim before joining or creating a room.')
  // This marker cannot grant access. Only a live, in-memory token can do that.
  return mac('browser/'+code+'/'+id)
}
function prune(room) {
  const cutoff=now()-leaseSeconds
  for(const [member,lastSeen] of Object.entries(room.active)){
    if(lastSeen<=cutoff)delete room.active[member]
  }
  if(!room.active[room.host] && ['uploading','copying'].includes(room.incoming?.state)){
    Object.assign(room.incoming,{state:'interrupted',updated_at:now()})
  }
  room.closed=Object.keys(room.active).length===0
}
async function saveRoom(room,etag) {
  await put(roomKey(room.code),JSON.stringify(room),{...privateWrite,contentType:'application/json',ifMatch:etag})
  if(room.closed){
    // The conditional write revokes access before cleanup, even if deletion fails.
    const paths=room.files.map(f=>f.path)
    if(room.incoming)paths.push(room.uploadPath || 'files/'+room.code+'/'+room.incoming.id)
    await del([...paths,roomKey(room.code)]).catch(()=>{}) // Private objects also have a TTL.
  }
}
async function load(code) {
  if (!/^[A-Z2-9]{8}$/.test(code)) fail(404,'Check the room code.')
  const result = await get(roomKey(code), {access:'private',useCache:false})
  if (!result?.stream) fail(404,'Room not found or expired. Check the code.')
  const room = await new Response(result.stream).json()
  // Rooms created before single-visit membership have no reliable live participants.
  if (room.closed || !room.active || room.expires_at <= now()) fail(404,'This room has closed or expired.')
  prune(room)
  if(room.closed){
    try{await saveRoom(room,result.blob.etag)}
    catch(error){if(!(error instanceof BlobPreconditionFailedError))throw error}
    fail(404,'Everyone left this room. Ask the sender for a new code.')
  }
  return { room, etag:result.blob.etag }
}
function snapshot(room) {
  const files = room.files.map(({id,name,size,created_at})=>({id,name,size,created_at}))
  return {code:room.code,expires_at:room.expires_at,files,online_count:Object.keys(room.active).length,
    sender_present:!!room.active[room.host],
    max_file_bytes:maxFile,max_room_bytes:maxRoom,used_bytes:files.reduce((s,f)=>s+f.size,0)}
}
// Persist a checkpoint at most once per quarter of the upload. The cache handles
// intermediate counts without rewriting the room for every progress event.
const progressCache=()=>getCache({namespace:'cliptrim-uploads'})
async function roomView(room) {
  const result=snapshot(room)
  const item=room.incoming
  if(!item)return result
  let current=item
  if(item.state==='uploading'){
    try{
      const update=await progressCache().get(item.id)
      if(update && update.loaded>=item.loaded)current={...item,...update}
    }catch{ /* The initial upload notice still works during cache outages. */ }
  }
  const age=Math.max(0,now()-current.updated_at)
  if(age>(['uploading','copying'].includes(current.state)?300:45))return result
  if(current.state==='copying'&&age>120)current={...current,state:'interrupted'}
  if(current.state==='uploading' && age>35)current={...current,state:age>120?'interrupted':'stalled'}
  return {...result,incoming:current}
}
function uploadGrant(data,code,auth) {
  const grant=decode(data.receipt,'upload')
  if(!auth || !grant.code || grant.code!==code || grant.sender!==mac(auth))fail(403,'Only the sender can update this transfer.')
  return grant
}
async function progress(data,code,auth){
  const grant=uploadGrant(data,code,auth)
  const loaded=data.loaded
  if(!Number.isSafeInteger(loaded)||loaded<0||loaded>grant.size)fail(400,'Invalid byte count.')
  const quarter=Math.floor(4*loaded/grant.size)
  try {
    const cache=progressCache()
    const last=await cache.get(grant.id)
    if(!last||loaded>last.loaded)await cache.set(grant.id,{loaded,updated_at:now()},{ttl:3600})
    if(quarter<1||quarter<=Math.floor(4*(last?.loaded||0)/grant.size))return null
  }catch{ /* Keep checkpointing even if the cache is unavailable. */ }
  return {id:grant.id,loaded,quarter}
}
function checkSize(room,size) {
  if (!Number.isSafeInteger(size) || size<1 || size>(room?maxFile:maxVideo))
    fail(413,room?'Choose a nonempty file up to 15 GB.':'Choose a nonempty video up to 500 MB.')
  if (room && (room.files.length>=50 || snapshot(room).used_bytes+size>maxRoom))
    fail(413,'The room has reached its storage limit. Start another room.')
}
function authorize(room, auth, hostOnly) {
  const key = mac(auth)
  if (!auth || !room.active[key])fail(403,'Your session ended. Ask the sender for a new room code.')
  if(hostOnly && key!==room.host)fail(403,'Only the sender can do this.')
  return key
}
async function prepare(data, room) {
  checkSize(room,data.size)
  const id = uid()
  const multipart = room && data.size>multipartThreshold
  const name = nameOf(data.name)
  const path = (room ? 'files/' + room.code + '/' : 'inputs/') + id +
    (multipart ? '/' + (name.replace(/[^\p{L}\p{N}_. -]/gu,'_').replace(/^[. ]+|[. ]+$/g,'') || 'file') : '')
  const validUntil = room ? room.expires_at*1000 : Date.now()+900000
  const options = {pathname:path,validUntil,maximumSizeInBytes:data.size,allowedContentTypes:['application/octet-stream']}
  const receipt=sign({kind:'upload',id,path,name,size:data.size,
    sender:room?.host,code:room?.code || null,until:Math.floor(validUntil/1000)})
  if(multipart){
    const clientToken=await generateClientTokenFromReadWriteToken({...options,ttlDays:1,addRandomSuffix:false})
    return {clientToken,pathname:path,receipt}
  }
  const delegation = await issueSignedToken({...options,operations:['put']})
  const upload = await presignUrl(delegation,{...options,operation:'put',access:'private',ttlDays:1,addRandomSuffix:false})
  return {url:upload.presignedUrl,receipt}
}
export async function checkUpload(receipt, code=null) {
  const file = decode(receipt,'upload')
  if (file.code!==code) fail(403,'The file belongs to a different session.')
  const stored = await head(file.path)
  if (stored.size!==file.size) fail(409,'The upload was incomplete. Please try again.')
  return file
}
export async function saveClip(output, filename, size) {
  checkSize(null,size)
  const path='clips/' + uid() + '.mp4'
  await put(path,output,{...privateWrite,contentType:'video/mp4',multipart:size>8*1024**2})
  return {job_id:sign({kind:'clip',path,name:filename,size,until:now()+900}),filename}
}
export async function download(ticket,res) {
  const data=decode(ticket,'download')
  if (data.code) {
    const {room}=await load(data.code)
    if(!room.active[data.member])fail(403,'Your session ended. This download link has expired.')
    if(!room.files.some(f=>f.path===data.path))fail(404,'File no longer available.')
    // Large downloads must outlive a serverless function. Grant a short window
    // to start one private download after checking this member's ticket.
    if(data.direct){
      const pathname=data.path
      const validUntil=Math.min(Date.now()+30000,data.until*1000)
      const delegation=await issueSignedToken({pathname,validUntil,operations:['get']})
      const {presignedUrl}=await presignUrl(delegation,{pathname,validUntil,operation:'get',access:'private',useCache:false})
      res.statusCode=302
      res.setHeader('Location',getDownloadUrl(presignedUrl))
      return res.end()
    }
  }
  await serve(data,res)
}
export async function downloadClip(token,res) { await serve(decode(token,'clip'),res) }
async function serve(file,res) {
  const result=await get(file.path,{access:'private',useCache:false})
  if (!result?.stream) fail(404,'File has expired.')
  res.setHeader('Content-Type',file.kind==='clip'?'video/mp4':'application/octet-stream')
  res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/'/g,'%27'))
  res.setHeader('Content-Length',String(file.size))
  await pipeline(Readable.fromWeb(result.stream),res)
}
export async function sharing(data,auth) {
  if(data.action==='prepareVideo')return prepare(data,null)
  const token=randomBytes(32).toString('base64url')
  if(data.action==='create'){
    const code=Array.from({length:8},()=>alphabet[randomInt(alphabet.length)]).join('')
    const host=mac(token)
    const room={code,expires_at:now()+roomSeconds,host,active:{[host]:now()},seen:[browserKey(code,data.browserId)],files:[]}
    await put(roomKey(code),JSON.stringify(room),{...privateWrite,contentType:'application/json'})
    return {...snapshot(room),token,role:'sender'}
  }
  const code=String(data.code||'').toUpperCase()
  let pending, grant, checkpoint, copying
  try {
    for(let tries=0;tries<5;tries++){
      const {room,etag}=await load(code)
      const action=data.action
      let result
      if (action==='join'){
        const browser=browserKey(code,data.browserId)
        if(room.seen.includes(browser))fail(403,'This browser already used that code. Ask the sender for a new room.')
        if(!room.active[room.host])fail(404,'The sender left. Ask for a new room code.')
        if(Object.keys(room.active).length>=50) fail(409,'This room is full.')
        room.seen.push(browser)
        room.active[mac(token)]=now()
        result={token,role:'receiver'}
      }else{
        const member=authorize(room,auth,!['status','ticket','leave'].includes(action))
        if(action==='status' && now()-room.active[member]<75)return roomView(room)
        room.active[member]=now()
        if(action==='ticket'){
          const file=room.files.find(f=>f.id===data.fileId)
          if(!file)fail(404,'File not found.')
          const value=sign({...file,code,member,kind:'download',until:Math.min(now()+120,room.expires_at)})
          return {download_url:'/api/cliptrim?ticket='+value}
        }
        if(action==='status'){
          // Persist a lease periodically, rather than rewriting the room on each poll.
          result=await roomView(room)
        }else if(action==='progress'){
          checkpoint??=await progress(data,code,auth)
          if(!checkpoint)return {ok:true}
          const item=room.incoming
          if(item?.id!==checkpoint.id || item.state!=='uploading' ||
            Math.floor(4*item.loaded/item.size)>=checkpoint.quarter)return {ok:true}
          item.loaded=checkpoint.loaded
          item.updated_at=now()
          result={ok:true}
        }else if(action==='prepareFile'){
          checkSize(room,data.size)
          grant??=await prepare(data,room)
          const file=uploadGrant(grant,code,auth)
          room.uploadPath=file.path
          const count=Number.isInteger(data.count)&&data.count>=1&&data.count<=50?data.count:1
          const index=Number.isInteger(data.index)&&data.index>=1&&data.index<=count?data.index:1
          room.incoming={id:file.id,name:file.name,size:file.size,index,count,loaded:0,state:'uploading',updated_at:now()}
          result=grant
        }else if(action==='stopUpload'){
          const file=uploadGrant(data,code,auth)
          if(room.incoming?.id!==file.id||room.incoming.state!=='uploading')return {ok:true}
          room.incoming.state=data.cancelled===true?'cancelled':'failed'
          room.incoming.updated_at=now()
          result={ok:true}
        }else if(action==='close'){
          room.closed=true
          result={closed:true}
        }else if(action==='leave'){
          delete room.active[member]
          prune(room)
          result={left:true}
        }else if(action==='publish'||action==='shareClip'){
          if(!pending){
            if(action==='publish')uploadGrant(data,code,auth)
            const file=action==='publish'?await checkUpload(data.receipt,code):decode(data.jobId,'clip')
            const id=file.id || copying || uid()
            const path=action==='publish'?file.path:'files/'+code+'/'+id
            checkSize(room,file.size)
            if(action==='shareClip'&&!copying){
              // Blob copies don't provide byte events. Announce the work without
              // claiming a percentage, then reload in case someone joined.
              room.uploadPath=path
              room.incoming={id,name:file.name,size:file.size,index:1,count:1,loaded:0,state:'copying',updated_at:now()}
              try{
                await put(roomKey(code),JSON.stringify(room),{...privateWrite,contentType:'application/json',ifMatch:etag})
              }catch(error){
                if(error instanceof BlobPreconditionFailedError)continue
                throw error
              }
              copying=id
              continue
            }
            if(action==='shareClip')await copy(file.path,path,{...privateWrite,contentType:'video/mp4'})
            pending={path,id,name:file.name,size:file.size,created_at:now(),direct:action==='publish'&&file.size>multipartThreshold}
          }
          if(room.files.some(f=>f.id===pending.id))return {file_id:pending.id}
          if(room.incoming?.id===pending.id){
            if(!['uploading','copying'].includes(room.incoming.state))fail(409,'This upload was cancelled.')
            delete room.incoming
            delete room.uploadPath
          }
          checkSize(room,pending.size)
          room.files.push(pending)
          result={file_id:pending.id}
        }else fail(400,'Unknown room action.')
      }
      try{
        await saveRoom(room,etag)
      }catch(e){
        if(e instanceof BlobPreconditionFailedError)continue
        throw e
      }
      if(action==='join')return {...await roomView(room),...result}
      return result
    }
    fail(409,'Someone else updated the room. Please retry.')
  }catch(e){
    if(copying){
      try{
        const {room,etag}=await load(code)
        if(room.incoming?.id===copying){
          room.incoming.state='failed'
          room.incoming.updated_at=now()
          await put(roomKey(code),JSON.stringify(room),{...privateWrite,contentType:'application/json',ifMatch:etag})
          if(pending)await del(pending.path)
        }
      }catch{ /* Closed rooms and abandoned objects expire automatically. */ }
    }
    throw e
  }
}
