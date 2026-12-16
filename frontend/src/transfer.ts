export type TransferPosition = { index: number; count: number }
export type IncomingTransfer = TransferPosition & {
  id: string
  name: string
  size: number
  loaded: number
  updated_at: number
  state: 'uploading'|'copying'|'stalled'|'interrupted'|'failed'|'cancelled'
}

type TransferSteps = {
  send: (progress:(bytes:number)=>void)=>Promise<{file_id:string}>
  report: (value:{loaded:number}|{cancelled:boolean})=>Promise<unknown>
}

// Keep at most one progress request in flight. Losing a progress update must
// never interrupt the upload or publish an incomplete file.
export async function trackTransfer(file:File, signal:AbortSignal, onProgress:(percent:number)=>void,
                                    {send, report}:TransferSteps){
  let loaded=0, sent=0, reporting=false
  async function flush(){
    if(reporting || loaded<=sent || signal.aborted)return
    const bytes=loaded
    reporting=true
    try { await report({loaded:bytes});sent=bytes }
    catch { /* Retry the latest byte count on the next tick. */ }
    finally { reporting=false }
  }
  const timer=setInterval(flush,2200)
  try {
    if(signal.aborted)throw new Error('Upload cancelled.')
    return await send(bytes=>{
      loaded=Math.max(loaded,Math.min(file.size,bytes))
      onProgress(Math.floor(100*loaded/file.size))
      if(loaded===file.size && file.size>=1024*1024)void flush()
    })
  } catch(error){
    await report({cancelled:signal.aborted}).catch(()=>{})
    throw error
  } finally { clearInterval(timer) }
}
