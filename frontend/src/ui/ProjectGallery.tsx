import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { MotionContext } from './MotionPreference'
import { ArrowLeft, ArrowRight, ArrowUpRight, GalleryHorizontal, List, MoveHorizontal } from 'lucide-react'
import { projects, type Project } from './projects'
import '../gallery.css'

const count = projects.length
const wrap = (step: number) => ((step % count) + count) % count
const number = (index: number) => String(index + 1).padStart(2, '0')
const external = (project: Project) => project.href.startsWith('https:')
  ? { target: '_blank', rel: 'noreferrer' }
  : {}

function ProjectList() {
  return <div className="project-index">
    {projects.map((project, index) =>
      <a href={project.href} {...external(project)} key={project.name}>
        <img src={project.image} alt="" loading="lazy" />
        <div><small>{number(index)} / {project.category}</small>
          <h3>{project.name}</h3>
          <p>{project.description}</p>
          <small>{project.stack}</small>
        </div>
        <ArrowUpRight />
      </a>
    )}
  </div>
}

// An unbounded position in card units keeps the path continuous across the seam.
// Only the selected project is React state. The four cards move on the compositor.
function paintOrbit(deck: HTMLElement, position: number) {
  const items = deck.children
  for (let i = 0; i < items.length; i++) {
    const angle = (i - position) * Math.PI * 2 / count
    const side = Math.sin(angle)
    const depth = 1 - Math.cos(angle)
    const card = items[i] as HTMLElement
    const opacity = Math.min(1, Math.max(0, (2 - depth) * 1.55))
    card.style.transform = `translate3d(calc(${side.toFixed(4)} * var(--radius)), ${-depth * 12}%, ${-depth * 300}px) rotateY(${-side * 44}deg) rotateZ(${side * 4}deg)`
    card.style.opacity = String(opacity)
    card.style.pointerEvents = depth > 1.65 ? 'none' : 'auto'
    card.style.setProperty('--glint', `${125 - depth * 240}%`)
  }
}

function Carousel() {
  const { reduced } = useContext(MotionContext)
  const deck = useRef<HTMLDivElement>(null)
  const hoverBox = useRef<DOMRect>()
  const motion = useRef({ current: 0, target: 0, selected: 0, frame: 0, last: 0 })
  const gesture = useRef<{ id: number, x: number, start: number, width: number } | null>(null)
  const dragged = useRef(false)
  const [index, setIndex] = useState(0)
  const project = projects[index]

  const animate = useCallback(() => {
    const m = motion.current
    if (m.frame) return
    const draw = (now: number) => {
      m.frame = 0
      if (!deck.current) return
      const dt = Math.min(50, now - m.last || 16)
      m.last = now
      const speed = gesture.current ? .036 : .012
      m.current += (m.target - m.current) * (1 - Math.exp(-dt * speed))
      if (reduced || Math.abs(m.target - m.current) < .001) m.current = m.target
      paintOrbit(deck.current, m.current)
      if (m.current !== m.target) m.frame = requestAnimationFrame(draw)
    }
    m.last = performance.now()
    m.frame = requestAnimationFrame(draw)
  }, [reduced])

  const step = useCallback((delta: number) => {
    const m = motion.current
    m.selected += delta
    m.target = m.selected
    setIndex(wrap(m.selected))
    animate()
  }, [animate])
  const select = (i: number) => {
    const forward = wrap(i - motion.current.selected)
    step(forward > count / 2 ? forward - count : forward)
  }

  useLayoutEffect(() => {
    const m = motion.current
    paintOrbit(deck.current!, m.current)
    return () => { cancelAnimationFrame(m.frame); m.frame = 0 }
  }, [])

  useEffect(() => {
    // The spacer is present only when the whole gallery fits. Never intercept wheel
    // or vertical touch events. Manual turns offset the next scroll step.
    const gallery = deck.current!.closest<HTMLElement>('.projects-section')!
    const stage = gallery.querySelector<HTMLElement>('.gallery-stage')!
    const spacer = gallery.querySelector<HTMLElement>('.gallery-travel')!
    let scrollStart = 0, travel = 0, previous = 0
    const progress = () => travel ? Math.min(count - 1, Math.max(0,
      Math.round((window.scrollY - scrollStart) / travel * (count - 1))
    )) : 0
    const onScroll = () => {
      if (!travel) return
      const next = progress()
      if (next !== previous && !gesture.current) step(next - previous)
      previous = next
    }
    const measure = () => {
      const top = parseFloat(getComputedStyle(gallery).getPropertyValue('--pin-top'))
      // Keep the decision stable when a longer description takes another line.
      const fits = stage.offsetHeight + top + 8 <= window.innerHeight
      gallery.toggleAttribute('data-pinned', !reduced && fits)
      scrollStart = gallery.getBoundingClientRect().top + window.scrollY - top
      travel = spacer.offsetHeight
      previous = progress()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(document.body)
    observer.observe(stage)
    window.addEventListener('resize', measure)
    measure()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer.disconnect()
      gallery.removeAttribute('data-pinned')
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', onScroll)
    }
  }, [step, reduced])

  const begin = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return
    dragged.current = false
    gesture.current = { id: event.pointerId, x: event.clientX, start: motion.current.current,
      width: Math.min(360, event.currentTarget.clientWidth * .45) }
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = gesture.current
    const box = hoverBox.current
    if (!reduced && !drag && box && event.pointerType === 'mouse' && deck.current) {
      const x = (event.clientX - box.left) / box.width - .5
      const y = Math.max(-.5, Math.min(.5, (event.clientY - box.top) / box.height - .5))
      deck.current.style.transform = `rotateX(${-y * 6}deg) rotateY(${x * 9}deg)`
    }
    if (!drag || drag.id !== event.pointerId) return
    const dx = drag.x - event.clientX
    if (Math.abs(dx) < 5 && !dragged.current) return
    if (!dragged.current) {
      event.currentTarget.setPointerCapture(drag.id)
      dragged.current = true
    }
    motion.current.target = drag.start + dx / drag.width
    animate()
  }
  const end = (event: PointerEvent<HTMLDivElement>) => {
    const drag = gesture.current
    if (!drag || drag.id !== event.pointerId) return
    gesture.current = null
    if (!dragged.current) return
    const dx = (drag.x - event.clientX) / drag.width
    step(event.type !== 'pointerup' || Math.abs(dx) < .15 ? 0
      : Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx))))
  }
  return <div className="carousel" role="group" aria-roledescription="carousel" aria-label="Project gallery"
    onKeyDown={e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        step(e.key === 'ArrowRight' ? 1 : -1)
      }
    }}>
    <div className="gallery-scene" onPointerDown={begin} onPointerMove={move}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onPointerEnter={e => { hoverBox.current = e.currentTarget.getBoundingClientRect() }}
      onPointerLeave={() => {
        if (!dragged.current) gesture.current = null
        if (deck.current) deck.current.style.transform = ''
      }}
      onClickCapture={e => {
        if (e.detail && dragged.current) { e.preventDefault(); e.stopPropagation() }
      }} onDragStart={e => e.preventDefault()}>
      <div className="orbit-path" aria-hidden="true"><i/><i/><i/></div>
      <div ref={deck} className="gallery-deck">
        {projects.map((item, i) => {
          const active = i === index
          return <a key={item.name} className="gallery-card" href={active ? item.href : undefined} {...external(item)}
            aria-label={active ? `Visit ${item.name}` : undefined} aria-hidden={!active} data-front={active}
            onClick={e => { if (!active) { e.preventDefault(); select(i) } }}>
            <div className="project-cover">
              <img src={item.image} alt="" loading="lazy" decoding="async" draggable={false}/>
              <span>{number(i)} / {number(count - 1)}</span>
            </div>
            <div className="card-title">
              <div><small>{item.category}</small><h3>{item.name}</h3></div>
              {active && <ArrowUpRight size={23}/>}
            </div>
            <div className="card-reflection"/>
          </a>
        })}
      </div>
    </div>
    <div className="gallery-controls">
      <button type="button" aria-label="Previous project" onClick={() => step(-1)}><ArrowLeft size={19}/></button>
      <div className="gallery-dots">{projects.map((item, i) =>
        <button key={item.name} type="button" aria-current={i === index ? 'true' : undefined}
          aria-label={`Show ${item.name}`} onClick={() => select(i)} />
      )}</div>
      <button type="button" aria-label="Next project" onClick={() => step(1)}><ArrowRight size={19}/></button>
    </div>
    <div className="project-detail" aria-live="polite" aria-atomic="true">
      <div key={index}>
        <span className="sr-only">{number(index)} of {count}. {project.name}.</span>
        <p>{project.description}</p><small>{project.stack}</small>
      </div>
      <a href={project.href} {...external(project)} aria-label={`Open ${project.name}`}>
        {project.href.startsWith('#') ? 'Open trimmer' : 'Visit project'} <ArrowUpRight size={16} />
      </a>
    </div>
  </div>
}

export default function ProjectGallery() {
  const [list, setList] = useState(false)
  const section = useRef<HTMLElement>(null)
  const resetPosition = useRef(false)
  useLayoutEffect(() => {
    if (resetPosition.current) {
      section.current?.scrollIntoView({ behavior: 'instant' })
      resetPosition.current = false
    }
  }, [list])

  return <section className="projects-section" id="projects" ref={section} aria-labelledby="projects-title">
    <div className="gallery-stage">
      <div className="gallery-heading">
        <div>
          <span className="portfolio-eyebrow">02 / Portfolio</span>
          <h2 id="projects-title">Selected <em>projects.</em></h2>
        </div>
        <div className="view-tools">
          {!list && <span><MoveHorizontal size={16}/> Drag to rotate</span>}
          <button type="button" onClick={() => { resetPosition.current = true; setList(!list) }}>
            {list ? <><GalleryHorizontal size={16}/>Gallery</> : <><List size={16}/>List view</>}
          </button>
        </div>
      </div>
      {list ? <ProjectList/> : <Carousel/>}
    </div>
    {!list && <div className="gallery-travel" aria-hidden="true"/>}
  </section>
}
