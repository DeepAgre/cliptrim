import { createHash } from 'node:crypto'
import { copyFile, mkdir, writeFile, chmod } from 'node:fs/promises'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import ffprobe from '@ffprobe-installer/ffprobe'

if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('Connect the production private Blob store.')
const arm = process.arch === 'arm64'
const name = arm ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux'
const checksum = arm
  ? '08f4e51c5b8ed97db1a9ee4b0a30d4865472223f8ebb8684dc343f726e2cac31'
  : 'babeaad74de6d6457ea026b3934fff8de57e0d65a353d93895957af07c427046'
const result = await fetch('https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/' + name)
if (!result.ok) throw new Error('Media tool download failed: ' + result.status)
const data = Buffer.from(await result.arrayBuffer())
if (createHash('sha256').update(data).digest('hex') !== checksum) throw new Error('Media tool checksum mismatch')
await mkdir('runtime-bin', {recursive:true})
await copyFile(ffmpeg.path, 'runtime-bin/ffmpeg')
await copyFile(ffprobe.path, 'runtime-bin/ffprobe')
await writeFile('runtime-bin/yt-dlp', data)
for (const exe of ['yt-dlp','ffmpeg','ffprobe']) await chmod('runtime-bin/' + exe, 0o755)
