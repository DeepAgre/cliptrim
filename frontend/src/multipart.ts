import { createMultipartUpload, uploadPart, completeMultipartUpload } from '@vercel/blob/client'

export type MultipartGrant = {clientToken:string; pathname:string}

// Slice on demand, keeping at most two parts in flight even for a 15 GB file.
export async function uploadParts({clientToken,pathname}:MultipartGrant, file:File,
                                  progress:(bytes:number)=>void, signal:AbortSignal){
  const partSize=32*1024**2
  const count=Math.ceil(file.size/partSize)
  const controller=new AbortController()
  const abort=()=>controller.abort()
  if(signal.aborted)throw new Error('Upload cancelled.')
  signal.addEventListener('abort',abort,{once:true})
  try{
    const options={access:'private' as const,token:clientToken,contentType:'application/octet-stream',abortSignal:controller.signal}
    const upload=await createMultipartUpload(pathname,options)
    const bytes=new Array<number>(count).fill(0)
    const parts=new Array<Awaited<ReturnType<typeof uploadPart>>>(count)
    let next=0, total=0
    async function worker(){
      while(next<count && !controller.signal.aborted){
        const index=next++
        const part=file.slice(index*partSize,(index+1)*partSize,'application/octet-stream')
        function report(loaded:number){
          const size=Math.max(bytes[index],Math.min(loaded,part.size))
          total+=size-bytes[index]
          bytes[index]=size
          if(!controller.signal.aborted)progress(total)
        }
        parts[index]=await uploadPart(pathname,part,{...options,...upload,partNumber:index+1,
          onUploadProgress:event=>report(event.loaded)})
        report(part.size)
      }
    }
    await Promise.all([worker(),worker()])
    if(signal.aborted)throw new Error('Upload cancelled.')
    await completeMultipartUpload(pathname,parts,{...options,...upload})
  }catch{
    controller.abort()
    throw new Error(signal.aborted?'Upload cancelled.':'Large file upload failed. Check your connection and try again.')
  }finally{
    signal.removeEventListener('abort',abort)
  }
}
