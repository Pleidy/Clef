import { expect, it } from 'vitest'
import { checkReason, handoffStatus, shellBody, verification } from '../src/checks.ts'

const ok = (command: string) => ({ command, exitCode: 0 })
const fail = (command: string) => ({ command, exitCode: 1 })
const edit = 'edit' as const
const cases: [string, Parameters<typeof verification>[0], string, string?][] = [
  ['no edits', [fail('pytest')], 'not-run'],
  ['no checks', [edit, ok('git status')], 'not-run', 'none'],
  ['stale', [edit, ok('vitest'), edit], 'not-run', 'stale'],
  ['check before first edit', [ok('vitest'), edit], 'not-run', 'stale'],
  ['separate kinds', [edit, fail('pytest'), ok('eslint .')], 'failed', 'failed'],
  ['retry', [edit, fail('pytest'), ok('pytest')], 'passed'],
  ['zsh chain', [edit, ok("/bin/zsh -lc 'cd app && npm run lint && npm test'")], 'passed'],
  ['chain failure', [edit, fail('pnpm test && pnpm run build')], 'failed', 'failed'],
  ['retry one kind', [edit, fail('pnpm test && pnpm build'), ok('pnpm test')], 'not-run', 'unknown'],
  ['retry last kind', [edit, fail('pnpm test && pnpm build'), ok('pnpm build')], 'not-run', 'unknown'],
  ['retry both', [edit, fail('pnpm test && pnpm build'), ok('pnpm test'), ok('pnpm build')], 'passed'],
  ['one kind fails', [edit, fail('cd app && pnpm test && pytest'), ok('pnpm build')], 'failed', 'failed'],
  ['cargo check is types', [edit, fail('cargo check'), ok('tsc')], 'passed'],
  ['partial', [ok('pnpm lint && pnpm test'), edit, ok('pnpm test')], 'not-run', 'partial'],
  ['all after edit', [ok('pnpm lint && pnpm test'), edit, ok('pnpm test && pnpm lint')], 'passed'],
  ['heredoc input only', [ok("cat <<'END'\npnpm test\nEND")], 'not-run'],
  ['heredoc text', [ok("cat > file <<'END'\npnpm test\nEND")], 'not-run', 'none'],
  ['after heredoc', [ok("cat > file <<'END'\npnpm build\nEND\npnpm test")], 'passed'],
  ['shell first', [ok('cp a b && pnpm test')], 'passed'],
  ['shell last', [ok('pnpm test && cp a b')], 'not-run', 'stale'],
  ['shell between', [ok('pnpm lint && cp a b && pnpm test')], 'not-run', 'partial'],
  ['fix', [ok('eslint --fix .')], 'passed'],
  ['write', [ok('pnpm lint --write')], 'passed'],
  ['pipefail', [edit, ok('set -o pipefail; pytest | tee output.log')], 'passed'],
  ['pipe', [edit, ok('pytest | tail')], 'not-run', 'unknown'],
  ['pipe failure', [edit, fail('pytest | tail')], 'not-run', 'unknown'],
  ['ignored', [edit, ok('go test ./... || true')], 'not-run', 'unknown'],
  ['suffix', [edit, ok('make check; echo done')], 'not-run', 'unknown'],
  ['background', [edit, ok('npm test &')], 'not-run', 'unknown'],
  ['running', [edit, { ...ok('pnpm lint'), status: 'running' }], 'not-run', 'unknown'],
  ['no exit', [edit, { command: 'yarn build' }], 'not-run', 'unknown'],
  ['latest unknown', [edit, ok('cargo test'), { command: 'cargo test' }], 'not-run', 'unknown'],
  ['all latest', [edit, fail('tsc'), ok('eslint'), ok('tsc')], 'passed'],
]
it.each(cases)('%s', (_, events, checks, reason) => {
  const result = verification(events)
  expect(result.checks).toBe(checks)
  expect(result.reason).toBe(reason)
  if (reason === 'unknown' && events.length <= 2) expect(result.evidence.at(-1)?.result).toBe('unknown')
})
it.each(['npm test', 'pnpm run test:unit', 'yarn lint', 'bun run typecheck', 'npx vitest run', 'jest',
  'python -m pytest', 'cargo test', 'cargo check', 'go test ./...', 'go build', 'swift test', 'swift build',
  'xcodebuild -scheme App test', 'tsc --noEmit', 'eslint .', 'oxlint', 'ruff check', 'make test', 'make check'])('recognizes %s', command => {
  expect(verification([edit, ok(command)])).toMatchObject({ checks: 'passed', evidence: [{ command, result: 'passed' }] })
})
it.each([
  ['succeeded', 'not-run', false, 'ok', 'completed'],
  ['succeeded', 'not-run', true, '状态：已完成', 'unverified'],
  ['succeeded', 'passed', true, '**状态：等外部 · 服务维护**', 'external'],
  ['succeeded', 'passed', true, '**Status:** Waiting for a decision · scope', 'decision'],
  ['succeeded', 'passed', true, 'Status: Unverified', 'unverified'],
  ['succeeded', 'passed', true, '状态：失败', 'failed'],
  ['succeeded', 'failed', true, '状态：等决定', 'failed'],
  ['failed', 'passed', true, 'Status: Completed', 'failed'],
  ['succeeded', 'passed', true, '状态：失败\n已修复', 'completed'],
] as const)('handoff %s %s %s %s', (work, checks, changed, text, expected) => {
  expect(handoffStatus(work, checks, text, changed).status).toBe(expected)
})

const commands = [
  'pnpm typecheck', 'pnpm version:check', 'pnpm check:boundaries', 'pnpm check:protocol', 'pnpm check:artifacts',
  'npm run check', 'pnpm --filter a test', 'pnpm --filter a typecheck', 'pnpm --filter a build', 'pnpm --filter a run build',
  'pnpm --filter a test:e2e', 'pnpm --filter a --filter b exec vitest', 'pnpm -r test', 'pnpm -C app test',
  'npm --prefix app test', 'pnpm exec tsc --noEmit', 'npx --yes pnpm@10.34.10 exec vitest',
  'npx --yes pnpm@10.34.10 --filter a test', 'npx --no-install vitest', 'env -u A -u B pnpm test', 'env A=1 pnpm test',
  'A="x y" pnpm test', 'timeout 600 pnpm test', 'time pnpm test', './bin/vitest run', './bin/oxlint --threads=1 .',
  './bin/tsc --noEmit', './bin/python -m pytest -q', 'uv run pytest', 'poetry run pytest', 'node --test', 'swift build',
  'go build ./...', '(pnpm test)', 'cd app && (pnpm test && pnpm build) > result.log 2>&1', 'ruff format --check',
]
it.each(commands)('checks archived shell forms of %s', command => {
  for (const line of ["/bin/bash -lc '" + command + "'", '/bin/bash -lc "' + command.replaceAll('"', '\\"') + '"',
    "/bin/bash -lc 'cd '\"'\"'app'\"'\"' && " + command + "'"]) {
    const v = verification([edit, ok(line)])
    expect(v.checks, line).toBe('passed')
    expect(v.evidence[0]?.command).not.toMatch(/bash -lc|A=|x y/)
  }
})
it.each(['sh', '/bin/sh', 'bash', '/bin/bash', 'zsh', '/bin/zsh'])('decodes %s arguments', shell => {
  for (const flag of ['-c', '-lc']) {
    expect(shellBody(shell + ' ' + flag + ' "pytest \\"a\\$b\\`c\\\\d\\""')).toBe('pytest "a$b`c\\d"')
  }
})
it.each(['--version', '-v', '--help', '--list', '--listTests', '--collect-only', '--no-run', '--dry-run', '--showConfig',
  '--print-config'].map(flag => 'pnpm exec vitest ' + flag).concat(['-version', '-list', '-showsdks', '-showBuildSettings',
  '-showdestinations'].map(flag => 'xcodebuild ' + flag), ['ruff format .']))('ignores %s', command => {
  expect(verification([edit, ok(command)])).toEqual({ checks: 'not-run', reason: 'none', evidence: [] })
})
it.each(['sed -i s/a/b/ f', 'perl -pi -e s/a/b/ f', 'tee f', 'cp a b', 'mv a b', 'rm f', 'git apply diff',
  'git checkout main', 'git restore f', 'git stash pop', 'git reset --hard', 'git merge other', 'git cherry-pick rev',
  'patch -p1 < diff', 'echo a > file', 'echo b >> file'])('counts %s as an edit', command => {
  expect(verification([ok(command)]).reason).toBe('none')
})
it.each(['/dev/null', '/dev/stderr', '/dev/stdout', '/tmp/a', '/private/tmp/a', '$TMPDIR/a', 'test.log'])('ignores output to %s', path => {
  expect(verification([ok('pnpm test > ' + path)])).toMatchObject({ checks: 'not-run', evidence: [{ result: 'passed' }] })
})
it('keeps evidence short, single-line and free of initial assignments', () => {
  const v = verification([ok('/bin/bash -lc \'A="x y" B=1 pnpm test "a\nb" ' + 'z'.repeat(250) + "'")])
  expect(v.evidence[0]?.command).toBe(('pnpm test "a b" ' + 'z'.repeat(250)).slice(0, 200))
  expect(checkReason('none', zh => zh)).toBe('改动后没有识别到检查命令')
  expect(checkReason('partial', zh => zh)).toBe('改动后只重跑了部分检查')
})

it.each([
  "python3 - <<'PY'\nPath('a').write_text('text')\nPY",
  "python -c \"Path('a').write_bytes(b'x')\"",
  "python -c \"open('a', 'w')\"",
  "python3 -c \"open(name, mode='a')\"",
  "python -c 'stream.write(data)'",
  "python -c 'shutil.copy(src, dest)'",
  "python -c 'os.unlink(name)'",
  "python -c 'source.rename(target)'",
  "node - <<'JS'\nfs.writeFile('a', data)\nJS",
  "node -e 'fs.writeFileSync(name, data)'",
  "node --input-type=module -e 'fs.rm(name)'",
  "node -e 'fs.renameSync(src, dest)'",
  "node -e 'fs.unlinkSync(name)'",
  "python3 - <<'PY'\nPath('/tmp/a').write_text('a')\nPath('b').write_text('b')\nPY",
  "node -e \"fs.writeFileSync('/tmp/a', data); fs.writeFileSync('b', data)\"",
  'ruff format .', 'cargo fmt', 'gofmt -w file.go', 'go fmt ./...', 'black .',
  'npm run format', 'pnpm --filter pkg fmt', 'yarn schema:generate', 'bun run generate', 'uvx ruff format',
  'rm /tmp/a src/a', 'cp /tmp/a src/a', 'mv src/a /tmp/a', 'mv /tmp/a src/a', 'tee /tmp/a src/a',
])('invalidates earlier checks after %s', command => {
  expect(verification([edit, ok('pnpm test'), ok(command)])).toMatchObject({ checks: 'not-run', reason: 'stale' })
})

it.each([
  "python3 - <<'PY'\nPath('/tmp/a').write_text('text')\nPY",
  "python -c \"with open('/tmp/log', 'a') as f: f.write(data)\"",
  "python3 - <<'PY'\nwith tempfile.TemporaryDirectory() as d:\n  (Path(d) / 'a').write_bytes(data)\nPY",
  "node -e 'fs.writeFileSync(process.env.TMPDIR + name, data)'",
  "node - <<'JS'\nconst d = fs.mkdtempSync(prefix)\nfs.writeFileSync(join(d, name), data)\nJS",
  'python -c "print(open(name, \'r\').read())"', 'git checkout -b topic', 'git switch -c topic',
  'rm -rf /tmp/a /private/tmp/b /var/folders/c /private/var/folders/d', 'rm "$tmp" "$TMP_DIR" "${tmpdir}/x"',
  'rm "$temp_file" "$myTmp"', 'cp src/a /tmp/a', 'mv /tmp/a "$TMPDIR/b"', 'tee /var/folders/out a.log',
  'echo a >> /private/var/folders/out', 'dir=$(mktemp -d); rm -rf "$dir"',
  'logfile="/tmp/results"; echo a > "$logfile"', 'base=/private/tmp/foo; cp src/a "${base}/a"',
  'xcodebuild clean', 'xcodebuild -resolvePackageDependencies', 'xcodebuild -help', 'xcodebuild -exportArchive',
])('does not treat %s as an edit or check', command => {
  expect(verification([ok(command)])).toEqual({ checks: 'not-run', evidence: [] })
})

it.each(['uvx pytest', 'uvx ruff check .', 'cargo fmt --check', 'ruff format --check', 'black --check .',
  'xcodebuild clean build'])('recognizes check mode %s', command => {
  expect(verification([edit, ok(command)]).checks).toBe('passed')
})

it.each([
  ['export X=1; unset Y; cd app && tsc --noEmit && pnpm test', 'tsc --noEmit && pnpm test'],
  ['set -eu\ncd app\nA="x y" tsc --noEmit > report.log\npnpm test\necho done', 'tsc --noEmit && pnpm test'],
  ['env -u X B=1 pnpm test | tee result.log', 'pnpm test'],
  ['out=$(pnpm test)', 'pnpm test'],
  ['cat <(pnpm test)', 'pnpm test'],
])('retains just the check segments in %s', (command, expected) => {
  expect(verification([ok(command)]).evidence[0]?.command).toBe(expected)
})

it.each([
  ['set -e; pnpm test; echo done', 'passed'],
  ['set -eu\npnpm test\necho done', 'passed'],
  ['set -euo pipefail; pnpm test | tee a.log; echo done', 'passed'],
  ['set -eo pipefail\npnpm test | tail\necho done', 'passed'],
  ['set -o errexit; pnpm test; echo done', 'passed'],
  ['set -o pipefail -ue; pnpm test | tail; echo done', 'passed'],
  ['set -e; pnpm test || true', 'unknown'],
  ['set -eu; pnpm test &', 'unknown'],
  ['set -e; pnpm test | tail', 'unknown'],
  ['set -e; set +e; pnpm test; echo done', 'unknown'],
  ["/bin/bash -lc 'pnpm test\n'", 'passed'],
  ['echo $(pnpm test)', 'unknown'],
  ['echo "$(pnpm test)"', 'unknown'],
  ['cat <(pnpm test)', 'unknown'],
  ['out=$(pnpm test)', 'passed'],
  ['out=$(pnpm test) echo done', 'unknown'],
])('evaluates shell exit status for %s', (command, expected) => {
  const result = verification([edit, ok(command)])
  expect(result.evidence[0]?.result).toBe(expected)
  expect(result.checks).toBe(expected === 'passed' ? 'passed' : 'not-run')
})

it('only trusts diagnostic tails which preserve the command exit code', () => {
  const preserved = 'pnpm test > tests.log 2>&1; code=$?; tail -10 tests.log | cut -c1-180; exit $code'
  expect(verification([edit, ok(preserved)]).checks).toBe('passed')
  expect(verification([edit, fail(preserved)]).failure?.kind).toBe('test')
  expect(verification([edit, ok(preserved.replace('$code', '$other'))]).reason).toBe('unknown')
  expect(verification([edit, ok(preserved.replace('exit', 'code=0; exit'))]).reason).toBe('unknown')
  expect(verification([edit, fail('pnpm test && ./deploy.sh')]).failure?.kind).toBe('chain')
})

const packaging = 'set -e; pnpm check:artifacts > artifacts.log 2>&1; bash scripts/package.sh > package.log 2>&1; tail package.log'
const retry = `set -e; echo checksum | shasum -a 256 -c -; bash -c 'source "$1"' "$PWD/scripts/package.sh" "$m/package-local.sh" > "$m/local.log" 2>&1 || { tail -10 "$m/local.log" | cut -c1-170; exit 1; }; tail -7 "$m/local.log"`
it('does not blame the artifact check for a failed chain after packaging succeeds', () => {
  const result = verification([edit, fail(packaging), ok(retry)])
  expect(result).toMatchObject({ checks: 'not-run', reason: 'unknown', evidence: [
    { command: 'pnpm check:artifacts && bash scripts/package.sh', result: 'failed' },
    { command: 'bash scripts/package.sh', result: 'passed' },
  ] })
  expect(verification([edit, fail(packaging), ok('xcodebuild build')]).checks).toBe('failed')
  expect(verification([edit, fail(packaging), ok(retry), ok('pnpm check:artifacts')]).checks).toBe('passed')
  expect(verification([edit, fail('pnpm test'), ok(retry)]).checks).toBe('failed')
  expect(verification([edit, fail(packaging), ok('bash scripts/package.sh || true')]).checks).toBe('failed')
})
