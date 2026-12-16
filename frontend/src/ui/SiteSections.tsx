import { useState } from 'react'
import { ArrowDown, ArrowUpRight, Atom, Braces, Database, FileText, Github, Hexagon, Linkedin, Mail, MapPin, RotateCw, Scissors, Zap } from 'lucide-react'
import ProjectGallery from './ProjectGallery'
import { projects } from './projects'

const skills = [
  { name: 'React', Icon: Atom },
  { name: 'FastAPI', Icon: Zap },
  { name: 'Node.js', Icon: Hexagon },
  { name: 'PostgreSQL', Icon: Database },
  { name: 'Python', Icon: Braces },
]
const resume = '/Deep-Agre-Resume.pdf'
const contacts = [
  { label: 'deepagre1234@gmail.com', href: 'mailto:deepagre1234@gmail.com', Icon: Mail },
  { label: 'GitHub', href: 'https://github.com/DeepAgre', Icon: Github },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/deep-agre-62328632a/', Icon: Linkedin },
  { label: 'View resume', href: resume, Icon: FileText },
]

export function PortfolioInvite() {
  return <div className="profile-invite">
    <a href="#about">
      <span className="profile-invite-label">Deep Prakash Agre · Full-stack & backend developer</span>
      <h2>Explore my <em>portfolio.</em> <ArrowDown aria-hidden="true"/></h2>
      <span className="internship-status"><i/> Available for internships</span>
    </a>
    <a href="#projects" className="project-preview" aria-label="Browse projects">
      <div aria-hidden="true">{projects.slice(0,3).map(item =>
        <img key={item.name} src={item.image} alt="" decoding="async"/>
      )}</div>
      <span>View projects <ArrowDown size={16}/></span>
    </a>
  </div>
}

function DeveloperCard() {
  const [back, flip] = useState(false)
  return <div className="memory-figure">
    <ul className="skill-orbit" aria-label="Technical skills">
      {skills.map(({ name, Icon }, i) =>
        <li key={name} style={{ '--angle': `${i * 360 / skills.length}deg` } as React.CSSProperties}>
          <span><Icon size={15} aria-hidden="true"/>{name}</span>
        </li>
      )}
    </ul>
    <button className="memory-card" type="button" onClick={() => flip(!back)} aria-pressed={back}
      aria-describedby={back ? 'clip-process' : undefined}
      aria-label={back ? 'Show ClipTrim preview' : 'Flip card to see how ClipTrim works'}>
      <span className="memory-pivot">
        <span className="memory-face" aria-hidden={back}>
          <span className="memory-top"><Scissors size={18}/> ClipTrim <span>01 / 02</span></span>
          <span className="memory-image"><span>00:00:10</span><span>MP4</span></span>
          <span className="memory-wave" aria-hidden="true">
            {Array.from({length: 36}, (_, i) => <i key={i} style={{ height: `${14 + (i * i * 13 + i * 21) % 78}%` }}/>)}
          </span>
          <span className="memory-bottom"><span>IN &nbsp;00:10</span><span>OUT &nbsp;00:30</span></span>
          <span className="flip-line">How it works <RotateCw size={16}/></span>
          <span className="glass-glint"/>
        </span>
        <span id="clip-process" className="memory-face memory-reverse" aria-hidden={!back}>
          <span className="memory-top"><Scissors size={18}/> ClipTrim <span>02 / 02</span></span>
          <span className="process-step"><b>React</b>Collects the video source, time range and resolution.</span>
          <span className="process-step"><b>FastAPI</b>Queues the job and reports progress to the browser.</span>
          <span className="process-step"><b>FFmpeg</b>Exports the selected segment as an MP4 for download or sharing.</span>
          <span className="flip-line">Back to preview <RotateCw size={16}/></span>
        </span>
      </span>
    </button>
  </div>
}

export default function SiteSections() {
  return <>
    <section className="maker-section" id="about" aria-labelledby="maker-title">
      <div className="maker-story">
        <div className="maker-layout">
          <div className="maker-card portfolio-reveal">
            <span className="portfolio-eyebrow">01 / Developer profile</span>
            <h2 id="maker-title">Deep <em>Agre.</em></h2>
            <h3>Full-stack & backend developer</h3>
            <span className="profile-city"><MapPin size={15}/> Mumbai, India</span>
            <p>I’m an MSc Computer Science student looking for a full-stack or backend internship. I built ClipTrim to turn a video link or local file into a shareable clip.</p>
            <p>My work spans React interfaces, REST APIs, authentication and database design.</p>
            <div className="profile-actions">
              <a className="resume-link" href={resume} target="_blank" rel="noreferrer">View my resume <ArrowUpRight size={17}/></a>
              <a href="#projects">Projects <ArrowDown size={16}/></a>
            </div>
          </div>
          <DeveloperCard/>
        </div>
      </div>
    </section>
    <ProjectGallery/>
    <footer className="sakura-footer portfolio-footer" id="contact">
      <div className="footer-signature">
        <span className="portfolio-eyebrow">03 / Contact</span>
        <h2>Available for<br/><em>internships.</em></h2>
        <p>Contact me about full-stack and backend roles.</p>
        <a className="contact-button" href="mailto:deepagre1234@gmail.com">Email Deep <ArrowUpRight size={18}/></a>
      </div>
      <div className="footer-socials">{contacts.map(({ label, href, Icon }) => (
        <a key={label} href={href} target={href.startsWith('mailto') ? undefined : '_blank'} rel="noreferrer">
          <Icon size={17}/><span>{label}</span><ArrowUpRight size={16}/>
        </a>
      ))}</div>
      <div className="footer-fineprint">
        <span>© {new Date().getFullYear()} Deep Prakash Agre · ClipTrim</span>
        <span>Use videos you own or have permission to download.</span>
        <a href="#home">Back to top ↑</a>
      </div>
    </footer>
  </>
}
