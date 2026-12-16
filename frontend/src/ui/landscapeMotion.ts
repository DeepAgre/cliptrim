import { insidePolygon, pond, treeRegions } from './landscapeRegions'

type Wave = { x: number; y: number; age: number; strength: number }

export function createLandscapeMotion(element: HTMLElement) {
 const canvas = element.querySelector<HTMLCanvasElement>('.pond-surface')!
 const context = canvas.getContext('2d')
 const snapshot = document.createElement('canvas')
 const snapshotContext = snapshot.getContext('2d')!
 const image = new Image()
 const trees = treeRegions.map(region => ({ ...region, element: element.querySelector<HTMLElement>(`[data-tree="${region.name}"]`)!, sway: 0, velocity: 0, impulse: 0 }))
 const waves: Wave[] = []
 let width = 0, height = 0, ratio = 1, artX = 0, artY = 0, artWidth = 1, artHeight = 1, waterTop = 0
 let ready = false, disposed = false, pondPath = new Path2D()

 const project = (x: number, y: number): [number, number] => [artX + x * artWidth, artY + y * artHeight]
 const drift = () => parseFloat(element.style.getPropertyValue('--camera-drift')) || 0
 const local = (x: number, y: number): [number, number] => [x + 18, y + 18 - drift()]
 const uv = (x: number, y: number): [number, number] => { const p = local(x, y); return [(p[0] - artX) / artWidth, (p[1] - artY) / artHeight] }

 const resize = () => {
  width = element.clientWidth; height = element.clientHeight
  const imageWidth = image.naturalWidth || 1672, imageHeight = image.naturalHeight || 941
  const scale = Math.max(width / imageWidth, height / imageHeight)
  artWidth = imageWidth * scale; artHeight = imageHeight * scale
  artX = (width - artWidth) / 2; artY = (height - artHeight) / 2
  ratio = Math.min(devicePixelRatio || 1, 1, 1400 / width)
  canvas.width = snapshot.width = Math.ceil(width * ratio)
  canvas.height = snapshot.height = Math.ceil(height * ratio)
  context?.setTransform(ratio, 0, 0, ratio, 0, 0)
  snapshotContext.setTransform(ratio, 0, 0, ratio, 0, 0)
  pondPath = new Path2D()
  pond.forEach(([x, y], i) => { const p = project(x, y); if (i) pondPath.lineTo(...p); else pondPath.moveTo(...p) })
  pondPath.closePath()
  waterTop = Math.max(0, project(0, .735)[1])
  waves.length = 0

  for (const tree of trees) {
   const xs = tree.points.map(p => p[0]), ys = tree.points.map(p => p[1])
   const minX = Math.min(...xs), minY = Math.min(...ys), maxX = Math.max(...xs), maxY = Math.max(...ys)
   const left = artX + minX * artWidth, top = artY + minY * artHeight
   const treeWidth = (maxX - minX) * artWidth, treeHeight = (maxY - minY) * artHeight
   const path = tree.points.map(([x, y], i) => `${i ? 'L' : 'M'}${x * 1000},${y * 563}`).join(' ') + 'Z'
   const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX * 1000} ${minY * 563} ${(maxX - minX) * 1000} ${(maxY - minY) * 563}"><defs><filter id="s"><feGaussianBlur stdDeviation="1.2"/></filter></defs><path d="${path}" fill="white" filter="url(#s)"/></svg>`
   Object.assign(tree.element.style, {
    left: `${left}px`, top: `${top}px`, width: `${treeWidth}px`, height: `${treeHeight}px`,
    backgroundSize: `${width}px ${height}px, ${artWidth}px ${artHeight}px`,
    backgroundPosition: `${-left}px ${-top}px, ${artX - left}px ${artY - top}px`,
    maskImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
   })
  }

  if (!image.complete || !image.naturalWidth) return
  snapshotContext.clearRect(0, 0, width, height)
  snapshotContext.drawImage(image, artX, artY, artWidth, artHeight)
  const shade = snapshotContext.createLinearGradient(0, 0, 0, height)
  shade.addColorStop(0, '#25172d42'); shade.addColorStop(.58, '#21152eb3'); shade.addColorStop(1, '#211329ed')
  snapshotContext.fillStyle = shade; snapshotContext.fillRect(0, 0, width, height)
  ready = true
 }

 const hitTree = (x: number, y: number) => {
  const p = uv(x, y)
  return trees.findIndex(tree => insidePolygon(...p, tree.points))
 }
 const inWater = (x: number, y: number) => insidePolygon(...uv(x, y), pond)
 const shake = (index: number, amount: number) => {
  if (index < 0) return
  const tree = trees[index]
  tree.impulse = Math.max(-90, Math.min(90, tree.impulse + amount))
 }
 const ripple = (x: number, y: number, strength = 1) => {
  if (!inWater(x, y)) return
  const p = local(x, y)
  waves.push({ x: p[0], y: p[1], age: 0, strength })
  if (waves.length > 8) waves.shift()
 }

 const render = (dt: number, elapsed: number) => {
  for (const tree of trees) {
   tree.velocity += (tree.impulse - tree.sway * 24 - tree.velocity * 5) * dt
   tree.impulse *= Math.exp(-dt * 12)
   tree.sway += tree.velocity * dt
   if (Math.abs(tree.sway) + Math.abs(tree.velocity) > .0008) tree.element.style.setProperty('--branch-sway', (tree.sway * tree.power).toFixed(4))
  }
  if (!context || !ready || waterTop >= height) return
  context.clearRect(0, Math.floor(waterTop), width, height)
  context.save(); context.clip(pondPath)
  // Reuse a shaded snapshot. Narrow strips bend the actual reflections, not the page.
  const strip = 4
  for (let row = Math.floor(waterTop); row < height; row += strip) {
   const depth = (row - waterTop) / Math.max(1, height - waterTop)
   const dx = Math.sin(row * .065 + elapsed * .75) * (.25 + depth * .65)
   const dy = Math.sin(row * .1 - elapsed * .55) * depth * .45
   const sourceY = Math.max(0, Math.min(snapshot.height - strip * ratio, (row + dy) * ratio))
   context.drawImage(snapshot, 0, sourceY, snapshot.width, strip * ratio, dx, row, width, strip)
  }
  // Local refraction adds a second, moving wave under the pointer.
  for (const wave of waves.slice(-3)) {
   const radius = 20 + wave.age * 64
   context.save(); context.beginPath(); context.ellipse(wave.x, wave.y, radius, radius * .27, 0, 0, Math.PI * 2); context.clip()
   for (let row = wave.y - radius * .28; row < wave.y + radius * .28; row += 4) {
    const falloff = Math.max(0, 1 - Math.abs(row - wave.y) / (radius * .28)) * Math.max(0, 1 - wave.age / 2.8)
    const bend = Math.sin((row - wave.y) * .24 - wave.age * 9) * falloff * wave.strength * 2
    const left = Math.max(0, wave.x - radius), right = Math.min(width, wave.x + radius)
    const sourceX = Math.max(0, Math.min(snapshot.width - (right - left) * ratio, (left + bend) * ratio))
    const sourceY = Math.max(0, Math.min(snapshot.height - 4 * ratio, (row + bend * .4) * ratio))
    context.globalAlpha = falloff * .7
    context.drawImage(snapshot, sourceX, sourceY, (right - left) * ratio, 4 * ratio, left, row, right - left, 4)
   }
   context.restore()
  }
  context.globalAlpha = 1
  for (let i = waves.length - 1; i >= 0; i--) {
   const wave = waves[i]; wave.age += dt
   if (wave.age > 2.8) { waves.splice(i, 1); continue }
   const perspective = .16 + Math.min(.17, (wave.y - waterTop) / Math.max(1, height - waterTop) * .17)
   for (let ring = 0; ring < 3; ring++) {
    const age = wave.age - ring * .19
    if (age < 0) continue
    const radius = 5 + age * (52 + wave.strength * 18), alpha = Math.pow(1 - age / 2.8, 2) * .32
    context.beginPath(); context.ellipse(wave.x, wave.y + 1, radius, radius * perspective, 0, 0, Math.PI * 2)
    context.strokeStyle = `rgba(29,15,39,${alpha * .6})`; context.lineWidth = 2; context.stroke()
    context.beginPath(); context.ellipse(wave.x, wave.y, radius, radius * perspective, 0, 0, Math.PI * 2)
    context.strokeStyle = `rgba(255,224,239,${alpha})`; context.lineWidth = .9; context.stroke()
    context.beginPath(); context.ellipse(wave.x, wave.y, radius, radius * perspective, 0, Math.PI * .1, Math.PI * .55)
    context.strokeStyle = `rgba(255,238,246,${alpha * .75})`; context.lineWidth = 1.3; context.stroke()
   }
  }
  context.restore()
 }
 image.onload = () => { if (!disposed) resize() }
 image.src = '/images/sakura-fuji.webp'
 resize()
 return { resize, hitTree, inWater, shake, ripple, render, dispose: () => { disposed = true; image.onload = null } }
}
