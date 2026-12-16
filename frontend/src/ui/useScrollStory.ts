import { useEffect } from 'react'

const clamp = (n: number) => Math.max(0, Math.min(1, n))

// Read section geometry on resize. Scroll only updates the visible composition.
export default function useScrollStory(reduced: boolean) {
 useEffect(() => {
  const story = document.querySelector<HTMLElement>('.maker-story')!
  const card = document.querySelector<HTMLElement>('.memory-card')!
  const figure = document.querySelector<HTMLElement>('.memory-figure')!
  const maker = document.querySelector<HTMLElement>('.maker-card')!
  const progress = document.querySelector<HTMLAnchorElement>('.story-compass')!
  const background = document.querySelector<HTMLElement>('.site-landscape')!
  const plates = document.querySelector<HTMLElement>('.studio-stack')!
  const title = document.querySelector<HTMLElement>('.home-copy h1 em')!
  const chapters = [...document.querySelectorAll<HTMLElement>('#home, #about, #projects, #contact')]
  const links = [...document.querySelectorAll<HTMLAnchorElement>('.sakura-nav-links a')]
  const pointer = matchMedia('(hover:hover) and (pointer:fine)')
  let tops: number[] = []
  let storyTop = 0, storySpan = 1, viewport = innerHeight, maxScroll = 1
  let raf = 0, current = scrollY, target = scrollY, last = 0, alive = true
  let lastChapter = -1, lastProfile = -1, lastHero = -1

  const measure = () => {
   viewport = innerHeight
   maxScroll = Math.max(1, document.documentElement.scrollHeight - viewport)
   tops = chapters.map(element => element.getBoundingClientRect().top + scrollY)
   const pinned = innerWidth > 900 && viewport >= 700
   const box = (pinned ? story : figure).getBoundingClientRect()
   storyTop = box.top + scrollY - viewport * (pinned ? .38 : .8)
   storySpan = pinned ? box.height - viewport * .47 : box.height + viewport * .5
   target = scrollY
   schedule()
  }
  const update = (now: number) => {
   raf = 0
   const dt = Math.min((now - (last || now - 16)) / 1000, .05)
   last = now
   current += (target - current) * (1 - Math.exp(-dt * 14))
   if (reduced || Math.abs(target - current) < .15) current = target
   const amount = clamp(current / maxScroll)
   progress.style.setProperty('--read-progress', String(amount))
   background.style.setProperty('--camera-drift', reduced ? '0px' : `${(amount * -12).toFixed(2)}px`)

   const hero = reduced ? 0 : clamp(current / viewport)
   if (hero !== lastHero) {
    plates.style.setProperty('--spread', (1 + hero * 1.6).toFixed(3))
    title.style.setProperty('--title-glide', `${(hero * 30).toFixed(2)}px`)
    lastHero = hero
   }
   const p = reduced ? .5 : clamp((current - storyTop) / storySpan)
   if (p !== lastProfile) {
    card.style.setProperty('--story-turn', `${(-29 + p * 58).toFixed(2)}deg`)
    card.style.setProperty('--story-roll', `${(10 - p * 19).toFixed(2)}deg`)
    card.style.setProperty('--story-lift', `${Math.sin(p * Math.PI) * -8}px`)
    card.style.setProperty('--shine-shift', `${-70 + p * 140}%`)
    card.style.setProperty('--cut-position', `${-38 + p * 76}%`)
    figure.style.setProperty('--orbit-turn', `${p * 175 - 40}deg`)
    maker.style.setProperty('--maker-arrival', `${(1 - clamp(p * 5)) * -26}px`)
    lastProfile = p
   }
   const tilt = reduced ? 0 : clamp((tops[3] - current - viewport * .55) / (viewport * .5))
   chapters[3].style.setProperty('--footer-turn', `${(tilt * 24).toFixed(1)}deg`)
   const chapter = amount > .995 ? 3 : Math.max(0, tops.filter(top => top < current + viewport * .55).length - 1)
   if (chapter !== lastChapter) {
    const next = (chapter + 1) % chapters.length
    progress.href = '#' + chapters[next].id
    progress.dataset.last = String(next === 0)
    progress.setAttribute('aria-label', ['Back to the trimmer','Explore the developer profile','View projects','Go to contact'][next])
    progress.querySelector('span')!.textContent = ['TRIMMER', 'DEVELOPER PROFILE', 'PROJECTS', 'CONTACT'][chapter]
    links.forEach((link, i) => {
      if (chapter === i) link.setAttribute('aria-current','location')
      else link.removeAttribute('aria-current')
    })
    lastChapter = chapter
   }
   if (current !== target) raf = requestAnimationFrame(update)
  }
  function schedule() { if (!raf && alive && !document.hidden) raf = requestAnimationFrame(update) }
  const scroll = () => { target = scrollY; schedule() }
  const move = (e: PointerEvent) => {
   if (!pointer.matches || reduced || current > viewport || e.pointerType !== 'mouse') return
   plates.style.setProperty('--plate-x', `${(e.clientY / viewport - .5) * -16}deg`)
   plates.style.setProperty('--plate-y', `${(e.clientX / innerWidth - .5) * 24}deg`)
  }
  const observer = new ResizeObserver(measure)
  chapters.forEach(element => observer.observe(element))
  window.addEventListener('resize', measure)
  window.addEventListener('scroll', scroll, { passive: true })
  window.addEventListener('pointermove', move, { passive: true })
  const visibility = () => { if (!document.hidden) { last = 0; measure() } }
  document.addEventListener('visibilitychange', visibility)
  document.fonts.ready.then(() => { if (alive) measure() })
  measure()
  return () => {
   alive = false
   cancelAnimationFrame(raf)
   observer.disconnect()
   window.removeEventListener('resize', measure)
   window.removeEventListener('scroll', scroll)
   window.removeEventListener('pointermove', move)
   document.removeEventListener('visibilitychange', visibility)
  }
 }, [reduced])
}
