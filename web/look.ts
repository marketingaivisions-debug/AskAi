import type { Settings } from '../shared/types.ts'

export const SIGNALS: Record<string, string> = {
  blue: '#0A84FF', indigo: '#5E5CE6', violet: '#A855F7', pink: '#EC4899', red: '#EF4444',
  orange: '#F97316', amber: '#F5A524', green: '#22A55B', teal: '#14A3A3', graphite: '#7C7C86',
}
const light = matchMedia('(prefers-color-scheme: light)')

/** Black or white, whichever reads better on the colour. */
function textOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#111114' : '#FFFFFF'
}

export function applyLook(settings: Settings) {
  const root = document.documentElement
  const signal = SIGNALS[settings.signal] ?? settings.signal
  const paint = () => {
    root.dataset.theme = settings.theme === 'system' ? (light.matches ? 'light' : 'dark') : settings.theme
    localStorage.setItem('theme', root.dataset.theme)
  }
  paint()
  root.dataset.palette = settings.palette
  root.dataset.motion = settings.motion
  root.dataset.text = settings.textSize
  root.dataset.density = settings.density
  root.style.setProperty('--signal', signal)
  root.style.setProperty('--on-signal', textOn(signal))
  root.style.setProperty('--voice', settings.voiceButton === 'signal' ? signal : SIGNALS.blue!)
  root.style.setProperty('--on-voice', settings.voiceButton === 'signal' ? textOn(signal) : '#FFFFFF')
  light.addEventListener('change', paint)
  return () => light.removeEventListener('change', paint)
}
