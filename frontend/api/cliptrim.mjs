import { downloadClip, download, sharing, fail } from '../server/storage.mjs'
import { withTemp, processMedia } from '../server/media.mjs'

const limits=new Map()
function throttle(req,action){
  if(['status','leave','close','ticket'].includes(action))return
  const key=String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'guest')+':'+action
  const now=Date.now()
  for(const [k,v] of limits)if(v.until<now)limits.delete(k)
  const record=limits.get(key)||{count:0,until:now+60000}
  limits.set(key,record)
  if(++record.count>(['trim','info','create'].includes(action)?10:60))fail(429,'Please wait a minute before retrying.')
}
export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  const send=event=>res.write(JSON.stringify(event)+'\n')
  let action
  try{
    if(req.method==='GET'){
      if(req.query.ticket)return await download(req.query.ticket,res)
      if(req.query.clip)return await downloadClip(req.query.clip,res)
      return res.status(200).json({status:'ok'})
    }
    if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))fail(400,'Use a JSON request.')
    const data=req.body
    action=data?.action
    if(typeof action!=='string'||action.length>32)fail(400,'Invalid operation.')
    throttle(req,action)
    if(action==='info')return res.status(200).json(await withTemp(dir=>processMedia(data,dir)))
    if(action==='trim'){
      res.setHeader('Content-Type','application/x-ndjson')
      send({progress:1})
      const final=await withTemp(dir=>processMedia(data,dir,progress=>send({progress})))
      send(final)
      return res.end()
    }
    const auth=req.headers.authorization?.replace(/^Bearer /,'')||''
    return res.status(200).json(await sharing(data,auth))
  }catch(error){
    // Do not log source links, tokens, filenames or command arguments.
    console.warn('ClipTrim operation failed',action,error.name,error.code,error.httpStatus)
    const detail=error.httpStatus?error.message:action==='info'?'This source could not be read. Try a public video URL or upload the file.':
      action==='trim'?'Could not process this video. Try a shorter clip, a lower resolution or a local file.':
      'The transfer could not be completed. Retry in a moment.'
    if(res.headersSent){
      if(action==='trim'){send({detail}); res.end()}
      else res.destroy()
    }else res.status(error.httpStatus || 502).json({detail})
  }
}
