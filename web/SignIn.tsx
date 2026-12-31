import { useState } from 'react'
import { api, type SignInStep } from './api.ts'
import { Button, Field, Logo } from './ui.tsx'

/** Shown instead of the app when a copy that is online does not know who is there. */
export function SignIn({ step, done }: { step: SignInStep; done: () => Promise<void> }) {
  const [password, setPassword] = useState('')
  const [refused, setRefused] = useState('')
  const [busy, setBusy] = useState(false)
  if (step === 'setup') {
    return (
      <main className="blank sign-in">
        <Logo size={40} />
        <h1>Choose a password first</h1>
        <p className="dim">This copy of Ask AI is online, so it stays locked until it has a password.</p>
        <ol>
          <li>In Railway, open the Ask AI service, then Variables.</li>
          <li>Add <code>ASK_AI_PASSWORD</code> with a password of at least 12 characters.</li>
          <li>Press Deploy, wait a minute and check again here.</li>
        </ol>
        <Button look="primary" onClick={() => void done()}>Check again</Button>
      </main>
    )
  }
  return (
    <main className="blank sign-in">
      <Logo size={40} />
      <h1>Sign in to Ask AI</h1>
      <form onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setRefused('')
        try {
          await api('POST', '/session', { password })
          await done()
        } catch (error) {
          setRefused((error as Error).message)
        } finally {
          setBusy(false)
        }
      }}>
        <input type="text" name="username" autoComplete="username" value="Ask AI" readOnly hidden />
        <Field label="Password" error={refused}><input type="password" name="password" autoComplete="current-password" autoFocus required maxLength={200} value={password} aria-invalid={!!refused} onChange={(event) => { setPassword(event.target.value); setRefused('') }} /></Field>
        <Button type="submit" look="primary" disabled={!password.trim() || busy}>{busy ? 'Checking' : 'Sign in'}</Button>
      </form>
    </main>
  )
}
