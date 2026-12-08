const preference = 'sv:sound'
let audio: AudioContext | undefined
let muted = false

try {
  muted = localStorage.getItem(preference) === 'off'
} catch {
  // The sound button still works for this session.
}

export function activateSound() {
  if (muted) return
  try {
    audio ??= new AudioContext()
    if (audio.state === 'suspended') void audio.resume().catch(() => {})
  } catch {
    // Sound is optional in embedded views.
  }
}

export function bindSound(button: HTMLButtonElement) {
  function render() {
    button.setAttribute('aria-pressed', String(muted))
    button.textContent = muted ? '♪ Off' : '♪ On'
  }
  render()
  button.addEventListener('click', () => {
    muted = !muted
    render()
    try {
      localStorage.setItem(preference, muted ? 'off' : 'on')
    } catch {
      // Keep the current session preference.
    }
    if (muted) void audio?.suspend().catch(() => {})
    else activateSound()
  })
}

export function playSound(
  kind: 'turn' | 'beam' | 'sun' | 'moon' | 'flip' | 'end' | 'tick',
) {
  if (muted || !audio || audio.state !== 'running') return
  const notes = {
    turn: [270],
    beam: [415, 622],
    sun: [392, 494, 587, 784],
    moon: [330, 440, 523, 660],
    flip: [440, 587, 740, 880, 1175],
    end: [294, 196],
    tick: [350],
  }[kind]
  const short = kind === 'turn' || kind === 'tick'
  for (const [index, hz] of notes.entries()) {
    const start = audio.currentTime + index * 0.068
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()
    oscillator.type = short ? 'triangle' : 'sine'
    oscillator.frequency.value = hz
    gain.gain.setValueAtTime(0.001, start)
    gain.gain.exponentialRampToValueAtTime(short ? 0.035 : 0.065, start + 0.009)
    gain.gain.exponentialRampToValueAtTime(
      0.001,
      start + (short ? 0.055 : 0.19),
    )
    oscillator.connect(gain).connect(audio.destination)
    oscillator.start(start)
    oscillator.stop(start + (short ? 0.06 : 0.2))
  }
}
