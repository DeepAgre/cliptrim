// This anonymous browser ID can only prevent a second entry. Never persist
// invite codes, participant tokens or file lists.
export function browserId(){
  const key='cliptrim-sharing-browser'
  try {
    const saved=localStorage.getItem(key)
    if(saved && /^[a-f0-9]{32}$/.test(saved))return saved
    const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
    localStorage.setItem(key,id)
    return id
  } catch {
    throw new Error('Allow site storage to use single-visit sharing rooms.')
  }
}
