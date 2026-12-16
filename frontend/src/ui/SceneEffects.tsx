import { useContext, useEffect, useRef } from 'react'
import { MotionContext } from './MotionPreference'
import useScrollStory from './useScrollStory'
import { createLandscapeMotion } from './landscapeMotion'
import './scene.css'

type Petal = { x: number; y: number; vx: number; vy: number; angle: number; spin: number; size: number; depth: number; life?: number; trail?: boolean }
type Flow = { x: number; y: number; vx: number; vy: number; age: number; phase: number; size: number }

export default function SceneEffects() {
 const canvasRef = useRef<HTMLCanvasElement>(null)
 const { reduced } = useContext(MotionContext)
 useScrollStory(reduced)
 useEffect(() => {
  if (reduced) return
  const canvas = canvasRef.current
  const ctx = canvas?.getContext('2d', { alpha: true })
  if (!canvas || !ctx) return
  const landscape = document.querySelector<HTMLElement>('.site-landscape')
  const landscapeMotion = landscape ? createLandscapeMotion(landscape) : null
  const card = document.querySelector<HTMLElement>('.memory-card')
  const fine = matchMedia('(hover: hover) and (pointer: fine)')
  let width = innerWidth, height = innerHeight, frame = 0, last = 0, lastTilt = 0, elapsed = 0
  let x = -1000, y = -1000, lastMove = 0, burstAt = 0, rippleAt = 0, trailAt = 0, glowAt = 0
  let tiltX = 0, tiltY = 0, targetX = 0, targetY = 0
  const petals: Petal[] = [], flow: Flow[] = []
  const sprite = document.createElement('canvas')
  sprite.width = sprite.height = 64
  const paint = sprite.getContext('2d')!
  const glow = paint.createRadialGradient(32, 32, 0, 32, 32, 32)
  glow.addColorStop(0, '#fff0f965'); glow.addColorStop(.25, '#fbd4e933'); glow.addColorStop(.65, '#e8ceef12'); glow.addColorStop(1, '#ecd6ef00')
  paint.fillStyle = glow; paint.fillRect(0, 0, 64, 64)

  const seedPetal = (initial = false): Petal => ({
   x: Math.random() * width, y: initial ? Math.random() * height : -20,
   vx: 9 + Math.random() * 12, vy: 20 + Math.random() * 31,
   angle: Math.random() * 6.28, spin: (Math.random() - .5) * 1.3,
   size: 2.5 + Math.random() * 5, depth: .3 + Math.random() * .65,
  })
  const resize = () => {
   width = innerWidth; height = innerHeight
   // A capped canvas resolution keeps dense petals and the flow on a small pixel budget.
   const ratio = Math.min(devicePixelRatio || 1, 1.25, 1550 / width)
   canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio)
   ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
   petals.length = 0
   for (let i = 0; i < (width < 640 ? 55 : 110); i++) petals.push(seedPetal(true))
   landscapeMotion?.resize()
  }
  const move = (event: PointerEvent) => {
   if (!fine.matches) return
   const now = performance.now()
   const dx = lastMove && now - lastMove < 180 ? event.clientX - x : 0
   const dy = lastMove && now - lastMove < 180 ? event.clientY - y : 0
   const speed = Math.min(3, Math.hypot(dx, dy) / Math.max(8, now - lastMove))
   x = event.clientX; y = event.clientY
   const typing = event.target instanceof Element && !!event.target.closest('.workspace, .sakura-nav, .sharing-dialog')
   const distance = Math.hypot(dx, dy)
   if (!typing && distance > 2 && now - glowAt > 22) {
    // Velocity carries the ink forward; curl turns it into a soft ribbon rather than a cursor dot.
    for (let i = 0; i < 2; i++) flow.push({ x: x - dx * i / 2, y: y - dy * i / 2, vx: dx * 3, vy: dy * 3, age: 0, phase: Math.random() * 6.28, size: 25 + speed * 10 })
    if (flow.length > 70) flow.splice(0, flow.length - 70)
    glowAt = now
   }
   if (!typing && distance > 3 && now - trailAt > 36) {
    const count = Math.min(3, Math.max(1, Math.ceil(distance / 22)))
    for (let i = 0; i < count; i++) {
     const t = (i + .5) / count
     petals.push({ ...seedPetal(), x: x - dx * t + (Math.random() - .5) * 12, y: y - dy * t, vx: dx * .6 + (Math.random() - .5) * 20, vy: dy * .3 - 8, size: 2.5 + Math.random() * 2, life: 1.9 + Math.random() * .7, trail: true })
    }
    trailAt = now
   }
   const tree = landscapeMotion?.hitTree(x, y) ?? -1
   if (tree >= 0 && !typing) {
    landscapeMotion?.shake(tree, Math.max(-45, Math.min(45, dx + dy * .55)))
    if (speed > .12 && now - burstAt > 70) {
     for (let i = 0; i < 8; i++) petals.push({ ...seedPetal(), x: x + (Math.random() - .5) * 75, y: y + (Math.random() - .5) * 30, vx: dx * 2 + Math.random() * 35, vy: -15 + Math.random() * 25, life: 4 })
     burstAt = now
    }
   }
   if (!typing && distance > 2 && now - rippleAt > 130 && landscapeMotion?.inWater(x, y)) {
    landscapeMotion.ripple(x, y, .65 + speed * .35); rippleAt = now
   }
   if (petals.length > 190) petals.splice(width < 640 ? 55 : 110, petals.length - 190)
   lastMove = now
  }
  const press = (event: PointerEvent) => {
   if (event.target instanceof Element && event.target.closest('.workspace, .sharing-dialog, .gallery-scene, a, button, input, select')) return
   landscapeMotion?.ripple(event.clientX, event.clientY, 1.8)
  }
  const cardMove = (event: PointerEvent) => {
   if (!fine.matches || !card) return
   const box = card.getBoundingClientRect()
   targetY = ((event.clientX - box.left) / box.width - .5) * 14
   targetX = -((event.clientY - box.top) / box.height - .5) * 11
   card.style.setProperty('--glass-x', `${(event.clientX - box.left) / box.width * 100}%`)
   card.style.setProperty('--glass-y', `${(event.clientY - box.top) / box.height * 100}%`)
  }
  const cardLeave = () => { targetX = 0; targetY = 0 }
  const leave = () => { x = -1000; y = -1000; cardLeave() }

  const render = (now: number) => {
   frame = requestAnimationFrame(render)
   const tiltDelta = Math.min((now - (lastTilt || now - 16)) / 1000, .05)
   lastTilt = now
   const ease = 1 - Math.exp(-tiltDelta * 10)
   if (Math.abs(tiltX - targetX) + Math.abs(tiltY - targetY) > .01) {
    tiltX += (targetX - tiltX) * ease; tiltY += (targetY - tiltY) * ease
    card?.style.setProperty('--hover-x', `${tiltX.toFixed(3)}deg`)
    card?.style.setProperty('--hover-y', `${tiltY.toFixed(3)}deg`)
   }
   if (now - last < 30) return
   const dt = Math.min((now - (last || now - 33)) / 1000, .06)
   last = now; elapsed += dt
   ctx.clearRect(0, 0, width, height)

   landscapeMotion?.render(dt, elapsed)

   ctx.globalCompositeOperation = 'screen'
   for (let i = flow.length - 1; i >= 0; i--) {
    const p = flow[i]; p.age += dt
    if (p.age > 1.35) { flow.splice(i, 1); continue }
    const curl = Math.sin(p.y * .015 + elapsed * 1.5 + p.phase) * 28
    p.vx += (curl - p.vx * 1.9) * dt; p.vy += (Math.cos(p.x * .012 + p.phase) * 26 - p.vy * 1.9) * dt
    p.x += p.vx * dt; p.y += p.vy * dt
    const radius = p.size * (1 + p.age * .75)
    ctx.globalAlpha = (1 - p.age / 1.35) * .17
    ctx.drawImage(sprite, p.x - radius, p.y - radius, radius * 2, radius * 2)
   }
   ctx.globalCompositeOperation = 'source-over'
   for (let i = petals.length - 1; i >= 0; i--) {
    const p = petals[i]
    if (p.life !== undefined) { p.life -= dt; if (p.life <= 0) { petals.splice(i, 1); continue } p.vy += dt * 22 }
    p.x += (p.vx + Math.sin(elapsed * .7 + p.angle) * 15) * dt
    p.y += p.vy * dt; p.angle += p.spin * dt
    if (p.y > height + 20) { if (p.life !== undefined) { petals.splice(i, 1); continue } Object.assign(p, seedPetal()) }
    if (p.x > width + 20) p.x = -15
    const distance = Math.hypot(p.x - x, p.y - y)
    const repulse = distance < 95 ? (1 - distance / 95) * 12 : 0
    if (p.trail) {
     const glowSize = 15 + p.size * 2
     ctx.globalAlpha = Math.min(1, p.life ?? 1) * .16
     ctx.drawImage(sprite, p.x - glowSize, p.y - glowSize, glowSize * 2, glowSize * 2)
    }
    ctx.save(); ctx.translate(p.x + (p.x - x) / Math.max(1, distance) * repulse, p.y); ctx.rotate(p.angle)
    ctx.scale(.4 + Math.abs(Math.cos(p.angle)) * .65, 1)
    ctx.globalAlpha = (.4 + p.depth * .4) * (p.life === undefined ? 1 : Math.min(1, p.life))
    ctx.fillStyle = i % 3 ? '#ffd8e8' : '#f3a5c2'
    const r = p.size
    ctx.beginPath(); ctx.moveTo(0, -r); ctx.bezierCurveTo(r * 1.2, -r, r, r * .3, 0, r); ctx.bezierCurveTo(-r, r * .4, -r, -r * .5, 0, -r); ctx.fill(); ctx.restore()
   }
   ctx.globalAlpha = 1
  }
  const visibility = () => {
   cancelAnimationFrame(frame); last = 0; lastTilt = 0
   if (!document.hidden) frame = requestAnimationFrame(render)
  }
  resize(); visibility()
  window.addEventListener('resize', resize)
  window.addEventListener('pointermove', move, { passive: true })
  window.addEventListener('pointerdown', press, { passive: true })
  document.documentElement.addEventListener('pointerleave', leave)
  card?.addEventListener('pointermove', cardMove, { passive: true })
  card?.addEventListener('pointerleave', cardLeave)
  document.addEventListener('visibilitychange', visibility)
  const reveals = document.querySelectorAll<HTMLElement>('.portfolio-reveal')
  const observer = new IntersectionObserver(entries => entries.forEach(entry => { if (entry.isIntersecting) { entry.target.classList.add('is-visible'); observer.unobserve(entry.target) } }), { threshold: .05 })
  reveals.forEach(element => observer.observe(element))
  return () => {
   cancelAnimationFrame(frame); observer.disconnect(); landscapeMotion?.dispose()
   window.removeEventListener('resize', resize); window.removeEventListener('pointermove', move)
   window.removeEventListener('pointerdown', press)
   document.documentElement.removeEventListener('pointerleave', leave)
   card?.removeEventListener('pointermove', cardMove); card?.removeEventListener('pointerleave', cardLeave)
   document.removeEventListener('visibilitychange', visibility)
  }
 }, [reduced])
 return <><canvas ref={canvasRef} className="interactive-atmosphere" aria-hidden="true"/><a className="story-compass" href="#about" aria-label="Explore the developer profile and projects"><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="20"/><circle cx="24" cy="24" r="20"/><path d="M19 21l5 6 5-6"/></svg><span>TRIMMER</span></a></>
}
