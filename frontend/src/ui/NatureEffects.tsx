import { useEffect, useRef } from 'react'

type FallingPetal = {
  x: number
  y: number
  vx: number
  vy: number
  angle: number
  spin: number
  radius: number
  age: number
  life: number
}

type Ripple = { x: number; y: number; age: number; life: number; strength: number }

// The photograph stays sharp; only the nearby branches, loose petals, and water react.
export default function NatureEffects() {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const stage = canvas?.parentElement
    const context = canvas?.getContext('2d')
    if (!canvas || !stage || !context) return

    const finePointer = matchMedia('(hover: hover) and (pointer: fine)')
    const petals: FallingPetal[] = []
    const ripples: Ripple[] = []
    let width = 0, height = 0, frame = 0, previousFrame = 0, inView = false
    let previousX = 0, previousY = 0, previousMove = 0, previousRipple = 0, previousBurst = 0
    let targetSway = 0, sway = 0

    const resize = () => {
      const box = stage.getBoundingClientRect()
      width = box.width
      height = box.height
      const ratio = Math.min(devicePixelRatio || 1, 1.5)
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    const addRipple = (x: number, y: number, strength = 1) => {
      ripples.push({ x, y, age: 0, life: 1.3, strength })
      if (ripples.length > 24) ripples.shift()
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!finePointer.matches) return
      const box = stage.getBoundingClientRect()
      const x = event.clientX - box.left
      const y = event.clientY - box.top
      if (x < 0 || x > box.width || y < 0 || y > box.height) {
        targetSway = 0
        previousMove = 0
        return
      }

      const now = performance.now()
      const speed = previousMove ? Math.hypot(x - previousX, y - previousY) / Math.max(1, now - previousMove) : 0
      const dx = x - previousX
      previousX = x
      previousY = y
      previousMove = now

      const inCanopy = x < box.width * .56 && y < box.height * .51
      const inShoreTree = x < box.width * .25 && y < box.height * .68
      const inRightCanopy = x > box.width * .76 && y < box.height * .43
      if (inCanopy || inShoreTree || inRightCanopy) {
        targetSway = Math.max(-1, Math.min(1, dx / 26))
        if (speed > .28 && now - previousBurst > 55) {
          const count = Math.min(14, Math.max(4, Math.round(speed * 5)))
          for (let i = 0; i < count; i++) {
            petals.push({
              x: x + (Math.random() - .5) * 95,
              y: y + (Math.random() - .5) * 55,
              vx: (Math.random() - .2) * 85 + dx * 1.6,
              vy: -20 - Math.random() * 55,
              angle: Math.random() * Math.PI * 2,
              spin: (Math.random() - .5) * 5,
              radius: 3 + Math.random() * 5,
              age: 0,
              life: 2.1 + Math.random() * 1.4,
            })
          }
          if (petals.length > 160) petals.splice(0, petals.length - 160)
          previousBurst = now
        }
      } else {
        targetSway = 0
      }

      // The lower part of the photograph is the lake. Ripples follow the pointer.
      if (y > box.height * .68 && now - previousRipple > 85) {
        addRipple(x, y, Math.min(1.4, .6 + speed))
        previousRipple = now
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      const box = stage.getBoundingClientRect()
      const x = event.clientX - box.left
      const y = event.clientY - box.top
      if (x >= 0 && x <= box.width && y > box.height * .68 && y < box.height) {
        addRipple(x, y, 1.8)
      }
    }

    const draw = (now: number) => {
      if (!inView || document.hidden) { frame = 0; return }
      frame = requestAnimationFrame(draw)
      const dt = Math.min((now - (previousFrame || now)) / 1000, .05)
      previousFrame = now
      context.clearRect(0, 0, width, height)

      sway += (targetSway - sway) * Math.min(1, dt * 8)
      targetSway *= Math.max(0, 1 - dt * 2.5)
      stage.style.setProperty('--tree-sway', sway.toFixed(3))

      for (let i = ripples.length - 1; i >= 0; i--) {
        const ripple = ripples[i]
        ripple.age += dt
        if (ripple.age >= ripple.life) { ripples.splice(i, 1); continue }
        const t = ripple.age / ripple.life
        const radius = 8 + t * 112 * ripple.strength
        const alpha = (1 - t) * .48
        context.beginPath()
        context.ellipse(ripple.x, ripple.y, radius, radius * .17, 0, 0, Math.PI * 2)
        context.strokeStyle = `rgba(255,239,249,${alpha})`
        context.lineWidth = 1.6 - t * .7
        context.stroke()
        context.beginPath()
        context.ellipse(ripple.x, ripple.y, radius * .62, radius * .11, 0, 0, Math.PI * 2)
        context.strokeStyle = `rgba(255,205,230,${alpha * .65})`
        context.stroke()
      }

      for (let i = petals.length - 1; i >= 0; i--) {
        const petal = petals[i]
        petal.age += dt
        if (petal.age >= petal.life || petal.y > height + 20) { petals.splice(i, 1); continue }
        petal.x += petal.vx * dt + Math.sin(petal.age * 4 + petal.angle) * dt * 10
        petal.y += petal.vy * dt
        petal.vy += 62 * dt
        petal.angle += petal.spin * dt
        const fade = Math.min(1, petal.age * 5) * Math.min(1, (petal.life - petal.age) * 2)
        context.save()
        context.translate(petal.x, petal.y)
        context.rotate(petal.angle)
        context.scale(.5 + Math.abs(Math.cos(petal.angle)) * .5, 1)
        context.fillStyle = `rgba(255,219,234,${fade * .86})`
        context.beginPath()
        context.moveTo(0, -petal.radius)
        context.bezierCurveTo(petal.radius, -petal.radius, petal.radius, petal.radius * .45, 0, petal.radius)
        context.bezierCurveTo(-petal.radius, petal.radius * .45, -petal.radius, -petal.radius, 0, -petal.radius)
        context.fill()
        context.restore()
      }
    }

    const start = () => {
      if (inView && !document.hidden && !frame) {
        previousFrame = 0
        frame = requestAnimationFrame(draw)
      }
    }
    const onVisibility = () => {
      cancelAnimationFrame(frame)
      frame = 0
      previousFrame = 0
      start()
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(stage)
    const viewObserver = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      if (inView) start()
      else {
        cancelAnimationFrame(frame)
        frame = 0
        targetSway = 0
        sway = 0
        stage.style.setProperty('--tree-sway', '0')
        context.clearRect(0, 0, width, height)
      }
    }, { rootMargin: '120px' })
    viewObserver.observe(stage)
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      viewObserver.disconnect()
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return <canvas ref={canvasRef} className="nature-canvas" aria-hidden="true" />
}
