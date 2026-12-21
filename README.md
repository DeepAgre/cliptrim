# ClipTrim

ClipTrim is a small web app for making MP4 clips from public video links or videos selected from your device. It uses React, TypeScript, Vite, FastAPI, yt-dlp, and ffmpeg. yt-dlp provides extractors for many services, including YouTube, TikTok, Instagram, and Google Drive. After link lookup or local video selection, choose an available output resolution; the highest available resolution is selected by default. After a clip finishes, you can trim another section from the same source without starting over.

Link support depends on the source platform and the specific video: it must be public and expose a supported video stream. Private, login-only, DRM-protected, region-restricted, or temporarily unsupported links may fail. yt-dlp's supported sites change over time and do not guarantee every link will work.

Use ClipTrim only for personal use with content you have the right to download. Respect copyright law and YouTube's terms.

## Local development prerequisites

- Python 3.11+
- Node.js 20+
- ffmpeg available on `PATH`

## Run locally

In one terminal:

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env  # Windows PowerShell: Copy-Item .env.example .env
uvicorn app.main:app --reload --port 8000
```

In another terminal:

```bash
cd frontend
npm install
cp .env.example .env  # Windows PowerShell: Copy-Item .env.example .env
npm run dev
```

Open <http://localhost:5173>. The API is at <http://localhost:8000>; interactive API docs are at <http://localhost:8000/docs>. To use local video files, select **Local video** and choose an MP4, MOV, MKV, WebM, M4V, or AVI file up to 500 MB.

## File sharing

Receivers see the sender's current file, position in the batch, byte count and percentage. The progress bar measures the upload to the room. Each receiver starts their own download once the file is verified. A server-side copy of a trimmed clip shows a copying indicator. An explicit cancellation or failure replaces the progress bar with a message. If updates stop unexpectedly, the receiver sees a pause after 35 seconds and an interrupted transfer after two minutes.

The sender reports progress approximately every two seconds. Open receiver tabs refresh more frequently during uploads, send a heartbeat every 45 seconds while hidden and refresh when visible again. The hosted version uses a per-transfer cache for byte counts and saves milestones in the private room record. Only the sender can report progress. Publishing a file still requires verification in storage.

Open **File sharing** on the homepage to create a temporary room or join one with its eight-character code. The sender can select multiple files of any type; participants see new files automatically and can download independently. **Share clip to a room** appears after a trim completes and copies the finished MP4 directly into a room, without uploading it from the browser again.

Rooms last up to 24 hours by default and support 50 connected participants and 50 files. A file can be up to 15 GiB (16,106,127,360 bytes), with 15 GiB total per room. The Python server allows up to 30 GiB across rooms. Video trimming has its own 500 MiB input limit.

Each new room starts empty with a random eight-character code. Leaving, dismissing File sharing, navigating away or refreshing ends your visit. Access tokens live only in memory. The server records a room-specific hash of an anonymous browser ID so that the same browser profile cannot redeem the code twice. Someone using another browser or clearing site data can appear as a new visitor. Keep invite links private.

When the sender leaves, new joins stop. Connected recipients can still download existing files. The last exit closes the room. The sender can also use **End room** to revoke everyone's access immediately. A missed exit after a crash or power loss expires within three minutes of the last recorded heartbeat. A long browser suspension or connection loss can also end a visit.

For other devices to join, everyone must reach the same ClipTrim server through a network address or public deployment URL. A `localhost` or `127.0.0.1` invite only works on that device. The local FastAPI version keeps rooms and membership in memory. A restart resets those rooms. The server uses one backend worker. For multiple workers or durable sharing, use a shared room database and object storage.

| Variable | Default | Purpose |
| --- | ---: | --- |
| `SHARE_ROOM_TTL_SECONDS` | `86400` | Room lifetime |
| `SHARE_MAX_FILE_BYTES` | `16106127360` | Maximum size of one shared file |
| `SHARE_MAX_ROOM_BYTES` | `16106127360` | Total file capacity per room |
| `SHARE_MAX_TOTAL_BYTES` | `32212254720` | Aggregate sharing capacity |
| `SHARE_MAX_ROOMS` | `50` | Maximum active rooms |

## Docker

From the repository root, run:

```bash
docker compose up --build
```

Open <http://localhost:8080>. Docker Compose stores temporary job files in a named volume. Stop with `docker compose down` (add `-v` to remove the volume).

## Production on Vercel

The [public site](https://cliptrim-ashen.vercel.app) serves the Vite frontend and a Node function in Mumbai. The function handles requests at **/api/cliptrim**. It streams progress during encoding. Jobs run inside the HTTP request, so keep the tab open. Very long or high-resolution exports can exceed the 300-second function limit or temporary storage capacity. Some platforms require verification from hosted IP addresses. Use a local file in that case.

The browser uploads directly to a private Vercel Blob store with a time-limited grant for one file. Shared files over 32 MiB upload in 32 MiB parts, two at a time. ClipTrim validates the receipt and stored byte count before publication. Downloads require a live member's ticket. For multipart files, that check redirects to a signed storage URL valid for up to 30 seconds to start a download. Leaving cannot recall existing copies, stop a download already running, or immediately revoke a redirect that has already been issued.

Local trim inputs are removed after processing. Clip download links expire after 15 minutes. The last exit or **End room** revokes room access and requests deletion of the shared copies. Abandoned rooms are checked on access. Private objects have a one-day deletion policy as a fallback. Storage cleanup can occur later than access expiry.

Room metadata lives in private storage. Conditional updates guard simultaneous joins. The participant count reflects active sessions, including background tabs with a valid heartbeat. Function instances do not share rate counters. The [Hobby allowances](https://vercel.com/docs/vercel-blob/usage-and-pricing) include only 1 GB-month of Blob storage and 10 GB of monthly Blob downloads. A 15 GB upload or download can exhaust free usage. Use a storage plan with adequate capacity for reliable transfers at this size.

Run `node scripts/smoke_multipart.mjs https://cliptrim-ashen.vercel.app` from the repository root with Node 24 to check a synthetic two-part upload, download integrity and revocation. The test uses about 33 MiB of download quota.

### Publish an update

The project root in the CLI is the **frontend** directory. Vercel uses Node 24, the Vite preset, and the build command in **frontend/vercel.json**. The hosted build packages FFmpeg, FFprobe and a checksum-verified Linux yt-dlp executable. Keep the private store connected to Production. Never copy the Blob token to a browser environment variable or commit local Vercel files.

~~~bash
cd frontend
npm ci
npm run typecheck
npx vercel deploy --prod
cd ..
python scripts/smoke_vercel.py https://cliptrim-ashen.vercel.app
~~~

The smoke test needs the Python backend dependencies and FFmpeg tools installed. It uploads synthetic media and a 5 MiB binary, validates the downloaded MP4, compares two recipients' downloads, closes its test room and verifies link revocation. It also tests a CC0 video from MDN. The tests consume a small amount of storage and transfer quota.

The following Docker and FastAPI instructions apply to the optional self-hosted version.

## Docker hosting (Render)

The root `Dockerfile` and `render.yaml` configure a single free Render web service that serves the frontend and API together. Connect the private GitHub repository using **New > Blueprint** and review that the service uses the **Free** plan. Use one instance and one Uvicorn process so all clients see the same rooms. Leave `VITE_API_URL` empty. The production image includes FFmpeg, Node, and yt-dlp. Keep personal environment files, uploads, and logs out of the repository.

Render's [free service](https://render.com/docs/free) can sleep after 15 minutes without requests and take about a minute to wake. Rooms, uploads and clips disappear when the service sleeps, restarts or redeploys. A completed clip has a 15-minute download window. Anyone with the room code can join. Only upload media you have permission to share. Check the monthly bandwidth and build allowances before sharing the link. A workspace with a payment method can incur overage charges.

### Verify a release

Run this from the project root with the backend dependencies, FFmpeg and ffprobe installed. Substitute the deployed origin. The optional public URL should point to a video of at least three seconds that you have permission to trim.

```bash
python scripts/smoke_deployment.py https://YOUR-SERVICE.onrender.com --video-url https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4
```

The script checks the production page and API, trims a generated MP4 with audio, checks the duration and resolution, and shares the clip plus a 5 MiB file with two receivers. It compares their downloads byte for byte, closes the room, verifies the old link stopped working and tests the supplied public video. Generated trim jobs expire automatically. Some platforms limit access from hosting providers or require sign-in. Local uploads still work independently.

## Configuration

Backend settings are loaded from environment variables or `backend/.env` (see `backend/.env.example`).

| Variable | Default | Purpose |
|---|---:|---|
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated allowed frontend origins |
| `MAX_CLIP_SECONDS` | `1800` | Maximum clip length |
| `MAX_SOURCE_DURATION` | `14400` | Maximum source duration in seconds |
| `MAX_HEIGHT` | unset | Optional cap on the offered source resolutions; unset offers all available qualities |
| `MAX_WORKERS` | `2` | Concurrent trim jobs |
| `JOB_TTL_SECONDS` | `1800` | Job and output retention |
| `DOWNLOAD_TIMEOUT_SECONDS` | `300` | Socket and ffmpeg operation timeout |
| `STORAGE_DIR` | `/tmp/cliptrim` | Temporary job directory |
| `RATE_LIMIT_PER_MINUTE` | `10` | Trim requests per client IP per minute |
| `MAX_UPLOAD_BYTES` | `524288000` | Maximum local video upload size (500 MiB) |

The frontend sends API requests to the same origin by default. During local development, Vite forwards `/api` requests to the backend on port 8000. Set `VITE_API_URL` only when using a separately hosted API; see `frontend/.env.example`.

## API

- `GET /api/health` — liveness response.
- `POST /api/info` with `{"url":"https://youtu.be/..."}` — video title, thumbnail, duration, and ID.
- `POST /api/trim` with `{"url":"...","start":"00:00:05","end":"00:00:15"}` — validates and queues work; returns `job_id`.
- `POST /api/local/trim` — accepts a multipart video upload with `start`, `end`, and `quality`; validates and queues work; returns `job_id`.
- `GET /api/jobs/{job_id}` — queued, downloading, processing, done, or error status and progress.
- `GET /api/download/{job_id}` — downloads the finished MP4.

Times use `HH:MM:SS`. Playlist URLs, live streams, out-of-range times, and unsupported sources are rejected with an explanatory response.

## Tests and build

```bash
cd backend && pytest
cd frontend && npm run typecheck && npm run build
```

To update yt-dlp, run `backend/upgrade-ytdlp.ps1` on Windows, or `python -m pip install --upgrade yt-dlp` in the backend environment. YouTube changes can make older yt-dlp versions stop working; keep it current.

## Troubleshooting

- **ffmpeg not found:** install ffmpeg and ensure `ffmpeg -version` works in the same environment that runs FastAPI. The backend Docker image includes ffmpeg.
- **Video link extraction fails:** update yt-dlp using the command above and retry. Video platforms frequently change how their pages expose media. Some links require sign-in or cannot be extracted.
- **403 or unavailable video:** the video may be private, age-restricted, region-limited, or temporarily blocked. ClipTrim does not bypass access controls; try a public video you can access.
- **Browser cannot reach the API:** confirm the backend is running and that `VITE_API_URL` points to its reachable address. For another frontend origin, add it to `CORS_ORIGINS`.

## FastAPI implementation notes

Jobs live in a thread-safe in-memory store and run in a bounded thread pool. The backend uses yt-dlp to resolve supported public source links and their available formats, then asks ffmpeg to seek and process only the chosen time range while reporting its real media-time progress. If direct range streaming fails, it falls back to a yt-dlp download followed by an ffmpeg cut. Files and job records expire after the configured TTL. The in-memory job store is intended for a single backend process.
