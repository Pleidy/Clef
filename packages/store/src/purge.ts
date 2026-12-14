import type { DatabaseSync } from 'node:sqlite'
import type { Purge } from './ports.ts'

// Called inside the delete receipt's savepoint. Envelope IDs identify the issuer,
// while each reducer event can describe a different scheduled session.
export function purge(db: DatabaseSync, p: Purge, operationId:string) {
  const sessions = new Set(p.sessions), attempts = new Set(p.attempts), turns = new Set(p.turns)
  const tasks = new Set(p.tasks), runs = new Set(p.runs), effects = new Set(p.effects)
  const deliveries = new Set(p.deliveries), operations = new Set<string>()
  const features = new Set<string>(), retained = new Set<string>()
  const commands = new Set<string>(), attachments = new Set<string>(), shared = new Set<string>()
  const keys = new Set<string>()
  for (const [prefix, ids] of Object.entries({session:p.sessions, attempt:p.attempts, task:p.tasks,
    turn:p.turns, attachments:p.turns, worktree:p.turns, decision:p.decisions, resolved:p.decisions,
    effect:p.effects, delivery:p.deliveries, run:p.runs})) {
    for (const id of ids) keys.add(prefix + '/' + id)
  }
  const sharedMessages = new Set<string>()
  for (const row of db.prepare("SELECT state FROM projections WHERE key GLOB 'turn/*'").iterate()) {
    const {turn} = JSON.parse(String(row.state))
    if (turn && !sessions.has(turn.sessionId)) for (const m of turn.steers ?? []) sharedMessages.add(m.messageId)
  }
  const liveOperations = new Set<string>()
  const removeEvents: number[] = []
  const records: [number,string][] = []
  for (const row of db.prepare('SELECT seq,payload FROM events ORDER BY seq').iterate()) {
    const e = JSON.parse(String(row.payload))
    if (!e) continue
    if (e.type === 'operationRecorded') { records.push([Number(row.seq),e.operationId]); continue }
    const owned = sessions.has(e.session?.sessionId) || attempts.has(e.attempt?.attemptId) ||
      turns.has(e.turn?.turnId) || tasks.has(e.task?.taskId) || effects.has(e.effect?.effectId) ||
      attempts.has(e.decision?.request?.attemptId) || deliveries.has(e.delivery?.deliveryId) || turns.has(e.value?.turnId)
    if (!owned) {
      if (e.operationId) liveOperations.add(e.operationId)
      continue
    }
    for (const m of e.session?.messages ?? e.turn?.steers ?? []) {
      if (!sharedMessages.has(m.messageId)) keys.add('attachments/'+m.messageId)
    }
    if (e.kind === 'artifact') commands.add(e.value.artifactId)
    if (e.operationId) operations.add(e.operationId)
    removeEvents.push(Number(row.seq))
  }
  // A single reducer transition may also schedule surviving sessions.
  for (const id of liveOperations) operations.delete(id)
  for (const id of sharedMessages) keys.delete('attachments/'+id)

  for (const row of db.prepare('SELECT id,payload,operation_id FROM outbox').all()) {
    const v = JSON.parse(String(row.payload))
    const id = String(row.id)
    if (!effects.has(id) && !sessions.has(v?.sessionId) && !attempts.has(v?.attemptId)) continue
    db.prepare('DELETE FROM outbox WHERE id=?').run(id)
    if (id.startsWith('feature/')) { features.add(id); operations.add(String(row.operation_id)) }
  }
  for (const row of db.prepare('SELECT operation_id,target,result FROM receipts WHERE operation_id<>?').all(operationId)) {
    const value = JSON.parse(String(row.result))
    const r = value.wire?.result
    const members = r?.batchId && p.batches[r.batchId]
    if (sessions.has(r?.sessionId) && r.turnId && !sharedMessages.has(r.turnId)) keys.add('attachments/'+r.turnId)
    if (members?.length) {
      r.started = members.slice(0,64)
      r.more = members.length > 64
    } else if (members || operations.has(String(row.operation_id)) || sessions.has(String(row.target)) ||
      turns.has(String(row.target)) || sessions.has(r?.sessionId) || attempts.has(r?.attemptId) ||
      attempts.has(r?.decision?.attemptId) || turns.has(r?.turnId) || runs.has(r?.runId) ||
      deliveries.has(r?.delivery?.resultId) || sessions.has(r?.delivery?.sessionId)) {
      operations.add(String(row.operation_id))
      if (r?.ref?.startsWith('feature/')) features.add(r.ref)
      if (value.wire) value.wire.result = { status:'rejected', reason:'session-deleted' }
      delete value.content
      delete value.decision
      value.target = ''
      value.accepted = false
    } else {
      if (r?.ref) retained.add(r.ref)
      continue
    }
    db.prepare('UPDATE receipts SET target=?,result=? WHERE operation_id=?').run(value.target,JSON.stringify(value),row.operation_id)
  }
  for (const [seq,id] of records) if (operations.has(id)) removeEvents.push(seq)
  for (const id of operations) keys.add('operation/' + id)
  for (const key of features) if (!retained.has(key)) {
    keys.add(key)
    keys.add('restore/'+key)
  }
  for (const row of db.prepare("SELECT key,state FROM projections WHERE key GLOB 'nativeAgent/*' OR key GLOB 'attachments/*'").iterate()) {
    const key = String(row.key), v = JSON.parse(String(row.state))
    if (key.startsWith('nativeAgent/')) {
      if (turns.has(v.turnId)) keys.add(key)
    } else for (const ref of v) (keys.has(key) ? attachments : shared).add(ref)
  }
  const remaining = new Map<string,string>()
  for (const row of db.prepare("SELECT state FROM projections WHERE key GLOB 'attempt/*' ORDER BY rowid").iterate()) {
    const {attempt} = JSON.parse(String(row.state))
    if (attempt && !attempts.has(attempt.attemptId)) remaining.set(attempt.taskId,attempt.attemptId)
  }
  for (const row of db.prepare("SELECT key,state FROM projections WHERE key GLOB 'task/*'").all()) {
    const event = JSON.parse(String(row.state))
    const task = event.task
    if (task && attempts.has(task.currentAttemptId) && remaining.has(task.taskId)) {
      task.currentAttemptId = remaining.get(task.taskId)
      db.prepare('UPDATE projections SET state=? WHERE key=?').run(JSON.stringify(event),row.key)
    }
  }
  const drop = db.prepare('DELETE FROM projections WHERE key=?')
  for (const key of keys) drop.run(key)
  const keep = new Set(db.prepare('SELECT DISTINCT seq FROM projections UNION SELECT max(seq) FROM events').all().map(r=>Number(r.seq)))
  const erase = db.prepare('DELETE FROM events WHERE seq=?')
  const blank = db.prepare("UPDATE events SET session_id='',run_id='',parent_id=NULL,type='noop',payload=? WHERE seq=?")
  for (const seq of removeEvents) {
    if (keep.has(seq)) blank.run('{"type":"noop"}',seq)
    else erase.run(seq)
  }
  for (const id of attempts) {
    db.prepare('DELETE FROM ended_attempts WHERE attempt_id=?').run(id)
    db.prepare('DELETE FROM decisions WHERE attempt_id=?').run(id)
  }
  for (const id of deliveries) {
    db.prepare('DELETE FROM acknowledgements WHERE delivery_id=?').run(id)
    db.prepare('DELETE FROM deliveries WHERE id=?').run(id)
  }
  const owners = new Set([...keys,...sessions,...attempts,...turns])
  const cache = new Set([...commands].map(id=>'command/'+id))
  for (const owner of owners) {
    db.prepare('DELETE FROM cursors WHERE stream=? OR stream=?').run(owner,'inbox/'+owner)
    for (const row of db.prepare('DELETE FROM cache_refs WHERE owner=? RETURNING file_id').all(owner)) cache.add(String(row.file_id))
  }
  for (const id of cache) {
    db.prepare('DELETE FROM cache_files WHERE id=? AND NOT EXISTS (SELECT 1 FROM cache_refs WHERE file_id=?)').run(id,id)
    if (db.prepare('SELECT 1 FROM cache_refs WHERE file_id=?').get(id)) commands.delete(id.slice(8))
  }
  const files = Object.assign({},p.files,{commands:[...commands], attachments:[...attachments].filter(id=>!shared.has(id))})
  db.prepare('INSERT INTO projections VALUES (?,?,NULL)').run(p.cleanup,JSON.stringify(files))
  return [...operations]
}
