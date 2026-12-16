import { createContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'

type Preference = { reduced: boolean, toggle?: () => void }
export const MotionContext = createContext<Preference>({ reduced: false })
const system = window.matchMedia('(prefers-reduced-motion: reduce)')
const key = 'cliptrim:motion-opt-in'

export function MotionPreference({ children }: { children: ReactNode }) {
  const [systemReduced, setSystemReduced] = useState(system.matches)
  const [optIn, setOptIn] = useState(() => {
    try { return system.matches && sessionStorage.getItem(key) === 'yes' }
    catch { return false }
  })
  const reduced = systemReduced && !optIn

  useEffect(() => {
    const onChange = () => {
      setSystemReduced(system.matches)
      setOptIn(false)
    }
    system.addEventListener('change', onChange)
    return () => system.removeEventListener('change', onChange)
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.motion = reduced ? 'reduced' : 'full'
    try { sessionStorage.setItem(key, optIn ? 'yes' : 'no') } catch { /* private browsing */ }
    return () => { delete document.documentElement.dataset.motion }
  }, [reduced, optIn])

  return <MotionContext.Provider value={{ reduced, toggle: systemReduced ? () => setOptIn(value => !value) : undefined }}>
    {children}
  </MotionContext.Provider>
}
