// Run with Node 24+. Uses one synthetic two-part upload and one download.
import {randomBytes,createHash} from 'node:crypto'
import { uploadParts } from '../frontend/src/multipart.ts'

const endpoint=new URL('/api/cliptrim',process.argv[2])
const browserId=()=>randomBytes(16).toString('hex')
const digest=buffer=>createHash('sha256').update(new Uint8Array(buffer)).digest('hex')
async function call(action,session,data={}){
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',
    ...(session?{Authorization:'Bearer '+session.token}:{})},
    body:JSON.stringify({action,code:session?.code,...data})})
  if(!response.ok)throw new Error(action+' HTTP '+response.status)
  return response.json()
}
let stage='create'
let sender
try{
  sender=await call('create',null,{browserId:browserId()})
  const receiver=await call('join',null,{browserId:browserId(),code:sender.code})
  const file=new File([new Uint8Array(32*1024**2),randomBytes(1024*256)],'Sample file.bin')
  const expected=digest(await file.arrayBuffer())
  stage='prepare'
  const grant=await call('prepareFile',sender,{name:file.name,size:file.size})
  stage='multipart upload'
  let last=0
  await uploadParts(grant,file,value=>{
    if(value<last||value>file.size)throw new Error('Wrong progress')
    last=value
  },AbortSignal.timeout(180000))
  if(last!==file.size)throw new Error('Missing progress')
  stage='publish'
  const {file_id}=await call('publish',sender,{receipt:grant.receipt})
  console.log('PASS two-part upload, byte progress and publication')
  stage='ticket'
  const {download_url}=await call('ticket',receiver,{fileId:file_id})
  const url=new URL(download_url,endpoint)
  stage='redirect'
  const redirect=await fetch(url,{redirect:'manual'})
  if(redirect.status!==302)throw new Error('Redirect HTTP '+redirect.status)
  stage='direct download'
  const target=new URL(redirect.headers.get('location'))
  if(target.protocol!=='https:'||!target.hostname.endsWith('.private.blob.vercel-storage.com'))throw new Error('Wrong storage address')
  stage='fetch attachment'
  const response=await fetch(target,{headers:{'Accept-Encoding':'identity'}})
  if(response.status!==200)throw new Error('Download HTTP '+response.status)
  stage='check bytes'
  const hash=createHash('sha256')
  for await(const chunk of response.body)hash.update(chunk)
  if(hash.digest('hex')!==expected)throw new Error('Download bytes differ')
  stage='check attachment'
  if(!response.headers.get('content-disposition')?.startsWith('attachment'))throw new Error('Missing attachment header')
  console.log('PASS private download as attachment with matching SHA-256')
  stage='leave'
  await call('leave',receiver)
  if((await fetch(url,{redirect:'manual'})).status!==403)throw new Error('Ticket still works')
  await call('leave',sender)
  sender=null
  if((await fetch(url,{redirect:'manual'})).status!==404)throw new Error('Room still active')
  console.log('PASS ticket revoked and last exit closed room')
}catch(error){
  const describe=value=>String(value||'').replace(/https?:\/\/\S+/g,'[url]').replace(/[a-zA-Z0-9_-]{18,}/g,'[redacted]').slice(0,120)
  console.error('FAIL',stage,describe(error.message),describe(error.cause?.message),error.cause?.code||'')
  process.exitCode=1
}finally{
  if(sender)await call('close',sender).catch(()=>{})
}
