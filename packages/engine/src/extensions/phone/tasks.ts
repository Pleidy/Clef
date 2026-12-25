import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { readLabel, taskLabel } from '@clef/wire'
import type { Command, Execution, LocalCatalog } from '@clef/contracts'
import { actor } from '../../decisions/wire.ts'

type Task = Extract<Command['body'], { kind: 'dispatch' | 'resume' }>

// Only a locally published template can request isolation. Never pass a phone's
// run, session, parent, permissions or isolation flags to the project launcher.
export function task(body: Task, paths: string[], catalog: LocalCatalog, device: string, operation: string, previous?: Execution) {
  const prompt = [body.prompt, ...paths.map(path => '附件 · ' + path)].join('\n')
  const attachments = paths.length ? paths.map(path => join(basename(dirname(path)), basename(path))) : undefined
  const by = actor('mobile', device)
  const selection = (execution: NonNullable<typeof body.execution>) => {
    const { routeId, model, profile, effort, fast, serviceId } = execution
    const preset = catalog.profiles.find(p => p.routeId === routeId && p.profile === profile && p.model === model && p.serviceId === serviceId)
    const route = catalog.routes?.find(r => r.id === routeId)
    const capability = route?.models?.find(m => m.id === model && m.serviceId === serviceId)
    if ((serviceId || route?.models?.some(m => m.serviceId)) && !capability) return
    // A bound service may not publish effort metadata. Keep an existing desktop
    // selection when a phone edits permissions, without admitting arbitrary new values.
    if (capability && effort && !capability.efforts.includes(effort)) {
      const unchanged = body.kind === 'resume' && previous?.routeId === routeId && previous.serviceId === serviceId &&
        previous.model === model && previous.effort === effort
      if (!serviceId || capability.efforts.length || (preset?.effort !== effort && !unchanged)) return
    }
    if (preset) {
      if (capability && preset.effort && !capability.efforts.includes(preset.effort) &&
        (capability.efforts.length || route?.failed === false)) return { ...preset, effort: undefined }
      return preset
    }
    const base = catalog.profiles.find(p => p.routeId === routeId && p.profile === profile)
    if (base && capability) return { ...base, model, effort, fast, ...(serviceId && { serviceId }) }
  }
  if (body.kind === 'resume') {
    if (!body.execution) return { by, body: { ...body, prompt: paths.length ? prompt : body.prompt, attachments } }
    const { effort, fast } = body.execution
    const preset = selection(body.execution)
    if (!preset) return
    return { by, body: { ...body, prompt, attachments, execution: { ...preset, effort: effort ?? preset.effort, fast: fast ?? preset.fast } } }
  }
  const { routeId, profile, model } = body.execution
  const project = catalog.projects.find(p => p.id === body.projectId)
  const preset = selection(body.execution)
  if (!project && body.projectId !== 'clef:temporary') return
  if ((profile || body.execution.serviceId || catalog.routes) && !preset) return
  const id = createHash('sha256').update(JSON.stringify([device, operation])).digest('base64url')
  const { master_session_id, run_title } = readLabel(body.label)
  const dispatch: Task = {
    kind: 'dispatch', taskId: 'task/' + id, runId: 'run/' + id, label: taskLabel({
      master_session_id, master_source: master_session_id ? 'Mobile' : undefined, run_title,
      title: body.prompt.trim().slice(0, 48) || '附件任务', conflict_policy: project?.conflictPolicy,
    }),
    projectId: body.projectId === 'clef:temporary' ? undefined : project!.path, execution: preset ?? { routeId, model }, prompt,
    attachments, isolation: project?.isolation,
  }
  return { body: dispatch, by: project ? launcher(device) : by }
}

export const launcher = (device: string) => ({ source: 'mac' as const, name: 'project-launcher/' + device })
