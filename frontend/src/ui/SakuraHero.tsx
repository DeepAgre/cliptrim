import { ArrowDown, ArrowUpRight, Play, Scissors } from 'lucide-react'
import NatureEffects from './NatureEffects'

export default function SakuraHero() {
 return <section className="sakura-journey" id="home" aria-label="Welcome to ClipTrim">
  <div className="sakura-stage">
   <div className="sakura-landscape">
    <img src="/images/sakura-fuji.png" alt="Pink cherry blossoms framing Mount Fuji across a tranquil Japanese lake" loading="eager" decoding="async"/>
    <img className="tree-layer tree-canopy" src="/images/sakura-fuji.png" alt="" aria-hidden="true"/>
    <img className="tree-layer tree-shore" src="/images/sakura-fuji.png" alt="" aria-hidden="true"/>
    <img className="tree-layer tree-right" src="/images/sakura-fuji.png" alt="" aria-hidden="true"/>
   </div>
   <div className="sakura-shade"/><NatureEffects/>
   <div className="sakura-hero-copy"><span className="sakura-eyebrow">LESS VIDEO. MORE FEELING.</span><h1>Some moments<br/>deserve to <em>stay.</em></h1><div className="hero-action-row"><a className="primary" href="#studio"><Scissors size={17}/> Start trimming <ArrowUpRight size={18}/></a><p>Bring a video. Find the good part.<br/>Keep a little of the magic.</p></div></div>
   <a className="glass-portal" href="#studio" aria-label="Start trimming your video"><div className="portal-top"><Scissors size={20}/><span>CLIPTRIM / STUDIO</span><span>✳</span></div><div className="portal-preview"><div><Play size={24} fill="currentColor"/></div><span>THE GOOD PART</span></div><div className="portal-wave">{Array.from({length:27},(_,i)=><i key={i} style={{height:`${12+(i*17%31)}px`}}/>)}<div/></div><div className="portal-bottom"><span>IN 00:10</span><Scissors size={14}/><span>OUT 00:30</span></div><p>A small cut.<br/><em>A whole new story.</em></p></a>
   <div className="sakura-bottom"><a href="#studio"><ArrowDown size={14}/> SCROLL INTO YOUR STUDIO</a><span>LINKS & LOCAL FILES · MP4 EXPORT</span></div><div className="portal-wash"/>
  </div>
 </section>
}
