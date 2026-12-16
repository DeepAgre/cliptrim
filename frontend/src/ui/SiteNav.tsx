import { useContext } from 'react'
import { Pause, Play, Scissors } from 'lucide-react'
import { MotionContext } from './MotionPreference'

export default function SiteNav() {
  const { reduced, toggle } = useContext(MotionContext)
  return (
    <nav className="nav sakura-nav" aria-label="Main navigation">
      <a className="brand" href="#home" aria-label="ClipTrim home">
        <Scissors size={24} aria-hidden="true" />
        cliptrim
      </a>
      <div className="sakura-nav-links">
        <a href="#home">Home</a>
        <a href="#about">Developer</a>
        <a href="#projects">Projects</a>
        <a href="#contact">Contact</a>
      </div>
      <div className="nav-actions">
        {toggle && <button type="button" className="motion-opt-in" onClick={toggle}
          aria-label={reduced ? 'Enable 3D motion' : 'Reduce motion'}
          title={reduced ? 'Your device prefers reduced motion. Enable 3D effects in this tab.' : 'Return to reduced motion'}>
          {reduced ? <Play size={12} fill="currentColor"/> : <Pause size={12} fill="currentColor"/>}
          3D
        </button>}
        <a className="nav-studio-link" href="#studio">
          <Scissors size={15} aria-hidden="true" />
          <span>Start trimming</span>
        </a>
      </div>
    </nav>
  )
}
