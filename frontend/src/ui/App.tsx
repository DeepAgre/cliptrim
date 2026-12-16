import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, ArrowDownToLine, Check, Clock3, Film, FolderOpen, Link2, LoaderCircle, Scissors, ShieldCheck, Share2, TriangleAlert } from 'lucide-react'
import { api, ApiError, hosted, type JobStatus, type VideoInfo } from '../api'
import { hostedTrim } from '../hosted'
import SceneEffects from './SceneEffects'
import SiteNav from './SiteNav'
import SiteSections, { PortfolioInvite } from './SiteSections'
import FileSharing, { type ShareableClip } from './FileSharing'
import { treeRegions } from './landscapeRegions'

const pad = (n:number) => String(n).padStart(2,'0')
const format = (n:number) => `${pad(Math.floor(n/3600))}:${pad(Math.floor(n/60)%60)}:${pad(n%60)}`
const parse = (s:string) => { const m=/^(\d{2,}):(\d{2}):(\d{2})$/.exec(s); return m && +m[2]<60 && +m[3]<60 ? +m[1]*3600 + +m[2]*60 + +m[3] : NaN }
const qualityLabel=(height:number)=>`${height}p${height===1440?' · 2K':height===2160?' · 4K':height===4320?' · 8K':''}`

function UrlInput({value,onChange,onSubmit,loading}:{value:string;onChange:(v:string)=>void;onSubmit:()=>void;loading:boolean}) {
 return <form className="url-form" onSubmit={e=>{e.preventDefault();onSubmit()}}><label className="sr-only" htmlFor="video-url">Video URL</label><Link2 size={19}/><input id="video-url" type="url" placeholder="Paste a video link (YouTube, TikTok, Drive…)" value={value} onChange={e=>onChange(e.target.value)} required aria-describedby="url-help"/><span id="url-help" className="sr-only">Paste a public video link from a supported media site</span><button className="primary compact" disabled={loading||!value.trim()}>{loading?<LoaderCircle className="spin" size={17}/>:<>Load video <span>→</span></>}</button></form>
}
function TimeRangeInput({label,value,onChange,max}:{label:string;value:string;onChange:(v:string)=>void;max:number}) {
 const refs=[useRef<HTMLInputElement>(null),useRef<HTMLInputElement>(null),useRef<HTMLInputElement>(null)]
 const vals=value.split(':'); const [active,setActive]=useState<number|null>(null),[draft,setDraft]=useState('')
 const draftRef=useRef(''),committedRef=useRef(false)
 const commit=(i:number,raw:string)=>{const next=[...vals],digits=raw.replace(/\D/g,'').slice(0,i===0?3:2);if(!digits)return;next[i]=String(i===0?Number(digits):Math.min(59,Number(digits))).padStart(2,'0');let total=Number(next[0])*3600+Number(next[1])*60+Number(next[2]);total=Math.max(0,Math.min(max,total));onChange(format(total))}
 const key=(e:React.KeyboardEvent<HTMLInputElement>,i:number)=>{
  if(e.key==='ArrowLeft'&&e.currentTarget.selectionStart===0&&i>0){e.preventDefault();refs[i-1].current?.focus();return}
  if(e.key==='ArrowRight'&&e.currentTarget.selectionEnd===e.currentTarget.value.length&&i<2){e.preventDefault();refs[i+1].current?.focus();return}
  if(e.key==='Backspace'&&!e.currentTarget.value&&i>0){refs[i-1].current?.focus();return}
  if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return
  e.preventDefault();const step=e.shiftKey?10:1,direction=e.key==='ArrowUp'?1:-1
  const current=[+vals[0],+vals[1],+vals[2]], increments=[3600,60,1]
  const total=Math.max(0,Math.min(max,current[0]*3600+current[1]*60+current[2]+direction*step*increments[i]))
  const next=format(total).split(':');onChange(next.join(':'));draftRef.current='';committedRef.current=true;setActive(null)
 }
 const paste=(e:React.ClipboardEvent<HTMLInputElement>)=>{const text=e.clipboardData.getData('text').trim();if(/^\d{1,}:\d{2}:\d{2}$/.test(text)){e.preventDefault();const n=parse(text);if(Number.isFinite(n))onChange(format(Math.min(max,n)));committedRef.current=true;setActive(null)}}
 const limits=[Math.max(2,String(Math.floor(max/3600)).length),2,2]
 return <div className="time-field"><span>{label}</span><div className="time-box segmented-time"><Clock3 size={16}/>{vals.map((part,i)=><Fragment key={i}>{i>0&&<span className="time-colon">:</span>}<input ref={refs[i]} aria-label={`${label} ${['hours','minutes','seconds'][i]}`} value={active===i?draft:part} placeholder="00" onFocus={()=>{setActive(i);setDraft('');draftRef.current='';committedRef.current=false}} onChange={e=>{const raw=e.target.value.replace(/\D/g,'').slice(0,limits[i]);setActive(i);setDraft(raw);draftRef.current=raw;committedRef.current=false;if(raw.length>=limits[i]){commit(i,raw);committedRef.current=true;setActive(null);if(i<2)refs[i+1].current?.focus()}}} onBlur={()=>{if(active===i&&draftRef.current&&!committedRef.current)commit(i,draftRef.current);setActive(null)}} onKeyDown={e=>{key(e,i);if(e.key==='Enter'){e.preventDefault();commit(i,draftRef.current);committedRef.current=true;setActive(null)}}} onPaste={paste} inputMode="numeric" maxLength={limits[i]}/></Fragment>)}</div></div>
}
export default function App(){
 const [sharingOpen,setSharingOpen]=useState(()=>new URLSearchParams(location.search).has('room'))
 const [sharingClip,setSharingClip]=useState<ShareableClip|null>(null)
 const [sourceMode,setSourceMode]=useState<'youtube'|'local'>('youtube'),[url,setUrl]=useState(''),[localFile,setLocalFile]=useState<File|null>(null),[localPreviewUrl,setLocalPreviewUrl]=useState(''),[video,setVideo]=useState<VideoInfo|null>(null),[start,setStart]=useState('00:00:00'),[end,setEnd]=useState('00:00:00'),[selectedQuality,setSelectedQuality]=useState<number|null>(null),[loading,setLoading]=useState(false),[uploadProgress,setUploadProgress]=useState(0),[jobId,setJobId]=useState(''),[job,setJob]=useState<JobStatus|null>(null),[error,setError]=useState('')
 const duration=video?.duration_seconds||0, maxClip=video?.max_clip_seconds||1800, a=parse(start), b=parse(end)
 const qualities=video?.available_qualities||[],quality=selectedQuality??video?.default_quality??Math.max(0,...qualities)
 useEffect(()=>()=>{if(localPreviewUrl)URL.revokeObjectURL(localPreviewUrl)},[localPreviewUrl])
 const rangeError=useMemo(()=>{if(!video)return '';if(!Number.isFinite(a)||!Number.isFinite(b))return 'Use HH:MM:SS for both times.';if(a>=b)return 'Start time must be before end time.';if(b>duration)return 'End time cannot exceed the video duration.';if(b-a>maxClip)return `Clips can be up to ${Math.floor(maxClip/60)} minutes long.`;return ''},[video,a,b,duration,maxClip])
 async function fetchInfo(){setLoading(true);setError('');setVideo(null);setSelectedQuality(null);setJob(null);try{const data=await api.info(url.trim());setVideo(data);setSelectedQuality(data.default_quality);setStart('00:00:00');setEnd(format(data.duration_seconds))}catch(e){setError(e instanceof Error?e.message:'Could not load this video.')}finally{setLoading(false)}}
 function chooseMode(mode:'youtube'|'local'){if(loading)return;setSourceMode(mode);setVideo(null);setJob(null);setJobId('');setError('');setStart('00:00:00');setEnd('00:00:00');setSelectedQuality(null);if(mode==='youtube'){setLocalFile(null);setLocalPreviewUrl('')}else setUrl('')}
 function chooseLocalFile(file:File|null){if(!file)return;const allowed=['.mp4','.mov','.mkv','.webm','.m4v','.avi'];const extension=`.${file.name.split('.').pop()?.toLowerCase()||''}`;if(!allowed.includes(extension)){setError('Choose an MP4, MOV, MKV, WebM, M4V, or AVI video.');return}if(file.size>500*1024*1024){setError('This file is larger than the 500 MB upload limit.');return}setError('');setVideo(null);setJob(null);setJobId('');setLocalFile(file);const preview=URL.createObjectURL(file);setLocalPreviewUrl(preview);const media=document.createElement('video');media.preload='metadata';media.onloadedmetadata=()=>{const durationSeconds=Math.floor(media.duration),height=media.videoHeight;if(!Number.isFinite(durationSeconds)||durationSeconds<1||height<1){setError('Could not read this video. Try another file.');return}const available=[144,240,360,480,720,1080,1440,2160,4320].filter(h=>h<=height);if(!available.length||available[available.length-1]!==height)available.push(height);const data:VideoInfo={title:file.name,thumbnail:null,duration_seconds:durationSeconds,video_id:'local',max_clip_seconds:1800,available_qualities:available,default_quality:Math.max(...available)};setVideo(data);setSelectedQuality(data.default_quality);setStart('00:00:00');setEnd(format(durationSeconds))};media.onerror=()=>setError('Could not read this video. Try an MP4, MOV, MKV, WebM, M4V, or AVI file.');media.src=preview}
 async function beginTrim(){
  if(!video||rangeError||!quality||loading)return
  setLoading(true);setError('');setUploadProgress(0);setJobId('')
  try{
   if(hosted){
    const result=await hostedTrim(sourceMode==='local'&&localFile?localFile:url.trim(),start,end,quality,setUploadProgress,setJob)
    setJob({status:'done',phase:'done',progress:100,error_message:null,filename:result.filename})
    setJobId(result.job_id)
   }else{
    const result=sourceMode==='local'&&localFile?await api.localTrim(localFile,start,end,quality,setUploadProgress):await api.trim(url.trim(),start,end,quality)
    setJobId(result.job_id)
    setJob({status:'queued',phase:'queued',progress:0,error_message:null,filename:null})
   }
  }catch(e){
   setJob(null);setError(e instanceof Error?e.message:'Could not start trimming.')
  }finally{setLoading(false)}
 }
 useEffect(()=>{
  if(!jobId||job?.status==='done'||job?.status==='error')return
  let active=true
  let timer:ReturnType<typeof setTimeout>
  const poll=async()=>{
   try{
    const state=await api.job(jobId)
    if(!active)return
    setError('')
    setJob(state)
    if(state.status!=='done'&&state.status!=='error')timer=setTimeout(poll,1000)
   }catch(e){
    if(!active)return
    if(e instanceof ApiError && e.status===404){
     setJobId('')
     setJob(null)
     setError('This trim expired or the server restarted. Start the trim again.')
     return
    }
    setError(e instanceof Error?e.message:'Could not check progress.')
    timer=setTimeout(poll,2500)
   }
  }
  timer=setTimeout(poll,350)
  return()=>{active=false;clearTimeout(timer)}
 },[jobId,job?.status])
 const reset=()=>{setVideo(null);setJob(null);setJobId('');setError('');setStart('00:00:00');setEnd('00:00:00');setSelectedQuality(null);setUploadProgress(0);if(sourceMode==='local'){setLocalFile(null);setLocalPreviewUrl('')}else setUrl('')}
 const trimSameVideo=()=>{setJobId('');setJob(null);setError('');setStart('00:00:00');setEnd(format(duration));setUploadProgress(0)}
 const busy=!!job&&job.status!=='done'&&job.status!=='error'
 const statusText=job?.phase==='preparing'?'Opening the link and preparing formats…':job?.phase==='streaming'?'Downloading and encoding your selected section…':job?.phase==='fallback'?'Switching to a compatible download…':job?.phase==='downloading'?'Downloading the selected segment…':job?.phase==='encoding'?'Finishing your MP4…':job?.status==='queued'?'Preparing trim job…':'Processing your clip…'
 return <main className="page" id="top"><div className="site-landscape" aria-hidden="true"><canvas className="pond-surface"/>{treeRegions.map(region=><div key={region.name} className="reactive-tree" data-tree={region.name}/>)}</div><a className="skip-link" href="#studio">Skip to the trimming studio</a><SceneEffects/><SiteNav/>
 <section className="studio-section home-studio" id="home" aria-labelledby="studio-title"><div className="home-copy">
  <h1 id="studio-title"><span>Trim videos.</span> <em>By timestamp.</em></h1>
  <p>Paste a public video link or choose a local file. Set the start and end times, pick a resolution and download or share your MP4.</p>
  <div className="source-platforms" aria-label="Supported video sources">
    <span>YouTube & Shorts</span><span>Google Drive</span><span>TikTok</span><span>Instagram Reels</span>
  </div>
  <button className="sharing-home-entry" onClick={()=>{setSharingClip(null);setSharingOpen(true)}}>
    <Share2 size={21}/><span><b>File sharing</b><small>Send any file or join with a room code</small></span><ArrowUpRight size={19}/>
  </button>
 </div>
 <div className="studio-column" data-loaded={!!video}>
  <div className="studio-stack" aria-hidden="true"><div className="film-negative"/><div className="film-slide"/></div>
  <div className="workspace" id="studio"><div className="studio-heading"><div><span className="studio-kicker">CLIPTRIM STUDIO · NO SIGN-UP</span><h2>Trim your video</h2></div><span className="studio-mark"><Scissors size={22}/></span></div><div className="step-label"><span className="step-number">01</span><span>Choose your source</span></div><div className="source-switch" role="group" aria-label="Video source"><button type="button" aria-pressed={sourceMode==='youtube'} className={sourceMode==='youtube'?'selected':''} disabled={loading||busy} onClick={()=>chooseMode('youtube')}><Link2 size={15}/> Video link</button><button type="button" aria-pressed={sourceMode==='local'} className={sourceMode==='local'?'selected':''} disabled={loading||busy} onClick={()=>chooseMode('local')}><FolderOpen size={15}/> Local video</button></div>
 {sourceMode==='youtube'?<UrlInput value={url} onChange={setUrl} onSubmit={fetchInfo} loading={loading&&!video}/>:<div className="local-source"><label className="file-picker" htmlFor="local-video"><input id="local-video" type="file" accept="video/mp4,video/quicktime,video/x-matroska,video/webm,video/x-m4v,video/x-msvideo,.mp4,.mov,.mkv,.webm,.m4v,.avi" onChange={e=>chooseLocalFile(e.target.files?.[0]||null)}/><span className="file-picker-icon"><FolderOpen size={20}/></span><b>{localFile?'Choose a different file':'Choose a video from this device'}</b><small>MP4, MOV, MKV, WebM, M4V or AVI · up to 500 MB</small></label>{localFile&&<div className="selected-file"><Film size={15}/><span>{localFile.name}</span><small>{(localFile.size/(1024*1024)).toFixed(1)} MB</small></div>}</div>}{error&&!video&&<div className="error-box" role="alert"><TriangleAlert size={17}/><span>{error}</span><button onClick={sourceMode==='youtube'?fetchInfo:()=>setError('')}>Try again</button></div>}
 {video&&<><div className="video-card"><div className="thumb-wrap">{sourceMode==='youtube'&&video.thumbnail?<img src={video.thumbnail} alt="Video thumbnail"/>:sourceMode==='local'&&localPreviewUrl?<video src={localPreviewUrl} muted playsInline aria-label="Local video preview"/>:<div className="thumb-empty"><Film/></div>}<span className="duration">{format(duration)}</span></div><div className="video-meta"><div className="video-source"><span className="yt-dot"/> {sourceMode==='local'?'LOCAL VIDEO':'VIDEO LINK'}</div><h2>{video.title}</h2><p>{sourceMode==='local'?'Local video loaded. Set the range to export.':'Video loaded. Set the range to export.'}</p></div><div className="check-badge"><Check size={17}/></div></div>
 <div className="step-label step-two"><span className="step-number">2</span><span>Set start and end times</span></div><div className="range-row"><TimeRangeInput label="START TIME" value={start} onChange={setStart} max={duration}/><div className="range-divider"><span>to</span><div/></div><TimeRangeInput label="END TIME" value={end} onChange={setEnd} max={duration}/></div><div className="time-hint">Click a number to replace it. Type digits to move between fields; use ↑ and ↓ for fine adjustments.</div><div className="range-caption">{rangeError?<span className="inline-error" role="alert">{rangeError}</span>:<span><Clock3 size={14}/> Clip length: <b>{format(b-a)}</b></span>}<span className="max-note">Max {Math.floor(maxClip/60)} minutes</span></div>
 <label className="quality-select"><span>TRIM QUALITY</span><select aria-label="Trim quality" value={quality||''} onChange={e=>setSelectedQuality(Number(e.target.value))} disabled={!qualities.length}>{qualities.map(height=><option value={height} key={height}>{qualityLabel(height)}</option>)}</select><small>Available resolutions for this video, lowest to highest.</small></label>
 {error&&video&&<div className="error-box" role="alert"><TriangleAlert size={17}/><span>{error}</span><button onClick={beginTrim}>Try again</button></div>}
 {!job&&<button className="primary trim-btn" disabled={!!rangeError||loading||!quality} onClick={beginTrim}>{loading?<><LoaderCircle className="spin"/> {sourceMode==='local'?'Uploading video…':'Starting…'}</>:<><Scissors size={18}/> Trim clip <span className="btn-arrow">→</span></>}</button>}
 {sourceMode==='local'&&loading&&!job&&<div className="progress-card upload-progress" aria-live="polite"><div className="progress-head"><span className="progress-icon"><LoaderCircle className="spin" size={18}/></span><div><b>{uploadProgress>=100?'Checking your video…':'Uploading your video…'}</b><small>The file is sent securely for temporary processing.</small></div><strong>{uploadProgress}%</strong></div><div className="progress-track"><div style={{width:`${uploadProgress}%`}}/></div></div>}
 {busy&&<div className="progress-card" aria-live="polite"><div className="progress-head"><span className="progress-icon"><LoaderCircle className="spin" size={18}/></span><div><b>{statusText}</b><small>Selected section · {qualityLabel(quality)}</small></div><strong>{Math.round(job?.progress||0)}%</strong></div><div className="progress-track"><div style={{width:`${job?.progress??1}%`}}/></div><div className="progress-foot"><span>PROCESSING YOUR CLIP</span><span>{job?.phase==='preparing'?'Connecting':job?.phase==='encoding'?'Encoding MP4':job?.phase==='fallback'?'Retrying download':'Streaming selected section'}</span></div></div>}
 {job?.status==='done'&&<div className="done-card"><div className="done-icon"><Check size={22}/></div><div className="done-copy"><b>Clip ready for download</b><span>{job.filename}</span></div><a className="primary download-btn" href={api.downloadUrl(jobId)}><ArrowDownToLine size={18}/> Download</a></div>}
 {job?.status==='error'&&<div className="error-box" role="alert"><TriangleAlert size={18}/><span>{job.error_message||'We couldn’t trim this video.'}</span><button onClick={()=>{setJob(null);beginTrim()}}>Try again</button></div>}
 {job?.status==='done'&&<div className="done-actions"><button className="share-clip-btn" onClick={()=>{setSharingClip({id:jobId,name:job.filename||'clip.mp4'});setSharingOpen(true)}}><Share2 size={16}/> Share clip to a room</button><button className="reset-btn" onClick={trimSameVideo}>Trim another section from this video <span>→</span></button><button className="change-video-btn" onClick={reset}>Choose a different video</button></div>}
 </>}
 <div className="trust-note"><ShieldCheck size={15}/><span>{hosted?'Clips are available for 15 minutes. Temporary files expire automatically.':'Temporary processing. Files are deleted automatically.'}</span></div></div></div><PortfolioInvite/></section>
 <SiteSections/><FileSharing open={sharingOpen} onClose={()=>setSharingOpen(false)} clip={sharingClip} onClipShared={()=>setSharingClip(null)}/></main>
}
