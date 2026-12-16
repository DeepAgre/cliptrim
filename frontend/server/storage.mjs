import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { get, put, head, copy, del, issueSignedToken, presignUrl, BlobPreconditionFailedError } from '@vercel/blob'

const maxFile = 500 * 1024 ** 2
const maxRoom = 1024 ** 3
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
async function load(code) {
  if (!/^[A-Z2-9]{8}$/.test(code)) fail(404,'Check the room code.')
  const result = await get(roomKey(code), {access:'private',useCache:false})
  if (!result?.stream) fail(404,'Room not found or expired. Check the code.')
  const room = await new Response(result.stream).json()
  if (room.closed || room.expires_at <= now()) fail(404,'This room has closed or expired.')
  return { room, etag:result.blob.etag }
}
function snapshot(room) {
  const files = room.files.map(({id,name,size,created_at})=>({id,name,size,created_at}))
  return {code:room.code,expires_at:room.expires_at,files,online_count:room.members.length+1,
    max_file_bytes:maxFile,max_room_bytes:maxRoom,used_bytes:files.reduce((s,f)=>s+f.size,0)}
}
function checkSize(room,size) {
  if (!Number.isSafeInteger(size) || size<1 || size>maxFile) fail(413,'Choose a nonempty file up to 500 MB.')
  if (room && (room.files.length>=50 || snapshot(room).used_bytes+size>maxRoom))
    fail(413,'The room has reached its storage limit. Start another room.')
}
function authorize(room, auth, hostOnly) {
  const key = mac(auth)
  if (!auth || (key!==room.host && (hostOnly || !room.members.includes(key))))
    fail(403,hostOnly?'Only the sender can do this.':'Please rejoin the room.')
  return key
}
async function prepare(data, room) {
  checkSize(room,data.size)
  const id = uid()
  const path = (room ? 'files/' + room.code + '/' : 'inputs/') + id
  const validUntil = Math.min(Date.now()+900000,room ? room.expires_at*1000 : Infinity)
  const options = {pathname:path,validUntil,maximumSizeInBytes:data.size,allowedContentTypes:['application/octet-stream']}
  const delegation = await issueSignedToken({...options,operations:['put']})
  const upload = await presignUrl(delegation,{...options,operation:'put',access:'private',ttlDays:1,addRandomSuffix:false})
  return {url:upload.presignedUrl,receipt:sign({kind:'upload',id,path,name:nameOf(data.name),size:data.size,
    code:room?.code || null,until:Math.floor(validUntil/1000)})}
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
    if(!room.files.some(f=>f.path===data.path))fail(404,'File no longer available.')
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
    const room={code,expires_at:now()+3600,host:mac(token),members:[],files:[]}
    await put(roomKey(code),JSON.stringify(room),{...privateWrite,contentType:'application/json'})
    return {...snapshot(room),token,role:'sender'}
  }
  const code=String(data.code||'').toUpperCase()
  let pending
  try {
    for(let tries=0;tries<5;tries++){
      const {room,etag}=await load(code)
      const action=data.action
      let result
      if (action==='join'){
        if(room.members.length>=49) fail(409,'This room is full.')
        room.members.push(mac(token))
        result={...snapshot(room),token,role:'receiver'}
      }else{
        const member=authorize(room,auth,!['status','ticket','leave'].includes(action))
        if(action==='status')return snapshot(room)
        if(action==='prepareFile')return prepare(data,room)
        if(action==='ticket'){
          const file=room.files.find(f=>f.id===data.fileId)
          if(!file)fail(404,'File not found.')
          const value=sign({...file,code,kind:'download',until:Math.min(now()+120,room.expires_at)})
          return {download_url:'/api/cliptrim?ticket='+value}
        }
        if(action==='close'){
          room.closed=true
          result={closed:true}
        }else if(action==='leave'){
          room.members=room.members.filter(id=>id!==member)
          result={left:true}
        }else if(action==='publish'||action==='shareClip'){
          if(!pending){
            const file=action==='publish'?await checkUpload(data.receipt,code):decode(data.jobId,'clip')
            const id=file.id || uid()
            const path='files/'+code+'/'+id
            checkSize(room,file.size)
            if(action==='shareClip')await copy(file.path,path,{...privateWrite,contentType:'video/mp4'})
            pending={path,id,name:file.name,size:file.size,created_at:now()}
          }
          if(room.files.some(f=>f.id===pending.id))return {file_id:pending.id}
          checkSize(room,pending.size)
          room.files.push(pending)
          result={file_id:pending.id}
        }else fail(400,'Unknown room action.')
      }
      try{
        await put(roomKey(code),JSON.stringify(room),{...privateWrite,contentType:'application/json',ifMatch:etag})
      }catch(e){
        if(e instanceof BlobPreconditionFailedError)continue
        throw e
      }
      if(room.closed)await del([roomKey(code),...room.files.map(f=>f.path)])
      return result
    }
    fail(409,'Someone else updated the room. Please retry.')
  }catch(e){
    if(pending && data.action==='shareClip')await del(pending.path).catch(()=>{})
    throw e
  }
}
