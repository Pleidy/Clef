import { Answer, Driver, ListPatch, TerminalCommand } from '@clef/contracts'
import type { LocalEngine } from '@clef/client-runtime/local'
import { WorkflowError } from './workflows'
import { localFile, parseRoute } from './routes'
import { app, dialog, globalShortcut, Menu, shell } from 'electron'
import { lstat, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import type { Preferences, Route, SettingsStore } from '../ports'
import { cliName, productName } from '../resources'
import { listPreferences } from './desktop-management'
import { management, managementRequests } from './management'
import { registerProjectMcp } from './integrations'
import type { shellLink } from './link'
import type { notificationCenter } from './notifications'

const id = z.string().min(1)
const driver = z.enum(['claude', 'codex'])
export const shellRequest = z.discriminatedUnion('method', [
  ...managementRequests,
  z.strictObject({ method: z.literal('openLink'), href: z.url({ protocol: /^(clef|file|https?)$/ }) }),
  z.strictObject({ method: z.literal('codexHistoryRoots'), edit: z.union([z.literal('add'), z.strictObject({ remove: id })]).optional() }),
  z.strictObject({ method: z.literal('pageError'), name: z.string(), stack: z.string() }),
  z.strictObject({ method: z.literal('preferences'), externalDiscovery:z.boolean().optional(), masterCopies: z.boolean().optional(), worktrees: z.enum(['choose','default']).optional(), policy: z.enum(['parallel', 'queue', 'worktree']).optional() }),
  z.strictObject({ method: z.literal('selectProject'), path: id.refine(isAbsolute).optional() }),
  z.strictObject({ method: z.literal('providerPath'), driver: Driver, path: z.string().optional() }),
  z.strictObject({ method: z.enum(['integrationPaths', 'readActivity', 'quit', 'finishWelcome', 'storage', 'reclaim', 'awayActivity', 'dictate',
    'notices', 'quickNotices', 'checkUpdate', 'installUpdate']) }),
  z.strictObject({ method: z.literal('showPanel'), panel: z.enum(['home', 'welcome', 'settings', 'terminal', 'inbox', 'updates', 'session']) }),
  z.strictObject({ method: z.literal('detect'), driver }),
  z.strictObject({ method: z.literal('registerMcp'), driver }),
  z.strictObject({ method: z.literal('listPreferences'), patch: ListPatch, seed: z.boolean() }),
  z.strictObject({ method: z.literal('saveShortcut'), value: z.string() }),
  z.strictObject({ method: z.literal('setLogin'), value: z.boolean() }),
  z.strictObject({ method: z.literal('mute'), project: id, value: z.boolean() }),
  z.strictObject({ method: z.literal('answer'), resultId: id, answer: Answer }),
  z.strictObject({ method: z.literal('markRead'), resultId: id }),
  z.strictObject({ method: z.enum(['ready', 'setLanguage']), language: z.string() }),
  z.strictObject({ method: z.literal('terminal'), action: TerminalCommand, turnId: id.optional() }),
])
export type ShellCall = z.infer<typeof shellRequest>

export function shellActions(directory: string, store: SettingsStore, local: LocalEngine,
  link: ReturnType<typeof shellLink>, center: ReturnType<typeof notificationCenter>,
  navigate: (route: Route) => void, update: (path: string) => void, t: (zh: string, en: string) => string, keychain: import('../ports').Keychain) {
  const manage = management(store, local, link, keychain)
  function integrationPaths() {
    const resourcesDir = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '../../../../packages/engine/dist')
    const engine = app.isPackaged ? join(resourcesDir, 'clefd') : resourcesDir
    return {
      resourcesDir, dataDir: directory,
      cliPath: join(engine, app.isPackaged ? cliName : 'cli.js'),
      nodePath: app.isPackaged ? join(resourcesDir, 'node-runtime/bin/node') : 'node',
      mcpPath: join(engine, 'mcp.js'),
    }
  }
  let shortcut = ''
  function register(value: string) {
    if (value === shortcut) return true
    if (value && !globalShortcut.register(value, () => navigate({ panel: 'home' }))) return false
    if (shortcut) globalShortcut.unregister(shortcut)
    shortcut = value
    return true
  }
  return {
    register, catalogChanged: manage.catalogChanged,
    async dispatch(call: ShellCall, away?: { from: number; to: number }) {
      switch (call.method) {
        case 'openLink': {
          const route = parseRoute(call.href)
          if (route) return navigate(route)
          if (/^https?:\/\//i.test(call.href)) return shell.openExternal(call.href)
          const path = localFile(call.href)
          if (path && (await lstat(path).catch(() => undefined))?.isFile()) shell.showItemInFolder(path)
          return
        }
        case 'ready': case 'setLanguage': return
        case 'quit': return app.quit()
        case 'dictate': return Menu.sendActionToFirstResponder('startDictation:')
        case 'storage': case 'reclaim': return link.storage(call.method === 'reclaim')
        case 'showPanel': return navigate({ panel: call.panel })
        case 'pageError':
          return writeFile(join(directory, 'diagnostics', 'renderer.json'),
            JSON.stringify({ at: Date.now(), name: call.name, stack: call.stack }), { mode: 0o600 })
        case 'preferences': {
          const chosen = call.worktrees === 'choose' ? (await dialog.showOpenDialog({
            title: t('选择项目外的工作树目录', 'Choose a worktree folder outside the project'), properties: ['openDirectory', 'createDirectory']
          })).filePaths[0] : undefined
          const settings = await store.read()
          if(call.externalDiscovery!=null){settings.externalDiscovery=call.externalDiscovery;await store.write(settings)}
          if (call.masterCopies != null) {
            settings.masterCopies = call.masterCopies
            await store.write(settings)
          }
          if (chosen || call.worktrees === 'default') {
            settings.worktreeRoot = chosen
            await store.write(settings)
          }
          if (call.policy) {
            settings.workspaceConflictPolicy = call.policy
            await store.write(settings)
            await manage.dispatch({ method: 'projects' })
          }
          const { project, muted = [], workspaceConflictPolicy = 'parallel' } = settings
          return { project, shortcut, muted, externalDiscovery:settings.externalDiscovery, masterCopies: settings.masterCopies, worktreeRoot: settings.worktreeRoot, workspaceConflictPolicy, login: app.getLoginItemSettings().openAtLogin } satisfies Preferences
        }
        case 'providerPath': {
          const settings = await store.read()
          const paths = settings.providerPaths ??= {}
          if (call.path !== undefined) {
            if (call.path) paths[call.driver] = call.path
            else delete paths[call.driver]
            await store.write(settings)
          }
          return paths[call.driver] ?? ''
        }
        case 'codexHistoryRoots': {
          const { edit } = call
          const selected = edit === 'add' ? (await dialog.showOpenDialog({ properties: ['openDirectory', 'showHiddenFiles'] })).filePaths[0] : undefined
          const settings = await store.read()
          const roots = settings.codexHistoryRoots ?? []
          if (selected) settings.codexHistoryRoots = [...new Set([...roots, selected])]
          else if (typeof edit === 'object') settings.codexHistoryRoots = roots.filter(path => path !== edit.remove)
          else return roots
          await store.write(settings)
          return settings.codexHistoryRoots
        }
        case 'selectProject': {
          const project = call.path ? resolve(call.path) :
            (await dialog.showOpenDialog({ title: t('选择项目', 'Choose project'), properties: ['openDirectory'] })).filePaths[0]
          if (call.path && !(await stat(call.path)).isDirectory()) throw Error('not-directory')
          if (project) await manage.selectProject(project)
          return project
        }
        case 'finishWelcome':
          await store.write({ ...await store.read(), onboarded: true })
          return navigate({ panel: 'home' })
        case 'setLogin':
          app.setLoginItemSettings({ openAtLogin: call.value })
          return app.getLoginItemSettings().openAtLogin
        case 'saveShortcut':
          if (!register(call.value)) return false
          await store.write({ ...await store.read(), shortcut })
          return true
        case 'mute': {
          const settings = await store.read()
          const muted = new Set(settings.muted)
          if (call.value) muted.add(call.project)
          else muted.delete(call.project)
          await store.write({ ...settings, muted: [...muted] })
          return
        }
        case 'integrationPaths': return integrationPaths()
        case 'registerMcp': {
          const { project } = await store.read()
          if (!project) throw new Error('请选择项目')
          const { nodePath, mcpPath } = integrationPaths()
          return registerProjectMcp(project, call.driver, nodePath, mcpPath, directory)
        }
        case 'detect': return link.detect(call.driver)
        case 'listPreferences': return listPreferences(directory, call.patch, call.seed)
        case 'terminal': return link.terminal(call.action, call.action.kind === 'open' ? (await store.read()).project : undefined)
        case 'quickNotices': return center.quickList()
        case 'notices': return center.list()
        case 'answer': return center.answer(call.resultId, call.answer)
        case 'markRead': return center.markRead(call.resultId)
        case 'readActivity': return link.readActivity()
        case 'awayActivity': return away && { ...away, items: await link.readActivity(away) }
        case 'checkUpdate': {
          const { state, currentVersion, latestVersion } = await local.call('agent_check_update', { force: true }, new AbortController().signal)
          return { state, currentVersion, latestVersion }
        }
        case 'installUpdate': {
          const { filePaths } = await dialog.showOpenDialog({ title: t('选择已签名的本地更新包', 'Choose a signed local update'),
            properties: ['openFile'], filters: [{ name: productName, extensions: ['app'] }] })
          if (!filePaths[0]) return false
          try { update(filePaths[0]) }
          catch (error) {
            const reason = (error as Error).message
            throw new WorkflowError(reason === '引擎未连接' ? t(reason, 'Engine disconnected') : reason)
          }
          return true
        }
        default: return manage.dispatch(call)
      }
    },
  }
}
