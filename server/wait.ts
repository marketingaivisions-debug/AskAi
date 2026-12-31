/** The longest the app waits for a limit to free up before it tells the person instead. */
export const LONGEST_WAIT = 120

export const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stopped = () => { clearTimeout(timer); reject(new Error('Stopped')) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stopped); resolve() }, ms)
  signal.addEventListener('abort', stopped, { once: true })
  if (signal.aborted) stopped()
})
export const inWords = (seconds: number) => (seconds < 5400 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`)
