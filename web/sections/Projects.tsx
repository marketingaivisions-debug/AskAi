import { Archive, ArrowLeft, Ellipsis, FileText, Folder, Pencil, Pin, PinOff, Plus, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import type { FileInfo, Project } from '../../shared/types.ts'
import { api } from '../api.ts'
import { FileDialog, Notices } from '../Chat.tsx'
import { Composer } from '../Composer.tsx'
import { ChatRow, Link } from '../Shell.tsx'
import { go, useAccount, useData, useStore } from '../store.tsx'
import { ago, Button, Chips, Dialog, Empty, Field, IconButton, MenuItem, Popover, Search, size } from '../ui.tsx'

export function Projects() {
  const { boot } = useStore()
  const [term, setTerm] = useState('')
  const [tab, setTab] = useState<'yours' | 'archived'>('yours')
  const [creating, setCreating] = useState(false)
  const inTab = boot.projects.filter((project) => project.archived === (tab === 'archived'))
  const list = inTab.filter((project) => `${project.name} ${project.goal}`.toLowerCase().includes(term.toLowerCase()))
  return (
    <div className="page">
      <header className="page-head"><h1>Projects</h1><span className="grow" /><Search label="Search projects" value={term} onChange={setTerm} /><Button look="primary" icon={Plus} onClick={() => setCreating(true)}>New project</Button></header>
      <Chips label="Show" value={tab} onChange={setTab} options={[{ id: 'yours', name: 'Your projects' }, { id: 'archived', name: 'Archived' }]} />
      {list.length > 0 && <div className="cards">
        {list.map((project) => (
          <div key={project.id} className="card">
            <Link to={{ view: 'project', id: project.id }} className="card-link">{project.pinned ? <Pin size={20} aria-label="Pinned" /> : <Folder size={20} aria-hidden="true" />}<h2>{project.name}</h2><p>{project.goal || 'No goal written yet'}</p></Link>
            <footer><span className="dim small">{project.chats} {project.chats === 1 ? 'chat' : 'chats'}, updated {ago(project.updatedAt)}</span><ProjectMenu project={project} /></footer>
          </div>
        ))}
      </div>}
      {!list.length && (term ? <Empty icon={Folder} title={`No projects match "${term}"`} />
        : tab === 'archived' ? <Empty icon={Archive} title="No archived projects"><p>Projects you archive are kept here.</p></Empty>
          : <Empty icon={Folder} title="Create your first project"><p>A project keeps related chats and files together, and Ask AI follows its goal.</p><Button look="primary" icon={Plus} onClick={() => setCreating(true)}>New project</Button></Empty>)}
      {creating && <ProjectDialog close={() => setCreating(false)} />}
    </div>
  )
}

function ProjectDialog({ project, close }: { project?: Project; close: () => void }) {
  const { attempt, refresh } = useStore()
  const [name, setName] = useState(project?.name ?? '')
  const [goal, setGoal] = useState(project?.goal ?? '')
  const [instructions, setInstructions] = useState(project?.instructions ?? '')
  const save = () => attempt(async () => {
    if (project) await api('PATCH', `/projects/${project.id}`, { name, goal, instructions })
    else {
      const { id } = await api<{ id: string }>('POST', '/projects', { name, goal, instructions })
      await refresh()
      go({ view: 'project', id })
    }
    close()
  })
  return (
    <Dialog title={project ? 'Edit project' : 'New project'} onClose={close}>
      <form onSubmit={(event) => { event.preventDefault(); void save() }}>
        <Field label="Name"><input autoFocus required maxLength={120} value={name} placeholder="Spring campaign" onChange={(event) => setName(event.target.value)} /></Field>
        <Field label="What are you trying to achieve?" hint="Ask AI reads this in every chat in the project."><textarea rows={4} maxLength={4000} value={goal} placeholder="Win back customers who have not booked in 90 days" onChange={(event) => setGoal(event.target.value)} /></Field>
        <Field label="How should Ask AI work here? (optional)" hint="Used in new chats in this project."><textarea rows={4} maxLength={8000} value={instructions} placeholder="Write in a friendly tone. Always show numbers in a table." onChange={(event) => setInstructions(event.target.value)} /></Field>
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary" disabled={!name.trim()}>{project ? 'Save' : 'Create project'}</Button></footer>
      </form>
    </Dialog>
  )
}

function ProjectMenu({ project }: { project: Project }) {
  const { attempt, confirm } = useStore()
  const [editing, setEditing] = useState(false)
  return <>
    <Popover label="Project actions" align="end" button={(props) => <IconButton label={`Actions for ${project.name}`} icon={Ellipsis} size={16} {...props} />}>
      {(close) => <>
        <MenuItem icon={Pencil} onSelect={() => { close(); setEditing(true) }}>Edit</MenuItem>
        <MenuItem icon={project.pinned ? PinOff : Pin} onSelect={() => { close(); void attempt(() => api('PATCH', `/projects/${project.id}`, { pinned: !project.pinned })) }}>{project.pinned ? 'Unpin' : 'Pin'}</MenuItem>
        <MenuItem icon={Archive} onSelect={() => { close(); void attempt(() => api('PATCH', `/projects/${project.id}`, { archived: !project.archived }), project.archived ? 'Project restored' : 'Project archived') }}>{project.archived ? 'Restore' : 'Archive'}</MenuItem>
        <MenuItem icon={Trash2} danger onSelect={async () => {
          close()
          if (!(await confirm({ title: 'Delete this project?', body: `"${project.name}" and its files will be deleted for good. Its chats are kept.`, action: 'Delete', danger: true }))) return
          if (location.search.includes(project.id)) go({ view: 'projects' })
          await attempt(() => api('DELETE', `/projects/${project.id}`), 'Project deleted')
        }}>Delete</MenuItem>
      </>}
    </Popover>
    {editing && <ProjectDialog project={project} close={() => setEditing(false)} />}
  </>
}

export function ProjectPage({ id }: { id: string }) {
  const { boot, attempt } = useStore()
  const account = useAccount()
  const { data: files } = useData<FileInfo[]>(`/projects/${id}/files`)
  const [open, setOpen] = useState<FileInfo | null>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const project = boot.projects.find((item) => item.id === id)
  if (!project) return <Empty icon={Folder} title="This project no longer exists"><Button onClick={() => go({ view: 'projects' })}>All projects</Button></Empty>
  const chats = boot.chats.filter((chat) => chat.projectId === id && !chat.archived && (!account || chat.accountId === account.id))
  const add = (list: FileList) => {
    for (const file of list) {
      const form = new FormData()
      form.append('file', file)
      form.append('projectId', id)
      void attempt(() => api('POST', '/files', form), `Added ${file.name}`)
    }
  }
  return (
    <div className="page narrow">
      <Link to={{ view: 'projects' }} className="back"><ArrowLeft size={16} aria-hidden="true" />Projects</Link>
      <header className="page-head"><div><h1>{project.name}</h1>{project.goal && <p className="dim">{project.goal}</p>}</div><span className="grow" /><ProjectMenu project={project} /></header>
      <Notices />
      <Composer key={id} projectId={id} draftKey={`project:${id}`} />
      <section><h2>Chats</h2>
        {chats.map((chat) => <ChatRow key={chat.id} chat={chat} when />)}
        {!chats.length && <p className="dim">Chats you start here stay in this project.</p>}
      </section>
      {project.instructions && <section><h2>Instructions</h2><p className="dim clamp">{project.instructions}</p></section>}
      <section><div className="line"><h2>Files</h2><Button icon={Upload} onClick={() => chooser.current?.click()}>Add files</Button></div>
        <input ref={chooser} type="file" hidden multiple onChange={(event) => { add(event.target.files!); event.target.value = '' }} />
        {files?.map((file) => (
          <div key={file.id} className="row-wrap">
            <button type="button" className="row" onClick={() => (file.mime === 'application/pdf' ? window.open(`/api/files/${file.id}`, '_blank', 'noopener') : setOpen(file))}><FileText size={16} aria-hidden="true" /><span className="row-text">{file.name}</span><span className="dim small">{size(file.size)}</span></button>
            <IconButton label={`Delete ${file.name}`} icon={Trash2} size={16} onClick={() => void attempt(() => api('DELETE', `/files/${file.id}`), 'File deleted')} />
          </div>
        ))}
        {files && !files.length && <p className="dim">Ask AI can read files you add here in any chat in this project.</p>}
      </section>
      {open && <FileDialog file={open} close={() => setOpen(null)} />}
    </div>
  )
}
