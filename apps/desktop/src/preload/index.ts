import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DesktopApi } from '../ports'
import type { DesktopRequest } from '../main/ipc'
import type { TaskRequest } from '../main/task-ipc'
import type { ShellCall } from '../main/shell'

async function invoke<T>(request: DesktopRequest | ShellCall | TaskRequest): Promise<T> {
  const reply = JSON.parse(await ipcRenderer.invoke('desktop', JSON.stringify(request)))
  if (reply.error) throw new Error(reply.error)
  return reply.value
}

function listen<T>(channel: string, listener: (value: T) => void) {
  const receive = (_event: IpcRendererEvent, json: string) => listener(JSON.parse(json))
  ipcRenderer.on(channel, receive)
  return () => { ipcRenderer.removeListener(channel, receive) }
}

const api: DesktopApi = {
  extensions:()=>invoke({method:'extensions'}),
  onExtensions:listener=>listen('extensions',listener),
  manageExtension:(id,action)=>invoke({method:'manageExtension',id,action}),
  extension:(id,command)=>invoke({method:'extension',id,command}),
  onExtension:(id,listener)=>listen('extension/'+id,listener),
  popup:command=>invoke({method:'popup',command}),
  metrics: (command = {action:'read'}) => invoke({method:'metrics', command}),
  onMetrics: listener => listen('metrics', listener),
  activityImage: (turn, artifactId, original) => invoke({ method: 'activityImage', turn, artifactId, original }),
  turnActivity(turn, live, listener) {
    const token = crypto.randomUUID()
    const remove = listen('activity/' + token, listener)
    void invoke({ method: 'turnActivity', turn, live, token })
    return () => { remove(); void invoke({ method: 'endActivity', token }) }
  },
  taskSetup: recent => invoke({ method: 'taskSetup', recent }),
  previewAttachment: (ref, original, digest, session, turn) => invoke({ method: 'previewAttachment', ref, original, digest, session, turn }),
  taskModels: routeId => invoke({ method: 'taskModels', routeId }),
  taskInfo: sessionId => invoke({ method: 'taskInfo', sessionId }),
  taskFiles: (project, query) => invoke({ method: 'taskFiles', project, query }),
  taskAction: (action, context) => invoke({ method: 'taskAction', action, context }),
  turnFiles: turnId => invoke({ method: 'turnFiles', turnId }),
  runClosed: runId => invoke({ method: 'runClosed', runId }),
  codexHistoryRoots: edit => invoke({ method: 'codexHistoryRoots', edit }),
  previewExternalImage: (nativeId, file, original) => invoke({ method: 'previewExternalImage', nativeId, file, original }),
  watchExternal(nativeId, changed) {
    const remove = listen<string>('externalChanged', id => {
      if (id === nativeId) changed()
    })
    void invoke({ method: 'watchExternal', nativeId })
    return () => { remove(); void invoke({ method: 'watchExternal', nativeId: null }) }
  },
  readLocalFile: ({ href, externalId }) => invoke({ method: 'readLocalFile', href, externalId }),
  revealLocalFile: ({ href, externalId }) => invoke({ method: 'revealLocalFile', href, externalId }),
  openLink: href => invoke({ method: 'openLink', href }),
  providerAdmin: command => invoke({ method: 'providerAdmin', command }),
  fileQuery: query => invoke({ method: 'fileQuery', query }),
  fileAction: action => invoke({ method: 'fileAction', action }),
  nameSession: (sessionId, title) => invoke({ method: 'nameSession', sessionId, title }),
  sessionInfo: sessionId => invoke({ method: 'sessionInfo', sessionId }),
  mergeReview: ({ artifactId: turnId, targetHead, head }) => invoke({ method: 'mergeReview', turnId, targetHead, head }),
  turnGit: (sessionId, turnId, git) => invoke({ method: 'turnGit', sessionId, turnId, git }),
  repositories: () => invoke({ method: 'repositories' }),
  projects: edit => invoke({ method: 'projects', edit }),
  testModels: (service, key) => invoke({ method: 'testModels', service, key }),
  modelSettings: edit => invoke({ method: 'modelSettings', edit }),
  devices: action => invoke({ method: 'devices', action }),
  reconnect: () => invoke({ method: 'watchSessions' }),
  onSessions(listener) {
    const receive = (_event: IpcRendererEvent, json: string) => listener(JSON.parse(json))
    ipcRenderer.on('sessions', receive)
    void invoke({ method: 'watchSessions' })
    return () => { ipcRenderer.removeListener('sessions', receive) }
  },
  sessionAction: action => invoke({ method: 'sessionAction', action }),
  showTree: turns => invoke({ method: 'showTree', turns }),
  showSession: (session, reset) => invoke({ method: 'showSession', session, reset }),
  answer: (session, decision, answer) => invoke({ method: 'answer', session, decision, answer }),
  worktree: (session, action, preview) => invoke({ method: 'worktree', session, action, preview }),
  moreHistory: (session, from) => invoke({ method: 'moreHistory', session, from }),
  readOutput: (session, command) => invoke({ method: 'readOutput', session, command }),
  diff: (session, turn) => invoke({ method: 'diff', session, turn }),
  onPanel(listener) {
    const remove = listen('panel', listener)
    void invoke({ method: 'ready', language: document.documentElement.lang })
    return remove
  },
  showPanel: panel => invoke({ method: 'showPanel', panel }),
  quit: () => invoke({ method: 'quit' }),
  dictate: () => invoke({ method: 'dictate' }),
  pageError: (name, stack) => invoke({ method: 'pageError', name, stack }),
  preferences: (policy, worktrees, masterCopies) => invoke({ method: 'preferences', policy, worktrees, masterCopies }),
  storage: reclaim => invoke({ method: reclaim ? 'reclaim' : 'storage' }),
  awayActivity: () => invoke({ method: 'awayActivity' }),
  onReturn: listener => listen('returned', listener),
  selectProject: path => invoke({ method: 'selectProject', path }),
  providerPath: (driver, path) => invoke({ method: 'providerPath', driver, path }),
  finishWelcome: () => invoke({ method: 'finishWelcome' }),
  saveShortcut: value => invoke({ method: 'saveShortcut', value }),
  setLogin: value => invoke({ method: 'setLogin', value }),
  mute: (project, value) => invoke({ method: 'mute', project, value }),
  integrationPaths: () => invoke({ method: 'integrationPaths' }),
  registerMcp: driver => invoke({ method: 'registerMcp', driver }),
  detect: driver => invoke({ method: 'detect', driver }),
  listPreferences: (patch, seed) => invoke({ method: 'listPreferences', patch, seed }),
  publishPhoneCatalog: catalog => invoke({ method: 'publishPhoneCatalog', catalog }),
  remoteStatus:()=>invoke({method:'remoteStatus'}),
  remoteDisconnect:()=>invoke({method:'remoteDisconnect'}),
  remoteSendFiles:()=>invoke({method:'remoteSendFiles'}),
  remoteConfig:patch=>invoke({method:'remoteConfig',patch}),
  remoteAuthorize:(deviceId,allowed)=>invoke({method:'remoteAuthorize',deviceId,allowed}),
  remoteRequestPermission:permission=>invoke({method:'remoteRequestPermission',permission}),
  onRemoteStatus:listener=>listen('remoteStatus',listener),
  phoneSettings: address => invoke({ method: 'phoneSettings', address }),
  sleepSettings: change => invoke({ method: 'sleepSettings', change }),
  startPair: (address, copied) => invoke({ method: 'startPair', address, copied }),
  confirmPair: code => invoke({ method: 'confirmPair', code }),
  cancelPair: () => invoke({ method: 'cancelPair' }),
  onPair: listener => listen('pair', listener),
  checkUpdate: () => invoke({ method: 'checkUpdate' }),
  installUpdate: () => invoke({ method: 'installUpdate' }),
  setLanguage: language => invoke({ method: 'setLanguage', language }),
  readActivity: () => invoke({ method: 'readActivity' }),
  quickNotices: () => invoke({ method: 'quickNotices' }),
  onQuickNotices: listener => listen('quickNotices', listener),
  notices: () => invoke({ method: 'notices' }),
  answerNotice: (resultId, answer) => invoke({ method: 'answer', resultId, answer }),
  markRead: resultId => invoke({ method: 'markRead', resultId }),
  onPreferences: listener => listen('preferences',listener),
  workflowsList: () => invoke({ method: 'workflowsList' }),
  workflowSave: workflow => invoke({ method: 'workflowSave', workflow }),
  workflowDelete: id => invoke({ method: 'workflowDelete', id }),
  onWorkflowsChanged: listener => listen('workflowsChanged', listener),
  triggerSettings: config => invoke({ method: 'triggerSettings', config }),
  triggerEvents: () => invoke({ method: 'triggerEvents' }),
  triggerDecide: (triggerId, revision, decision) => invoke({ method: 'triggerDecide', triggerId, revision, decision }),
  onTriggerChanged: listener => listen('triggerChanged', listener),
  onSettingsChanged: listener => listen('settingsChanged',listener),
  deleteSession: (sessionId,external) => invoke({method:'deleteSession',sessionId,external}),
  onNotices: listener => listen('notices', listener),
  terminal: (action, turnId) => invoke({ method: 'terminal', action, turnId }),
  onTerminal: listener => listen('terminal', listener),
  getSettings: () => invoke({ method: 'getSettings' }),
  preparePairing: () => invoke({ method: 'preparePairing' }),
  saveRelay: (address, password) => invoke({ method: 'saveRelay', address, password }),
  testRelay: () => invoke({ method: 'testRelay' }),
  revokeRelay: deviceId => invoke({ method: 'revokeRelay', deviceId }),
  copyRelayInstructions: () => invoke({ method: 'copyRelayInstructions' }),
  onRelay(listener) {
    const receive = (_event: IpcRendererEvent, json: string) => listener(JSON.parse(json))
    ipcRenderer.on('relay', receive)
    void invoke({ method: 'subscribeCounts' })
    return () => { ipcRenderer.removeListener('relay', receive) }
  },
  saveProviderKey: (provider, key) => invoke({ method: 'saveProviderKey', provider, key }),
  onService(listener) {
    const receive = (_event: IpcRendererEvent, json: string) => listener(JSON.parse(json))
    ipcRenderer.on('service', receive)
    return () => { ipcRenderer.removeListener('service', receive) }
  },
  onCounts(listener) {
    const receive = (_event: IpcRendererEvent, json: string) => listener(JSON.parse(json))
    ipcRenderer.on('counts', receive)
    void invoke({ method: 'subscribeCounts' })
    return () => { ipcRenderer.removeListener('counts', receive) }
  }
}
contextBridge.exposeInMainWorld('clef', api)
