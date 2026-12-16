import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRight, Check, Copy, File, FileText, Image, LoaderCircle, Share2, Upload, Users, Video, X } from 'lucide-react'
import { ApiError, sharingApi, type RoomConnection, type RoomSession, type RoomStatus } from '../api'
import '../sharing.css'

export type ShareableClip = { id: string; name: string }
const storageKey = 'cliptrim-sharing-session'
const message = (error: unknown) => error instanceof Error ? error.message : 'Please try again.'
function sizeLabel(bytes: number) {
 if (bytes < 1024) return `${bytes} B`
 if (bytes < 1024*1024) return `${(bytes/1024).toFixed(1)} KB`
 return `${(bytes/(1024*1024)).toFixed(1)} MB`
}
function restoreSession(): RoomSession | null {
 try {
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
  const incoming = new URLSearchParams(location.search).get('room')?.toUpperCase()
  return saved && /^[A-Z2-9]{8}$/.test(saved.code) && typeof saved.token==='string' && ['sender','receiver'].includes(saved.role) && (!incoming || incoming===saved.code) ? saved : null
 } catch { return null }
}
function FileIcon({name}:{name:string}) {
 const ext=name.split('.').pop()?.toLowerCase() || ''
 if(['jpg','jpeg','png','gif','webp','heic','svg'].includes(ext)) return <Image size={21}/>
 if(['mp4','mov','webm','mkv','avi'].includes(ext)) return <Video size={21}/>
 if(['pdf','doc','docx','txt','rtf','odt'].includes(ext)) return <FileText size={21}/>
 return <File size={21}/>
}

export default function FileSharing({open,onClose,clip,onClipShared}:{open:boolean;onClose:()=>void;clip:ShareableClip|null;onClipShared:()=>void}) {
 const dialogRef=useRef<HTMLDialogElement>(null)
 const inputRef=useRef<HTMLInputElement>(null)
 const abortRef=useRef<AbortController|null>(null)
 const [session,setSession]=useState<RoomSession|null>(restoreSession)
 const [room,setRoom]=useState<RoomStatus|null>(null)
 const [code,setCode]=useState(()=>new URLSearchParams(location.search).get('room')?.toUpperCase() || '')
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[confirmEnd,setConfirmEnd]=useState(false)
 const [upload,setUpload]=useState<{name:string;index:number;count:number;percent:number}|null>(null)
 const [downloading,setDownloading]=useState(''),[dragging,setDragging]=useState(false)
 const [copyText,setCopyText]=useState<string|null>(null)
 const sender=session?.role==='sender'
 const locked=!!busy||!!upload

 function remember(value: RoomSession|null) {
  setSession(value)
  try { if(value) sessionStorage.setItem(storageKey,JSON.stringify(value)); else sessionStorage.removeItem(storageKey) } catch { /* memory still works */ }
 }
 function connect(value: RoomConnection) { remember({code:value.code,token:value.token,role:value.role}); setRoom(value); setError(''); setNotice(''); setConfirmEnd(false) }
 async function refresh(value:RoomSession) { const state=await sharingApi.status(value); setRoom(state); return state }

 useEffect(()=>{
  const dialog=dialogRef.current
  if(open && dialog && !dialog.open) dialog.showModal()
  else if(!open && dialog?.open) dialog.close()
 },[open])
 useEffect(()=>{
  if(!session||(!open&&!upload)) return
  let active=true, timer:ReturnType<typeof setTimeout>
  const poll=async()=>{
   try {
    if(!document.hidden) {
     const state=await sharingApi.status(session)
     if(active) setRoom(state)
    }
   } catch(e) {
    if(active) {
     setError(message(e))
     if(e instanceof ApiError && (e.status===404||e.status===403)) { remember(null); setRoom(null); return }
    }
   }
   if(active) timer=setTimeout(poll,2500)
  }
  void poll()
  return()=>{active=false;clearTimeout(timer)}
 },[session,open,!!upload])
 useEffect(()=>()=>abortRef.current?.abort(),[])

 async function create() {
  setBusy('create');setError('')
  try {
   const created=await sharingApi.create();connect(created)
   if(clip) {
    await sharingApi.clip(created,clip.id)
    onClipShared();setNotice('Your trimmed clip is available to everyone in the room.')
    await refresh(created)
   }
  } catch(e) { setError(message(e)) } finally { setBusy('') }
 }
 async function join(e:React.FormEvent) {
  e.preventDefault();setBusy('join');setError('')
  try { connect(await sharingApi.join(code.replace(/[\s-]/g,'').toUpperCase())) }
  catch(e) { setError(message(e)) } finally { setBusy('') }
 }
 async function sendClip() {
  if(!session||!clip)return
  setBusy('clip');setError('')
  try { await sharingApi.clip(session,clip.id);onClipShared();setNotice('Clip shared with the room.');await refresh(session) }
  catch(e) { setError(message(e)) } finally { setBusy('') }
 }
 async function sendFiles(files:File[]) {
  if(!session||!room||!sender||locked||!files.length)return
  if(files.some(file=>file.size>room.max_file_bytes)) { setError(`Each file can be up to ${sizeLabel(room.max_file_bytes)}.`);return }
  if(files.reduce((total,file)=>total+file.size,room.used_bytes)>room.max_room_bytes) { setError('These files exceed this room’s storage limit. Select fewer files.');return }
  if(room.files.length+files.length>50) { setError('A room can contain up to 50 files. Select fewer files.');return }
  setError('');setNotice('')
  const controller=new AbortController();abortRef.current=controller
  let sent=0
  try {
   for(let i=0;i<files.length;i++) {
    setUpload({name:files[i].name,index:i+1,count:files.length,percent:0})
    await sharingApi.upload(session,files[i],percent=>setUpload({name:files[i].name,index:i+1,count:files.length,percent}),controller.signal)
    sent++;await refresh(session)
   }
   setNotice(`${sent} ${sent===1?'file is':'files are'} available to everyone in the room.`)
  } catch(e) { setError(`${sent?`${sent} of ${files.length} files uploaded. `:''}${message(e)}`) }
  finally { setUpload(null);abortRef.current=null }
 }
 async function download(fileId:string) {
  if(!session)return
  setDownloading(fileId);setError('')
  try { const ticket=await sharingApi.ticket(session,fileId);window.location.assign(sharingApi.downloadUrl(ticket.download_url)) }
  catch(e) { setError(message(e)) } finally { setDownloading('') }
 }
 async function copy(value:string,label:string) {
  try { await navigator.clipboard.writeText(value);setNotice(`${label} copied.`);setCopyText(null) }
  catch { setCopyText(value);setNotice(`Select and copy the ${label.toLowerCase()} below.`) }
 }
 async function leave(end=false) {
  if(!session)return
  setBusy('leave');setError('')
  try { if(end) await sharingApi.close(session); else await sharingApi.leave(session);remember(null);setRoom(null);setConfirmEnd(false);setNotice(end?'Room closed and files removed.':'You left the room.') }
  catch(e) { setError(message(e)) } finally { setBusy('') }
 }
 const expires=room?new Date(room.expires_at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):''
 const shareLink=room?`${location.origin}${location.pathname}?room=${room.code}`:''
 const localAddress=['localhost','127.0.0.1','[::1]'].includes(location.hostname)
 return <dialog ref={dialogRef} className="sharing-dialog" aria-labelledby="sharing-title" onCancel={e=>{e.preventDefault();onClose()}} onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
  <div className="sharing-content"><header className="sharing-header"><span className="sharing-heading-icon"><Share2 size={23}/></span><div><span className="sharing-eyebrow">CLIPTRIM TRANSFER</span><h2 id="sharing-title">File sharing</h2></div><button className="sharing-icon-button" aria-label="Close file sharing" onClick={onClose}><X size={20}/></button></header>
  <p className="sharing-intro">Send files to multiple people through a temporary room. Share the code or link so everyone can download.</p>
  {error&&<div className="sharing-error" role="alert">{error}<button onClick={()=>setError('')} aria-label="Dismiss sharing error"><X size={15}/></button></div>}
  {notice&&<p className="sharing-notice" role="status"><Check size={15}/>{notice}</p>}
  {!session?<div className="sharing-start"><section className="sharing-option"><div className="sharing-option-icon"><Upload size={22}/></div><h3>Send files</h3><p>Create a room and upload photos, videos, PDFs, documents, archives or other files.</p>{clip&&<div className="sharing-pending"><Video size={18}/><span>Your clip is ready to share: <b>{clip.name}</b></span></div>}<button className="sharing-primary" onClick={create} disabled={locked}>{busy==='create'?<LoaderCircle className="spin" size={17}/>:<Share2 size={17}/>} {clip?'Create room & share clip':'Create a room'}</button><small>Up to 500 MB per file. Rooms last up to one hour and close if the server sleeps or restarts.</small></section><form className="sharing-option" onSubmit={join}><div className="sharing-option-icon"><Users size={22}/></div><h3>Receive files</h3><p>Enter the sender’s eight-character room code. New files appear automatically after you join.</p><label htmlFor="sharing-code">ROOM CODE</label><input id="sharing-code" className="sharing-code-input" value={code} maxLength={12} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD 2345" onChange={e=>setCode(e.target.value.replace(/[^a-zA-Z2-9]/g,'').toUpperCase().slice(0,8))}/><button className="sharing-secondary" type="submit" disabled={locked||code.replace(/[\s-]/g,'').length!==8}>{busy==='join'?<LoaderCircle className="spin" size={17}/>:<ArrowRight size={17}/>} Join room</button></form></div>:!room?<div className="sharing-loading"><LoaderCircle className="spin"/> Reconnecting to your room…</div>:<>
   <div className="sharing-room-bar"><div><span className="sharing-eyebrow">{sender?'YOUR ROOM CODE':'CONNECTED TO ROOM'}</span><div className="sharing-room-code">{room.code.slice(0,4)} {room.code.slice(4)}<button className="sharing-icon-button" onClick={()=>copy(room.code,'Room code')} aria-label="Copy room code"><Copy size={17}/></button></div></div><div className="sharing-room-actions"><button className="sharing-secondary" onClick={()=>copy(shareLink,'Invite link')}><Copy size={15}/> Copy invite link</button><span><Users size={14}/> {room.online_count} connected · Expires {expires}</span></div></div>
   {localAddress&&<p className="sharing-network-note">For another device, open ClipTrim using its network or public address. A localhost invite link works only on this computer.</p>}
   {copyText&&<input className="sharing-copy-fallback" aria-label="Copy this room code or link" readOnly value={copyText} onFocus={e=>e.currentTarget.select()}/>}
   {sender?<>
    {clip&&<div className="sharing-clip-prompt"><Video size={21}/><div><b>Share your trimmed clip</b><span>{clip.name}</span></div><button className="sharing-primary" disabled={locked} onClick={sendClip}>{busy==='clip'?<LoaderCircle className="spin" size={16}/>:<Share2 size={16}/>} Send clip</button></div>}
    <div className={`sharing-dropzone ${dragging?'is-dragging':''}`} onDragOver={e=>{e.preventDefault();setDragging(true)}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);void sendFiles(Array.from(e.dataTransfer.files))}}><Upload size={24}/><b>Add files for everyone in the room</b><p>Drag files here or choose them from your device.</p><button className="sharing-secondary" disabled={locked} onClick={()=>inputRef.current?.click()}>Choose files</button><input ref={inputRef} type="file" multiple className="sr-only" aria-label="Choose files to share" disabled={locked} onChange={e=>{const input=e.currentTarget;void sendFiles(Array.from(input.files||[])).finally(()=>{input.value=''})}}/><small>{sizeLabel(room.max_file_bytes)} per file · {sizeLabel(room.used_bytes)} of {sizeLabel(room.max_room_bytes)} used</small></div>
   </>:<div className="sharing-receiver-note"><Users size={17}/><span>You’re receiving files. New uploads appear below automatically.</span></div>}
   {upload&&<div className="sharing-upload" role="status"><div><LoaderCircle className="spin" size={17}/><span>Uploading {upload.index} of {upload.count}: <b>{upload.name}</b></span><strong>{upload.percent}%</strong><button onClick={()=>abortRef.current?.abort()} aria-label="Cancel file upload"><X size={16}/></button></div><progress max={100} value={upload.percent}/></div>}
   <section className="sharing-files" aria-labelledby="shared-files-title"><div className="sharing-files-title"><h3 id="shared-files-title">Shared files <span>{room.files.length}</span></h3><span>{sender?'Available to every participant':'Choose a file to download'}</span></div>{room.files.length?<ul>{room.files.map(file=><li key={file.id}><span className="sharing-file-icon"><FileIcon name={file.name}/></span><div><b title={file.name}>{file.name}</b><small>{sizeLabel(file.size)}</small></div><button className="sharing-download" aria-label={`Download ${file.name}`} disabled={downloading===file.id} onClick={()=>download(file.id)}>{downloading===file.id?<LoaderCircle className="spin" size={17}/>:<ArrowDownToLine size={17}/>}<span>Download</span></button></li>)}</ul>:<div className="sharing-empty"><File size={25}/><p>{sender?'Files you upload will appear here.':'Waiting for the sender to add files…'}</p></div>}</section>
   <div className="sharing-room-footer"><p>Anyone with the code or invite link can join. Download before {expires}. Rooms can close earlier if the sender ends the room or the server restarts.</p>{sender?<button disabled={locked} onClick={()=>setConfirmEnd(true)}>End room</button>:<button disabled={locked} onClick={()=>leave()}>Leave room</button>}</div>
   {confirmEnd&&<div className="sharing-end-confirm"><p>End this room and remove its shared files? Participants will lose access.</p><button className="sharing-secondary" disabled={locked} onClick={()=>setConfirmEnd(false)}>Keep room</button><button className="sharing-danger" disabled={locked} onClick={()=>leave(true)}>End room & remove files</button></div>}
  </>}
  </div>
 </dialog>
}
