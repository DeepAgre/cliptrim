import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { createWriteStream, createReadStream } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { lookup } from 'node:dns/promises'
import { get as request } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import ipaddr from 'ipaddr.js'
import { get, del } from '@vercel/blob'
import { fail, checkUpload, saveClip, nameOf } from './storage.mjs'

const exec = promisify(execFile)
const bin = (name) => join(process.cwd(),'runtime-bin',name)
const max = 500 * 1024 ** 2
const hosts=['youtube.com','youtu.be','instagram.com','tiktok.com','drive.google.com','vimeo.com','facebook.com','fb.watch','twitter.com','x.com','dailymotion.com','twitch.tv']
const inputFlags=['-protocol_whitelist','file','-format_whitelist','mov,matroska,avi,flv,mpegts,ogg']
function childOptions(cwd,timeout) {
  return {cwd,timeout,killSignal:'SIGKILL',maxBuffer:8*1024**2,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,LANG:'C.UTF-8'}}
}
export async function withTemp(fn) {
  const dir=await mkdtemp(join(tmpdir(),'cliptrim-'))
  try{return await fn(dir)}finally{await rm(dir,{recursive:true,force:true})}
}
async function publicSource(raw){
  let url
  try { url=new URL(raw) }catch{fail(422,'Paste a valid public video link.')}
  if (url.protocol!=='https:' || url.username || url.password || url.port || !url.hostname.includes('.') || url.href.length>4096)
    fail(422,'Use a public HTTPS link without credentials.')
  const addresses=await lookup(url.hostname,{all:true})
  if (!addresses.length || addresses.some(({address})=>ipaddr.process(address).range()!=='unicast'))
    fail(422,'Use a public video link.')
  return {url,ip:addresses.find(a=>a.family===4) || addresses[0]}
}
// Pin each direct request to a validated public address. Never give a user URL to FFmpeg.
async function direct(raw,path,redirects=0) {
  if(redirects>4)fail(422,'Too many redirects.')
  const {url,ip}=await publicSource(raw)
  const stream=await new Promise((resolve,reject)=>{
    const req=request(url,{agent:false,family:ip.family,signal:AbortSignal.timeout(70000),
      lookup:(_host,_options,callback)=>callback(null,ip.address,ip.family)},resolve)
    req.once('error',reject)
  })
  if(stream.statusCode>=300 && stream.statusCode<400 && stream.headers.location){
    stream.destroy()
    return direct(new URL(stream.headers.location,url).href,path,redirects+1)
  }
  if(stream.statusCode!==200 || Number(stream.headers['content-length'])>max ||
     !/^(video\/|application\/(octet-stream|mp4|ogg))/i.test(stream.headers['content-type']||'')){
    stream.destroy()
    fail(422,'Use a supported public video page, a direct media file up to 500 MB, or a local video.')
  }
  let bytes=0
  const cap=new Transform({transform(chunk,_enc,done){
    bytes+=chunk.length
    if(bytes>max)done(new Error('Source too large'))
    else done(null,chunk)
  }})
  await pipeline(stream,cap,createWriteStream(path))
}
async function probe(path,dir){
  const {stdout}=await exec(bin('ffprobe'),['-v','error',...inputFlags,'-show_entries',
    'format=duration:stream=codec_type,height,width','-of','json',path],childOptions(dir,18000))
  const result=JSON.parse(stdout)
  const video=result.streams.find(s=>s.codec_type==='video')
  if(!video?.height || !video.width || video.height*video.width>35000000)fail(422,'Choose a readable video.')
  return {height:video.height,duration:Math.floor(Number(result.format.duration))}
}
async function remote(data,dir){
  const {url}=await publicSource(data.url)
  const path=join(dir,'source')
  if(!hosts.some(h=>url.hostname===h||url.hostname.endsWith('.'+h))){
    await direct(url.href,path)
    const {height,duration}=await probe(path,dir)
    return {title:nameOf(decodeURIComponent(url.pathname.split('/').pop()||'clip')),duration,qualities:[height],inputs:[...inputFlags,'-i',path]}
  }
  const args=['--ignore-config','--no-playlist','--no-warnings','--socket-timeout','12','--retries','1',
    '--extractor-retries','1','--no-cache-dir','--js-runtimes','node:'+process.execPath,'--dump-single-json','--skip-download','--',url.href]
  const {stdout}=await exec(bin('yt-dlp'),args,childOptions(dir,55000)).catch(err=>{
    // Extract only a safe category. Raw extractor logs may contain signed links.
    const reason=String(err.stderr||'')
    const site=/(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname)?'YouTube':'The video platform'
    if(/confirm you.re not a bot|not a bot|unusual traffic|automated requests/i.test(reason))
      fail(422,site+' requires a verification check on this server. Choose Local video and select a copy you have permission to use.')
    if(/sign in|login required|log in|private video|cookies|authentication/i.test(reason))
      fail(422,site+' requires sign-in for this link. Try a public link or choose Local video.')
    if(/429|rate.limit|too many requests/i.test(reason))
      fail(429,site+' is limiting requests. Try again later or choose Local video.')
    if(/not available in your country|region|geo.restrict/i.test(reason))
      fail(422,site+' restricts playback in the server region. Choose Local video instead.')
    if(/JS runtime|JavaScript runtime|challenge solver|signature extraction/i.test(reason))
      fail(422,site+' did not provide a usable playback stream. Choose Local video or try again later.')
    if(/unavailable|removed|does not exist/i.test(reason))
      fail(422,site+' reports that this video is unavailable. Check the link or choose Local video.')
    if(err.killed)fail(504,'The video platform took too long to respond. Please retry.')
    fail(422,site+' did not return public video details. Try a different link or choose Local video.')
  })
  const info=JSON.parse(stdout)
  if(info.is_live || info.entries)fail(422,'Use a link to a single recorded video.')
  const formats=(info.formats || []).filter(f=>f.url?.startsWith('https:') && !f.has_drm)
  const videos=formats.filter(f=>f.vcodec!=='none' && f.height>0 && f.height<=4320)
  const qualities=[...new Set(videos.map(f=>f.height))].sort((a,b)=>a-b)
  if(!qualities.length)fail(422,'The platform did not provide a public video stream. Try uploading the file.')
  const video=videos.filter(f=>f.height===(data.quality || qualities.at(-1))).sort((a,b)=>
    Number(b.vcodec?.startsWith('avc1')||false)-Number(a.vcodec?.startsWith('avc1')||false)||(b.tbr||0)-(a.tbr||0))[0]
  if(!video)fail(422,'This resolution is unavailable. Reload the link.')
  const audio=video.acodec==='none' ? formats.filter(f=>f.vcodec==='none' && f.acodec!=='none').at(-1) : null
  const inputs=[]
  for(const fmt of [video,audio].filter(Boolean)){
    await publicSource(fmt.url)
    const headers=Object.entries(fmt.http_headers || {}).filter(([k,v])=>/^(User-Agent|Origin|Referer|Accept|Accept-Language)$/i.test(k) && !/[\n\r]/.test(v))
    inputs.push('-protocol_whitelist','https,tls,tcp,crypto','-rw_timeout','20000000')
    if(headers.length)inputs.push('-headers',headers.map(([k,v])=>k+': '+v+'\r\n').join(''))
    inputs.push('-i',fmt.url)
  }
  let duration=Math.floor(Number(info.duration))
  if(!duration){
    const result=await exec(bin('ffprobe'),['-v','error',...inputs.slice(0,inputs.indexOf('-i')),
      '-show_entries','format=duration','-of','json',video.url],childOptions(dir,18000))
    duration=Math.floor(Number(JSON.parse(result.stdout).format.duration))
  }
  return {title:nameOf(info.title),duration,qualities,inputs,separate:!!audio}
}
function seconds(value){
  if(!/^\d{2,3}:[0-5]\d:[0-5]\d$/.test(value))fail(422,'Use HH:MM:SS timestamps.')
  return value.split(':').reduce((n,s)=>60*n+Number(s),0)
}
export async function processMedia(data,dir,update){
  let file
  try {
    let source
    if(data.receipt){
      file=await checkUpload(data.receipt)
      const blob=await get(file.path,{access:'private',useCache:false})
      if(!blob?.stream)fail(404,'The video expired. Select it again.')
      const path=join(dir,'source')
      await pipeline(blob.stream,createWriteStream(path))
      const {height,duration}=await probe(path,dir)
      source={height,duration,title:file.name,inputs:[...inputFlags,'-i',path]}
    }else source=await remote(data,dir)
    const {duration,title,qualities,inputs,separate}=source
    if(!Number.isFinite(duration)||duration<1||duration>14400)fail(422,'Choose a video between 1 second and 4 hours.')
    if(data.action==='info')return {title,thumbnail:null,duration_seconds:duration,video_id:title,
      available_qualities:qualities,default_quality:qualities.at(-1),max_clip_seconds:1800}
    const start=seconds(data.start), end=seconds(data.end), length=end-start
    if(length<1 || length>1800 || end>duration)fail(422,'Select a valid clip up to 30 minutes.')
    if(!Number.isInteger(data.quality)||data.quality<1||data.quality>4320 ||
      (source.height?data.quality>source.height:!qualities.includes(data.quality)))fail(422,'Choose an available resolution.')
    const output=join(dir,'clip.mp4')
    const args=['-nostdin','-v','error','-filter_threads','1']
    for(const arg of inputs){
      if(arg==='-i')args.push('-ss',String(start),'-threads','2')
      args.push(arg)
    }
    args.push('-map','0:v:0','-map',separate?'1:a:0':'0:a:0?','-t',String(length),'-vf','scale=-2:'+data.quality,
      '-c:v','libx264','-preset','veryfast','-crf','23','-threads','2','-c:a','aac','-b:a','160k',
      '-movflags','+faststart','-progress','pipe:1','-nostats',output)
    update(5)
    await new Promise((resolve,reject)=>{
      const proc=spawn(bin('ffmpeg'),args,{...childOptions(dir,190000),stdio:['ignore','pipe','ignore']})
      let previous=5
      proc.stdout.on('data',chunk=>{
        const time=Number(/out_time_ms=(\d+)/.exec(String(chunk))?.[1])
        const progress=Math.min(94,Math.floor(5+89*time/1e6/length))
        if(progress>previous){update(progress);previous=progress}
      })
      proc.once('error',reject)
      proc.once('close',code=>code===0?resolve():reject(new Error('Encoding failed')))
    })
    update(96)
    const result=await probe(output,dir)
    if(result.duration+1<length)fail(422,'The source stopped early. Choose a shorter clip or upload a local file.')
    const name=nameOf(title).replace(/\.[a-z0-9]{2,5}$/i,'')+'_'+start+'-'+end+'.mp4'
    return await saveClip(createReadStream(output),name,(await stat(output)).size)
  }finally{
    if(file)await del(file.path).catch(()=>{})
  }
}
