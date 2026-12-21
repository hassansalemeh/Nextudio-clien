import { useEffect, useState } from 'react'
import PageHeader from '../../../shared/components/PageHeader'
import { CloseIcon, PlusIcon } from '../../../shared/components/icons'
import { useConfirm } from '../../../shared/components/ConfirmDialog'
import { useToast } from '../../../shared/components/Toast'
import { useAsyncAction } from '../../../shared/hooks/useAsyncAction'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { createProject, deleteProject as deleteProjectRequest, fetchClientsForProjects, fetchProjects, updateProject } from '../api'
import CreateClientDialog from '../../clients/components/CreateClientDialog'
import AddProjectForm from '../components/AddProjectForm'
import ProjectsTable from '../components/ProjectsTable'
import type { ProjectEdit } from '../components/ProjectsTable'
import type { Client, Project } from '../types'

function ProjectsPage() {
  const confirm = useConfirm()
  const toast = useToast()
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [clients, setClients] = useState<Client[]>([])

  const [clientId, setClientId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [totalFee, setTotalFee] = useState('')
  const [feeStatus, setFeeStatus] = useState('pending')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [status, setStatus] = useState('planning')
  const [formOpen, setFormOpen] = useState(false)
  const [creatingClient, setCreatingClient] = useState(false)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [edit, setEdit] = useState<ProjectEdit>({
    client_id: '',
    name: '',
    description: '',
    total_fee: '',
    fee_status: 'pending',
    start_date: '',
    end_date: '',
    status: 'planning',
  })
  const [editError, setEditError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    async function loadProjects() {
      try {
        const data = await fetchProjects()
        setProjects(data)
      } catch (err) {
        setError(getErrorMessage(err, 'Could not load projects.'))
      } finally {
        setLoading(false)
      }
    }

    async function loadClients() {
      try {
        const data = await fetchClientsForProjects()
        setClients(data)
      } catch (err) {
        setError(getErrorMessage(err, 'Could not load clients.'))
      }
    }

    loadProjects()
    loadClients()
  }, [])

  // Created from the "+ New Client" modal without leaving the Add Project form: add it to the picker and
  // select it immediately. Everything else already typed into the form is untouched.
  function handleClientCreated(newClient: Client) {
    setClients((previous) => [newClient, ...previous])
    setClientId(newClient.id)
    setCreatingClient(false)
  }

  const [handleSubmit, submitting] = useAsyncAction(async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')

    try {
      const newProject = await createProject({
        client_id: clientId,
        name,
        description,
        total_fee: totalFee === '' ? null : Number(totalFee),
        fee_status: feeStatus,
        start_date: startDate || null,
        end_date: endDate || null,
        status,
      })
      setProjects((previousProjects) => [newProject, ...previousProjects])

      setClientId('')
      setName('')
      setDescription('')
      setTotalFee('')
      setFeeStatus('pending')
      setStartDate('')
      setEndDate('')
      setStatus('planning')
      setFormOpen(false)
      toast.success('Project added.')
    } catch (err) {
      const message = getErrorMessage(err, 'Could not create project.')
      setError(message)
      toast.error(message)
    }
  })

  function startEdit(project: Project) {
    setEditError('')
    setEditingId(project.id)
    setEdit({
      client_id: project.client_id,
      name: project.name,
      description: project.description ?? '',
      total_fee: project.total_fee ?? '',
      fee_status: project.fee_status,
      start_date: project.start_date ?? '',
      end_date: project.end_date ?? '',
      status: project.status,
    })
  }

  async function deleteProject(project: Project) {
    setError('')
    const confirmed = await confirm({
      title: `Delete "${project.name}"?`,
      message:
        'This permanently deletes the project and everything related to it: its assignments, all recorded time entries, and its invoice (with any payments) and the quotation it was created from. This cannot be undone.\n\nThe client and employees are kept.',
      confirmLabel: 'Delete project',
      tone: 'danger',
      onConfirm: async () => {
        await deleteProjectRequest(project.id)
        setProjects((previous) => previous.filter((item) => item.id !== project.id))
        if (editingId === project.id) setEditingId(null)
      },
    })
    if (confirmed) toast.success('Project deleted.')
  }

  async function saveEdit() {
    setEditError('')
    if (!edit.client_id) return setEditError('Client is required.')
    if (!edit.name.trim()) return setEditError('Project name is required.')
    const hasFee = edit.total_fee !== ''
    const fee = Number(edit.total_fee)
    if (hasFee && (Number.isNaN(fee) || fee < 0)) return setEditError('Total fee must be a non-negative number.')
    if (edit.fee_status === 'confirmed' && !hasFee) return setEditError('Enter the fee to confirm it.')

    setSaving(true)
    try {
      const updated = await updateProject(editingId!, { ...edit, total_fee: hasFee ? fee : null, start_date: edit.start_date || null, end_date: edit.end_date || null })
      setProjects((previous) => previous.map((project) => (project.id === updated.id ? { ...project, ...updated } : project)))
      setEditingId(null)
      toast.success('Project updated.')
    } catch (err) {
      const message = getErrorMessage(err, 'Could not update project.')
      setEditError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Projects"
        description="Create projects and see the work you're managing for each client. Select a project to open its full record."
        action={<button type="button" className="btn-primary header-action" aria-expanded={formOpen} aria-controls="project-entry" onClick={() => setFormOpen((open) => !open)}>
          {formOpen ? <CloseIcon /> : <PlusIcon />} {formOpen ? 'Close form' : 'Add Project'}
        </button>}
      />

      {formOpen && <div id="project-entry" className="entry-panel"><AddProjectForm
        clients={clients}
        clientId={clientId}
        setClientId={setClientId}
        onCreateClient={() => setCreatingClient(true)}
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        totalFee={totalFee}
        setTotalFee={setTotalFee}
        feeStatus={feeStatus}
        setFeeStatus={setFeeStatus}
        startDate={startDate}
        setStartDate={setStartDate}
        endDate={endDate}
        setEndDate={setEndDate}
        status={status}
        setStatus={setStatus}
        error={error}
        submitting={submitting}
        onSubmit={handleSubmit}
      /></div>}

      {error && !formOpen && <p className="error-message">{error}</p>}

      <ProjectsTable
        loading={loading}
        projects={projects}
        clients={clients}
        editingId={editingId}
        edit={edit}
        editError={editError}
        saving={saving}
        startEdit={startEdit}
        deleteProject={deleteProject}
        saveEdit={saveEdit}
        setEditingId={setEditingId}
        setEdit={setEdit}
      />

      {creatingClient && <CreateClientDialog onClose={() => setCreatingClient(false)} onCreated={handleClientCreated} />}
    </>
  )
}

export default ProjectsPage
