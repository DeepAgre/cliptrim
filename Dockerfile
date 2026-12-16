FROM node:24-bookworm-slim AS frontend
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
ARG VITE_API_URL=
ENV VITE_API_URL=${VITE_API_URL}
RUN npm run build

FROM python:3.11-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates libstdc++6 && rm -rf /var/lib/apt/lists/*
# yt-dlp uses the bundled EJS scripts with Node for video extraction.
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt && node --version && ffprobe -version
COPY backend/app ./app
COPY --from=frontend /web/dist ./static
ENV STORAGE_DIR=/tmp/cliptrim MAX_WORKERS=1 JOB_TTL_SECONDS=900 PYTHONDONTWRITEBYTECODE=1
RUN useradd --create-home --uid 10001 cliptrim
USER cliptrim
EXPOSE 8000
# Keep temporary rooms and jobs in one process. Access logs would expose download tickets.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --no-access-log"]
