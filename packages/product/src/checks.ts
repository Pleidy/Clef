type Kind = 'test' | 'check' | 'types' | 'lint' | 'build' | 'package'
type Checks = 'passed' | 'failed' | 'not-run'
type Result = 'passed' | 'failed' | 'unknown'
type Command = { command: string; exitCode?: number | null; durationMs?: number; status?: string; network?: true }
type Evidence = Command & { result: Result }
type Failure = { kind: Kind | 'chain'; exitCode?: number | null; network?: true }
export type Verification = { checks: Checks; failure?: Failure; reason?: 'none' | 'partial' | 'untracked' | 'stale' | 'unknown' | 'failed'; evidence: Evidence[] }

// Tokenize without executing expansions. Quoted and unquoted pieces form one word.
export function tokens(line: string) {
  const pattern = /[ \t\r]+|#[^\n]*|(&&|\|\||[;&|\n()]|\d*>&\d+|(?:\d+|&)?>>?(?!\()|<<-?|<(?!\())|(?:[$<>]\([^()]*\)|[^\s;&|()<>"'\\$]+|\$|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S])+/g
  const result: { raw: string; word: string; op?: string; body?: string }[] = []
  let heredoc: typeof result[number] | undefined
  for (let match; (match = pattern.exec(line));) {
    const [raw, op] = match
    if (heredoc && op === '\n') {
      const end = (line + '\n').indexOf('\n' + heredoc.word + '\n', match.index)
      heredoc.body = line.slice(pattern.lastIndex, end < 0 ? line.length : end)
      if (end === -1) break
      pattern.lastIndex = end + heredoc.word.length + 2
      heredoc = undefined
    }
    if (/^[ \t\r#]/.test(raw)) continue
    const word = raw.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, single, double, escaped) =>
      single ?? double?.replace(/\\(["$`\\\n])/g, (_: string, ch: string) => ch === '\n' ? '' : ch) ?? escaped)
    result.push({ raw, op, word })
    if (result.at(-2)?.op?.startsWith('<<')) heredoc = result.at(-1)
  }
  return result
}

export function shellBody(command: string) {
  const line = command.trim()
  if (!/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s/.test(line)) return line
  const args = tokens(line)
  return args.length === 3 ? args[2]!.word : line
}

function executable(word = '') {
  return word.slice(word.lastIndexOf('/') + 1)
}

function category(args: string[]): Kind | 'edit' | undefined {
  if (args.some(arg => /^(?:--(?:version|help|list|listTests|collect-only|no-run|dry-run|showConfig|print-config)|-(?:version|list|showsdks|showBuildSettings|showdestinations))$/.test(arg))) return
  let i = 0
  if (/^(npx|bunx|uvx)$/.test(executable(args[i]))) {
    i++
    while (/^--(?:yes|no-install)$/.test(args[i]!)) i++
  }
  const script = /^(npm|pnpm|yarn|bun)(@[\d.]+)?$/.test(executable(args[i]))
  if (script) {
    i++
    while (args[i]?.startsWith('-')) i += /^(--filter|--prefix|-C)$/.test(args[i]!) ? 2 : 1
    if (/^(run|exec|x)$/.test(args[i]!)) i++
  }
  if (/^(uv|poetry)$/.test(executable(args[i])) && args[i+1] === 'run') i += 2
  if (/^python3?$/.test(executable(args[i])) && args[i+1] === '-m') i += 2
  const name = executable(args[i])
  const sub = args[i+1]
  if (sub === '-v' && args.length === i+2) return
  if (script) {
    if (/^(format|fmt)$/.test(name)) return args.includes('--check') ? 'lint' : 'edit'
    if (/(^|:)generate$/.test(name)) return 'edit'
    if (/^test(:|$)/.test(name)) return 'test'
    if (/^check(:|$)|:check$/.test(name)) return 'check'
    if (/^type-?check(:|$)/.test(name)) return 'types'
    if (/^lint(:|$)/.test(name)) return 'lint'
    if (/^build(:|$)/.test(name)) return 'build'
    if (/^package(:|$)/.test(name)) return 'package'
  }
  if (name === 'package.sh' || /^(ba|z)?sh$/.test(name) && executable(sub) === 'package.sh') return 'package'
  // A wrapper may source a local copy and keep the original path as $0.
  if (/^(ba|z)?sh$/.test(name) && sub === '-c' && /^(source|\.) "?\$1"?$/.test(args[i+2]!) &&
      executable(args[i+3]) === 'package.sh' && /^package(?:-[\w.-]+)?\.sh$/.test(executable(args[i+4]))) return 'package'
  const pair = name + ' ' + sub
  if (/^(vitest|jest|pytest)$/.test(name) || /^(node --test|(cargo|go|swift|make) test|make check)$/.test(pair)) return 'test'
  if (/^(tsc|vue-tsc)$/.test(name) || pair === 'cargo check') return 'types'
  if (/^(ruff format|cargo fmt)$/.test(pair) || name === 'black') return args.includes('--check') ? 'lint' : 'edit'
  if (pair === 'go fmt' || name === 'gofmt' && args.includes('-w')) return 'edit'
  if (/^(eslint|oxlint)$/.test(name) || /^(ruff check|cargo clippy|go vet)$/.test(pair)) return 'lint'
  if (/^(vite|cargo|go|swift|make) build$/.test(pair)) return 'build'
  if (name === 'xcodebuild') {
    if (args.some(arg => /^-(resolvePackageDependencies|help|exportArchive)$/.test(arg))) return
    if (args.includes('clean') && !args.some(arg => /^(build|test|archive)$/.test(arg))) return
    return args.includes('test') ? 'test' : 'build'
  }
}

function temporary(path: string, variables: Set<string>) {
  const variable = /^\$\{?(\w+)/.exec(path)?.[1]
  return /^(?:\/dev\/(?:null|std\w*)$|\/(?:private\/)?(?:tmp|var\/folders)(?:\/|$)|\$\(mktemp\b)|\.log$/.test(path) ||
    !!variable && (/tmp|temp/i.test(variable) || variables.has(variable))
}

function scriptWrites(body: string) {
  const locals = new Set<string>()
  const temp = (target: string) => /(?:^|["'`])\/(?:private\/)?(?:tmp|var\/folders)(?:\/|["'`])|\b(?:TMPDIR|mkdtemp(?:Sync)?|tempfile)\b/.test(target) ||
    target.match(/\b\w+\b/g)?.some(name => locals.has(name))
  for (const line of body.split(/[;\n]/)) {
    const assignment = /\b(\w+)\s*=\s*(.+)/.exec(line)
    if (assignment) {
      if (temp(assignment[2]!)) locals.add(assignment[1]!)
      else locals.delete(assignment[1]!)
    }
    const alias = /\bas\s+(\w+)\s*:/.exec(line)
    if (alias && temp(line)) locals.add(alias[1]!)
    for (const call of line.matchAll(/\b(write_text|write_bytes|writeFile(?:Sync)?|open|unlink(?:Sync)?|rename(?:Sync)?|shutil\.\w+|fs\.(?:promises\.)?rm(?:Sync)?)\s*\(|\.write\s*\(/g)) {
      const method = call[1] ?? 'write'
      const rest = line.slice(call.index + call[0].length)
      if (method === 'open' && !/(?:^|,)\s*(?:mode\s*=\s*)?['"][wa]/.test(rest)) continue
      const receiver = line.slice(0, call.index).split(/[;=]/).at(-1)!
      const [first, second] = rest.split(',')
      const onPath = /^(write|write_text|write_bytes)$/.test(method) ||
        /^(unlink|rename|open)$/.test(method) && receiver.endsWith('.') && !/\b(os|fs|promises)\.$/.test(receiver)
      const source = onPath ? receiver : first!
      const destination = onPath ? first! : second ?? ''
      if (!temp(method.startsWith('shutil.copy') ? destination : source)) return true
      if (/^(rename|shutil\.move)/.test(method) && !temp(destination)) return true
    }
  }
  return false
}

function edits(args: string[], variables: Set<string>, body?: string) {
  const name = executable(args[0])
  if (/^(python3?|node)$/.test(name)) {
    const flag = args.indexOf(name === 'node' ? '-e' : '-c')
    const script = flag >= 0 ? args[flag + 1] : body
    return !!script && scriptWrites(script)
  }
  if (/^(cp|mv|rm|tee)$/.test(name)) {
    const paths = args.slice(1).filter(arg => !arg.startsWith('-'))
    return (name === 'cp' ? paths.slice(-1) : paths).some(path => !temporary(path, variables))
  }
  return name === 'patch' ||
    /^(sed|perl)$/.test(name) && args.some(arg => /^-[a-zA-Z]*i/.test(arg)) ||
    name === 'git' && /^(?:apply|checkout(?! -b\b)|restore|stash pop|reset --hard|merge|cherry-pick)(?: |$)/.test(args.slice(1).join(' ')) ||
    (args.includes('--fix') || args.includes('--write')) && (!!category(args) || args.some(arg => executable(arg) === 'prettier'))
}

// Recognize only diagnostic wrappers which propagate a nonzero exit. Do not
// treat a trailing pipe, arbitrary fallback or a reassigned status as a retry.
function diagnosticsEnd(words: ReturnType<typeof tokens>, index: number) {
  const op = words[index]?.op
  if (op !== '||' && op !== ';') return
  const handler = op === '||'
  const capture = /^([A-Za-z_]\w*)=\$\?$/.exec(words[index+1]?.raw ?? '')
  if (handler ? words[index+1]?.raw !== '{' : !capture || words[index+2]?.op !== ';') return
  const start = index + (handler ? 2 : 3)
  let end = start
  while (end < words.length && end - start < 12 && words[end]?.op !== ';') end++
  const print = words.slice(start, end).map(word => word.raw).join(' ')
  if (!/^tail (?:-\d+ |-n \d+ )?["\w$./{}-]+(?: \| cut -c\d+-\d+)?$/.test(print) || words[end+1]?.raw !== 'exit') return
  const code = words[end+2]?.raw
  if (handler) {
    if (/^[1-9]$/.test(code ?? '') && words[end+3]?.op === ';' && words[end+4]?.raw === '}') return end+4
  } else if (end+3 === words.length && (code === '$' + capture![1] || code === '"$' + capture![1] + '"')) return end+2
}

export function commandInfo(command: string): { stages: ('edit' | Kind)[]; unsafe: boolean; chain: boolean; command: string } {
  const words = tokens(shellBody(command).trimEnd())
  const stages: ('edit' | Kind)[] = []
  const display: string[] = [], checks: string[] = []
  const variables = new Set<string>()
  let args: string[] = [], segment: string[] = []
  let body: string | undefined
  let chain = false, unsafe = false, pipefail = false, errexit = false, redirected = false
  for (let i = 0; i <= words.length; i++) {
    const token = words[i]
    const op = token?.op
    if (token && !op) {
      const assignment = (!args.length || args[0] === 'export') && /^(\w+)=(.*)$/s.exec(token.word)
      for (const sub of token.raw.replace(/'[^']*'/g, '').matchAll(/([$<>])\(([^()]*)\)/g)) {
        const inner = commandInfo(sub[2]!)
        stages.push(...inner.stages)
        if (inner.stages.some(stage => stage !== 'edit')) {
          checks.push(inner.command)
          if (!assignment || args.length || sub[1] !== '$' || inner.unsafe || words[i+1] && !words[i+1]?.op) unsafe = true
        }
      }
      if (assignment) {
        if (temporary(assignment[2]!, variables)) variables.add(assignment[1]!)
        else variables.delete(assignment[1]!)
        continue
      }
      display.push(token.raw)
      if (!args.length) {
        const name = executable(token.word)
        if (name === 'env') {
          while (words[i+1]?.word === '-u' && words[i+2]) display.push(words[++i]!.raw, words[++i]!.raw)
          continue
        }
        if (name === 'timeout' && words[i+1]) { display.push(words[++i]!.raw); continue }
        if (name === 'time') continue
      }
      segment.push(token.raw)
      args.push(token.word)
      continue
    }
    if (op) display.push(op)
    if (op?.includes('>&')) continue
    if (op && (op.endsWith('>') || op.startsWith('<'))) {
      const target = words[++i]
      if (target) {
        display.push(target.raw)
        if (op.startsWith('<<')) body = target.body
        if (op.endsWith('>') && !temporary(target.word, variables)) redirected = true
      }
      continue
    }
    const kind = category(args)
    if (checks.length && args.length) chain = true
    if (redirected || kind === 'edit' || edits(args, variables, body)) stages.push('edit')
    if (kind && kind !== 'edit') {
      stages.push(kind)
      checks.push(kind === 'package' && args[1] === '-c' ? 'bash scripts/package.sh' : segment.join(' '))
    }
    if (args[0] === 'set') {
      for (const [index, flag] of args.entries()) {
        if (!/^[-+]/.test(flag)) continue
        const option = flag.endsWith('o') && args[index + 1]
        if (flag.includes('e') || option === 'errexit') errexit = flag.startsWith('-')
        if (option === 'pipefail') pipefail = flag.startsWith('-')
      }
    }
    const skip = kind && kind !== 'edit' ? diagnosticsEnd(words, i) : undefined
    if (skip != null) i = skip
    else if (!errexit && (op === ';' || op === '\n') && checks.length || op === '||' || op === '&' ||
      op === '|' && checks.length > 0 && !pipefail) unsafe = true
    args = []
    segment = []
    body = undefined
    redirected = false
  }
  const text = checks.length ? checks.join(' && ') : display.join(' ')
  return { stages, unsafe, chain, command: text.replace(/\s+/g, ' ').trim().slice(0, 200) }
}

export function verification(events: ('edit' | Command)[]): Verification {
  const evidence: Evidence[] = []
  const latest = new Map<Kind, { edit: number; result: Result; failure?: Failure; group?: Set<Kind> }>()
  let edit = 0
  for (const event of events) {
    if (event === 'edit') { edit++; continue }
    const { stages, command, unsafe, chain } = commandInfo(event.command)
    const result = unsafe || event.status === 'running' || event.status === 'inProgress' || event.status === 'declined' || event.exitCode == null
      ? 'unknown' : event.exitCode !== 0 || event.status === 'failed' ? 'failed' : 'passed'
    const kinds = new Set(stages.filter(stage => stage !== 'edit'))
    if (kinds.size) evidence.push({ ...event, command, result })
    for (const kind of stages) {
      if (kind === 'edit') { edit++; continue }
      // One failing exit covers the chain. A retry resolves only its own category.
      if (result === 'unknown' && latest.get(kind)?.result === 'failed') continue
      const prior = latest.get(kind)?.group
      if (prior && prior !== kinds) {
        for (const other of prior) latest.set(other, { edit: latest.get(other)!.edit, result: 'unknown' })
      }
      const failure: Failure | undefined = result === 'failed'
        ? { kind: chain || kinds.size > 1 ? 'chain' : kind, exitCode: event.exitCode, network: event.network } : undefined
      latest.set(kind, { edit, result, failure, group: result === 'failed' && kinds.size > 1 ? kinds : undefined })
    }
  }
  if (!edit) return { checks: 'not-run', evidence }
  const values = [...latest.values()]
  const failure = values.find(v => v.failure)?.failure
  if (failure) return { checks: 'failed', evidence, reason: 'failed', failure }
  const reason = !values.length ? 'none' : values.every(v => v.edit !== edit) ? 'stale'
    : values.some(v => v.edit !== edit) ? 'partial' : values.some(v => v.result === 'unknown') ? 'unknown' : undefined
  return { checks: reason ? 'not-run' : 'passed', evidence, reason }
}

type Translate = (zh: string, en: string) => string
export function checkFailure(verification: Verification | undefined, t: Translate) {
  const failure = verification?.failure
  if (!failure) return t('没有记录具体失败步骤，请查看本轮执行过程。', 'No specific failure recorded. See the activity for this turn.')
  const label = {
    test: t('测试', 'Tests'), types: t('类型检查', 'Type check'), lint: t('代码规范检查', 'Lint'),
    check: t('项目检查', 'Project check'), build: t('构建', 'Build'), package: t('打包', 'Packaging'),
    chain: t('组合命令', 'Command chain'),
  }[failure.kind]
  const reason = failure.network ? t('检测到网络连接错误', 'Network error detected')
    : failure.kind === 'chain' ? t('无法确定具体失败步骤', 'Failing step unknown') : ''
  const code = failure.exitCode == null ? '' : t('退出码 ', 'Exit code ') + failure.exitCode
  return [label, reason, code].filter(Boolean).join(' · ')
}

export function checkReason(reason: Verification['reason'], t: Translate) {
  switch (reason) {
    case 'none': return t('改动后没有识别到检查命令', 'No check commands recognized after edits')
    case 'partial': return t('改动后只重跑了部分检查', 'Only some checks reran after edits')
    case 'untracked': return t('检查点有改动，无法确认改动时间', 'Checkpoint changes found with unknown edit time')
    case 'stale': return t('验证后又改了文件', 'Files changed after verification')
    case 'unknown': return t('检查结果不明', 'Check result unknown')
    case 'failed': return t('检查未通过', 'Checks failed')
  }
}

export function checkLabel(value: Checks | 'check-failed' | 'completed' | 'unverified' | 'external' | 'decision' | 'unknown' | undefined, t: Translate) {
  switch (value) {
    case 'completed': return t('已完成', 'Completed')
    case 'external': return t('等外部', 'Waiting on external input')
    case 'decision': return t('等决定', 'Waiting for a decision')
    case 'passed': return t('验证通过', 'Passed')
    case 'check-failed': return t('验证失败', 'Checks failed')
    case 'failed': return t('失败', 'Failed')
    case 'not-run': case 'unverified': return t('未验证', 'Unverified')
    case 'unknown': return t('结果不明', 'Unknown result')
    default: return t('未知', 'Unknown')
  }
}

export function handoffStatus(work: string, checks: string | undefined, summary: string, changed: boolean) {
  const line = summary.trimEnd().split('\n').at(-1)!.replaceAll('**', '').trim()
  const report = /^(?:状态|status)\s*[:：]\s*(已完成|completed|done|未验证|unverified|等外部|waiting (?:on|for) external(?: input)?|external|等决定|waiting (?:on|for) (?:a )?decision|decision|失败|failed)(?:\s*[·—-]\s*(.+))?$/i.exec(line)
  const label = report?.[1] ?? ''
  const status = work === 'failed' || checks === 'failed' || /失败|failed/i.test(label) ? 'failed'
    : /等外部|external/i.test(label) ? 'external' : /等决定|decision/i.test(label) ? 'decision'
    : /未验证|unverified/i.test(label) || (changed && checks !== 'passed') ? 'unverified' : 'completed'
  return { status, reason: /已完成|completed|done/i.test(label) || (status === 'failed' && !/失败|failed/i.test(label)) ? undefined : report?.[2] } as const
}
