// A static Vercel build needs the public API origin, unlike the single Docker image.
const value = process.env.VITE_API_URL?.trim()
const api = value ? new URL(value) : null
if (!api || api.protocol !== 'https:' || !api.hostname.includes('.') ||
    value.replace(/\/+$/, '') !== api.origin || /^(localhost|127\.|0\.)/.test(api.hostname)) {
  throw new Error('Set VITE_API_URL to the HTTPS origin of the running ClipTrim API.')
}
const origin = process.env.VERCEL_PROJECT_PRODUCTION_URL
const headers = origin ? { Origin: 'https://' + origin } : {}
const response = await fetch(api.origin + '/api/health', { headers, signal: AbortSignal.timeout(90000) })
if (!response.ok || (await response.json()).status !== 'ok') {
  throw new Error('ClipTrim health check failed. Check the running API before publishing.')
}
if (origin && response.headers.get('access-control-allow-origin') !== headers.Origin) {
  throw new Error('Add ' + headers.Origin + ' to CORS_ORIGINS on the ClipTrim backend before publishing.')
}
