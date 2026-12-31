import '@fontsource-variable/inter/index.css'
import './app.css'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatPage, Home } from './Chat.tsx'
import { Admin } from './sections/Admin.tsx'
import { Archived, Assets, Channels, Connectors, Skills } from './sections/Library.tsx'
import { ProjectPage, Projects } from './sections/Projects.tsx'
import { Scheduled, TaskPage } from './sections/Scheduled.tsx'
import { Settings } from './sections/Settings.tsx'
import { Templates } from './sections/Templates.tsx'
import { Shell } from './Shell.tsx'
import { StoreProvider, useAccount, useRoute, useStore } from './store.tsx'

// The last theme used, so the page does not flash the wrong one while loading.
document.documentElement.dataset.theme = localStorage.getItem('theme') ?? 'dark'

const TITLES: Record<string, string> = {
  projects: 'Projects', project: 'Project', templates: 'Templates', scheduled: 'Scheduled', task: 'Scheduled task', assets: 'Assets', skills: 'Skills',
  connectors: 'Connectors', channels: 'Channels', archived: 'Archived', settings: 'Settings', admin: 'Agency admin',
}
function Page() {
  const { boot } = useStore()
  const { view, id = '', section } = useRoute()
  const title = view === 'chat' ? boot.chats.find((chat) => chat.id === id)?.title : TITLES[view]
  const place = useAccount()?.name
  useEffect(() => { document.title = [title, place, 'Ask AI'].filter(Boolean).join(' | ') }, [title, place])
  switch (view) {
    case 'chat': return <ChatPage key={id} id={id} />
    case 'projects': return <Projects />
    case 'project': return <ProjectPage key={id} id={id} />
    case 'templates': return <Templates />
    case 'scheduled': return <Scheduled />
    case 'task': return <TaskPage id={id} starter={section} />
    case 'assets': return <Assets />
    case 'skills': return <Skills />
    case 'connectors': return <Connectors />
    case 'channels': return <Channels />
    case 'archived': return <Archived />
    case 'settings': return <Settings section={section} />
    case 'admin': return <Admin section={section} />
    default: return <Home />
  }
}
createRoot(document.getElementById('root')!).render(<StoreProvider><Shell><Page /></Shell></StoreProvider>)
