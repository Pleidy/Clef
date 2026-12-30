// Run after building the engine and desktop. Everything, including CLI integration files, lives in this HOME.
import assert from 'node:assert/strict'
import { occlude } from './occlude.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import { desktopSocketPath } from '@clef/wire'
import { LocalEngine } from '@clef/client-runtime/local'
import { ProcessRegistry } from '@clef/host/ownership'
import { dataVariable } from '@clef/product'
import { supervise } from '@clef/updater'
import { integrations } from '../../../packages/integrations/src/index.ts'
import product from '../../../package.json' with { type: 'json' }

assert.equal(process.versions.node, product.engines.node)
const executablePath = createRequire(import.meta.url)('electron')
const registry = new ProcessRegistry('desktop-management')
using temp = mkdtempDisposableSync('/tmp/management-')
const home = temp.path
const project = join(home, 'Atlas')
const data = join(home, 'data')
const bin = join(home, '.local/bin')
const remote = join(home, 'origin.git')
for (const dir of [project, data, bin]) mkdirSync(dir, { recursive: true })
mkdirSync(join(data, 'providers/codex'), { recursive: true })
writeFileSync(join(data, 'providers/codex/models_cache.json'), JSON.stringify({ models: [
  { slug: 'gpt-5', visibility: 'list', default_reasoning_level: 'medium',
    supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].map(effort => ({ effort })) }
] }))
const env = { HOME: home, TMPDIR: home, PATH: [dirname(process.execPath), bin, '/usr/bin', '/bin'].join(':'), [dataVariable]: data }
Object.assign(process.env, env)
const git = (...args) => execFileSync('git', args, { cwd: project, env, encoding: 'utf8' }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'UI test')
git('config', 'user.email', 'test@localhost')
writeFileSync(join(project, 'colors.ts'), 'export const theme = "dark"\n')
git('add', 'colors.ts')
git('commit', '-qm', 'initial')
git('init', '-q', '--bare', remote)
git('remote', 'add', 'origin', remote)
const mock = (name, code) => writeFileSync(join(bin, name), code, { mode: 0o700 })
mock('claude', '#!/bin/sh\nexit 1\n')
mock('code', '#!/bin/sh\necho "$@" > "$HOME/editor"\n')
mock('gh', '#!/bin/sh\ncase "$1" in --version) echo test;; repo) echo main;; pr) echo https://example.invalid/atlas/pull/42;; esac\n')
mock('codex', '#!' + process.execPath + '\n' + `
const { appendFileSync, writeFileSync } = require('node:fs')
appendFileSync(${JSON.stringify(join(home, 'pids'))}, process.pid + ' ' + process.ppid + ' ')
if (process.argv[2] === '--version') { console.log('Codex 0.177.3'); process.exit() }
if (process.argv[2] === 'login') { console.log('Logged in using ChatGPT'); process.exit() }
const send = data => console.log(JSON.stringify(data))
const threadId = 'thread-' + process.pid
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id, params } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: {} })
  if (method === 'thread/start') send({ id, result: { thread: { id: threadId, turns: [] } } })
  if (method !== 'turn/start') return
  const turnId = 'test-' + params.clientUserMessageId
  const notify = (method, data) => send({ method, params: { threadId, turnId, ...data } })
  notify('turn/started', { turn: { id: turnId } })
  const generate = params.input[0].text.startsWith('请根据')
  if (!generate) writeFileSync('colors.ts', 'export const theme = "system"\\nexport const accent = "#6359de"\\n')
  notify('item/completed', { item: { type: 'agentMessage', id: 'answer', text: generate ? 'Follow system appearance' : '已添加主题色并跟随系统外观。' } })
  notify('turn/completed', { turn: { id: turnId, status: 'completed' } })
})
`)
const json = file => JSON.parse(readFileSync(join(data, file), 'utf8'))
const phone = existsSync('src/extensions/phone')
const catalog = () => json('phones.json').catalog
writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboarded: true, providerKeys: {}, providerPaths: { codex: join(bin, 'codex'), claude: join(bin, 'claude') } }))
writeFileSync(join(home, 'test.mjs'), `
import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
os.networkInterfaces = () => ({ test: [{ family: 'IPv4', address: '127.0.0.1', internal: false }] })
syncBuiltinESMExports()
await import(${JSON.stringify(new URL('./shell-fixture.mjs', import.meta.url).href)})
`)
const errors = []
let app, page, service
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const click = async (name, scope) => button(name, scope).click()
async function capture(name) {
  if (!process.argv.includes('--screenshots')) return
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await page.mouse.move(1, 1)
    await page.screenshot({ path: resolve(process.env.CLEF_TEST_SHOTS || resolve(import.meta.dirname, '../../../docs/next/design/desktop'), 'manage-' + name + '-' + colorScheme + '.png') })
  }
}
async function until(test) {
  for (let n = 0; n < 150; n++) {
    if (await test()) return
    await pause(80)
  }
  throw Error('Timeout ' + test)
}
async function manage() {
  await page.locator('.rail-chat').filter({ hasText: /适配界面配色|适配系统主题/ }).click({ button: 'right' })
  await page.locator('.row-menu').getByRole('menuitem', { name: '会话管理' }).click()
}
async function toggleArchive() {
  await click('会话显示选项')
  await page.locator('#session-options').getByRole('menuitemcheckbox', { name: '显示已归档' }).click()
}
const tests = {
  async sessions() {
    await manage()
    await page.getByLabel('会话名称').fill('适配系统主题')
    await click('重命名')
    await page.locator('.rail-chat').getByText('适配系统主题').waitFor()
    await manage()
    await click('置顶')
    await page.locator('.list-heading').filter({ hasText: '置顶' }).waitFor()
    await manage()
    await page.locator('.rail-pins .rail-chat').filter({ hasText: '适配系统主题' }).waitFor()
    await click('归档')
    await page.locator('.rail-chat').waitFor({ state: 'hidden' })
    await page.locator('.rail-pins').waitFor({ state: 'detached' })
    await toggleArchive()
    await page.locator('.rail-chat').getByText('已归档').waitFor()
    await manage()
    await click('取消归档')
    await page.locator('.rail-chat').getByText('已归档').waitFor({ state: 'hidden' })
    await toggleArchive()
    await manage()
    await click('删除')
    await click('取消', page.locator('.clef-modal:modal'))
    await page.locator('dialog.management button[aria-label=关闭]').click()
    await page.locator('.rail-chat').waitFor()
  },
  async files() {
    await page.locator('.delivery').getByText('colors.ts').click()
    await page.locator('.home-side .file-code').getByText(/accent/).first().waitFor()
    await page.locator('.viewer-tabs [title="关闭文件"]').click()
    await page.locator('.usage-card').waitFor()
    await page.keyboard.press('Meta+k')
    await page.getByPlaceholder('搜索标题、消息、工具和路径').fill('主题色')
    await page.locator('.search-groups mark').first().waitFor()
    const hit = await page.locator('.search-groups mark').first().elementHandle()
    await page.locator('.search-preview .cf-tabs button').last().click()
    await occlude(page)
    assert.ok(await hit.evaluate(el => el.isConnected))
    assert.equal(await page.locator('.search-preview .cf-tabs button').last().getAttribute('aria-pressed'), 'true')
    await page.locator('.search-preview .cf-tabs button').first().click()
    await page.locator('.preview-prompt').click()
    await page.locator('details pre').first().waitFor()
    await click('项目文件', page.locator('dialog.management'))
    await page.locator('.results').getByText('colors.ts').waitFor()
    await page.getByPlaceholder('搜索文件名或内容').fill('accent')
    await page.locator('.results mark').first().click()
    await page.locator('.preview [data-active=true]').filter({ hasText: 'accent' }).waitFor()
    await page.getByLabel('打开方式').selectOption('vscode')
    await until(() => existsSync(join(home, 'editor')))
    assert.match(readFileSync(join(home, 'editor'), 'utf8'), /--goto .*colors.ts:2/)
    await capture('files')
    await click('关闭', page.locator('dialog.management'))
    await page.keyboard.press('Escape')
  },
  async git() {
    await manage()
    const dialog = page.locator('dialog.management')
    await click('提交与 PR', dialog)
    await page.getByLabel('分支', { exact: true }).fill('feature/theme')
    await click('生成提交说明', dialog)
    await until(async () => await dialog.locator('textarea').inputValue() === 'Follow system appearance')
    await capture('git')
    await click('提交本轮改动')
    await click('推送到 origin')
    await dialog.getByText('已推送').waitFor()
    await click('创建 PR')
    await dialog.getByText('https://example.invalid/atlas/pull/42').waitFor()
    assert.equal(git('rev-parse', 'HEAD'), git('--git-dir=' + remote, 'rev-parse', 'refs/heads/feature/theme'))
    assert.equal(git('rev-list', '--count', 'main..HEAD'), '1')
    await click('关闭', dialog)
  },
  async exports() {
    await manage()
    await click('导出')
    await page.getByLabel('导出格式').selectOption('json')
    await page.getByLabel('工具记录').uncheck()
    await click('导出会话')
    await button('在访达中显示').waitFor()
    const file = await page.locator('.saved').textContent()
    assert.ok(file.endsWith('.json') && readFileSync(file, 'utf8').includes('主题色'))
    await click('关闭', page.locator('dialog.management'))
    await click('设置')
    await click('维护')
    await click('导出诊断包')
    await button('在访达中显示').waitFor()
    assert.equal(readFileSync(await page.locator('.saved').textContent()).subarray(0, 2).toString(), 'PK')
    await click('关闭设置')
  },
  async settings() {
    await click('设置')
    const prefs = page.locator('.prefs-dialog:modal')
    await prefs.waitFor()
    assert.equal(await prefs.locator('nav button').count(),6 + Object.keys(await page.evaluate(() => window.clef.extensions())).length)
    if (process.argv.includes('--screenshots')) {
      const viewport = page.viewportSize()
      await page.setViewportSize({width:1440,height:900})
      for (const [index, item] of (await prefs.locator('nav button').all()).entries()) {
        await item.click()
        await pause(300)
        await capture('page-' + (index+1))
        assert.ok(await prefs.locator('.pref-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      }
      if (viewport) await page.setViewportSize(viewport)
    }
    await page.getByLabel('搜索设置').fill('行为约束')
    await prefs.locator('nav button').filter({hasText:'Codex 配置'}).click()
    await prefs.locator('[data-field=profiles]').waitFor()
    await page.getByLabel('搜索设置').fill('')
    await click('项目',prefs.locator('nav'))
    await prefs.locator('.project-menu button.cf-choice').first().click()
    await prefs.getByRole('menuitemradio',{name:'重命名'}).click()
    await page.getByLabel('项目名').fill('Atlas UI')
    await click('保存',prefs.locator('.project-list'))
    if (phone) await until(() => catalog().projects.some(p => p.name === 'Atlas UI' && p.path === project))
    await click('通用')
    const appearance = async (name,value) => {
      await click(name,prefs)
      await prefs.getByRole('menuitemradio',{name:value,exact:true}).click()
    }
    await appearance('语言','English')
    await appearance('Theme','Dark')
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark')
    await appearance('Theme','System')
    await appearance('Language','简体中文')
    await click('执行端',prefs.locator('nav'))
    const native = page.locator('[data-setting=codex]')
    await native.getByText('已登录', {exact:true}).waitFor()
    await native.locator('.setting-line > button').click()
    await click('预览更新')
    await button('确认执行').waitFor()
    await click('取消')
    await click('新增配置')
    assert.equal(await page.getByLabel('配置 ID').count(), 0)
    await page.getByLabel('别名').fill('63A')
    const choose = async (name, value) => {
      await click(name)
      await page.getByRole('menuitemradio', { name: value, exact: true }).click()
    }
    await choose('模型', 'gpt-5')
    await click('思考强度')
    const strengths = page.getByRole('menuitemradio')
    await strengths.first().waitFor()
    assert.deepEqual((await strengths.allInnerTexts()).map(s => s.trim()).sort(), ['低','中','高','极高','最高','ultra','persistent'].sort())
    await page.getByRole('menuitemradio', { name: '高', exact: true }).click()
    await capture('edit')
    await click('关闭设置')
    await click('取消', page.locator('.clef-modal:modal'))
    assert.equal(await page.getByLabel('别名').inputValue(), '63A')
    await click('保存配置')
    await page.getByText('63A', { exact: true }).waitFor()
    if (phone) assert.ok(catalog().profiles.some(p => p.profile === '63A' && p.effort === 'high'))
    await capture('providers')
    await page.locator('.profile-tile').filter({hasText:'63A'}).locator('.stretch').click()
    const assigned = json('settings.json').providers.codex.modelProfiles.find(p => p.alias === '63A').id
    assert.match(assigned, /^[0-9a-f-]{36}$/)
    assert.equal(await page.getByLabel('配置 ID').count(), 0)
    await choose('思考强度', '中')
    await click('保存配置')
    if (phone) await until(() => catalog().profiles.some(p => p.profile === '63A' && p.effort === 'medium'))
    assert.equal(json('settings.json').providers.codex.modelProfiles.find(p => p.alias === '63A').id, assigned)
    await click('模型服务',prefs.locator('nav'))
    await click('添加服务')
    await page.getByLabel('服务名称').fill('opencodego')
    await page.getByLabel('API 地址').fill('https://api.example.com/v1')
    for (const model of ['fixture-model','fixture-extra']) {
      await page.getByPlaceholder('输入模型 ID').fill(model)
      await click('手动添加')
    }
    await click('保存服务')
    await page.locator('.setting-line > button').filter({hasText:'opencodego'}).waitFor()
    await click('执行端',prefs.locator('nav'))
    await click('新增执行端')
    await page.getByLabel('执行端名称').fill('my-relay-runner')
    await click('选择模型')
    const box = page.locator('.svc-items label').filter({hasText:'fixture-model'}).locator('input')
    await box.check()
    await click('已选 1')
    assert.equal(await page.locator('.svc-items label').count(),1)
    await click('全部',page.locator('.svc-search'))
    await page.getByPlaceholder('搜索模型名称或 ID').fill('extra')
    assert.equal(await page.locator('.svc-items label').count(),1)
    await page.getByPlaceholder('搜索模型名称或 ID').fill('')
    await capture('bindings')
    await click('确定选择')
    await click('创建执行端')
    await page.locator('[data-setting=my-relay-runner] .setting-line > button').click()
    await click('修改')
    await page.getByLabel('执行端名称').fill('my-relay')
    await click('保存更改')
    await page.locator('[data-setting=my-relay-runner] .setting-line').getByText('my-relay',{exact:true}).waitFor()
    await page.locator('.profile-tile').filter({hasText:'fixture-model'}).waitFor()
    assert.deepEqual(json('settings.json').customProviders[0].bindings[0].models,['fixture-model'])
    if (phone) await until(() => catalog().profiles.some(p => p.routeId === 'my-relay-runner' && p.model === 'fixture-model'))
    await click('选择模型')
    await box.uncheck()
    assert.equal(await button('确定选择').isDisabled(),true)
    await click('恢复勾选')
    await click('取消',page.locator('.svc-scope'))
    await click('模型服务',prefs.locator('nav'))
    await page.locator('.setting-line > button').filter({hasText:'opencodego'}).click()
    await page.getByLabel('服务名称').fill('edited-service')
    await page.getByPlaceholder('输入模型 ID').fill('fixture-third')
    await click('手动添加')
    await click('保存服务')
    await page.locator('.setting-line > button').filter({hasText:'edited-service'}).waitFor()
    await click('执行端',prefs.locator('nav'))
    await page.locator('[data-setting=my-relay-runner] .setting-line > button').filter({hasText:'edited-service'}).click()
    await page.locator('.binding-tile').filter({hasText:'已选 1 / 3'}).waitFor()
    await choose('网络','HTTP 代理')
    await page.getByPlaceholder('http://127.0.0.1:7890').fill('http://127.0.0.1:8080')
    await click('保存网络')
    await button('修改地址').waitFor()
    assert.equal(json('settings.json').customProviders[0].network.mode, 'proxy')
    await native.locator('.setting-line > button').click()
    await click('试用',page.locator('.profile-tile').filter({hasText:'63A'}))
    await page.locator('.delegate-hint').filter({hasText:'63A'}).waitFor()
    assert.equal(await page.locator('.chat-start textarea').inputValue(),'派发codex 子会话 63A 完成处理')
    await click('设置')
    await native.locator('.setting-line > button').click()
    await click('更多',native.locator('.profile-tile').filter({hasText:'63A'}))
    await page.getByRole('menuitemradio',{name:'删除'}).click()
    await click('删除', page.locator('.chat-confirm'))
    if (phone) await until(() => !catalog().profiles.some(p => p.profile === '63A'))
    if (existsSync('src/extensions/usage')) {
      await click('用量与额度')
      await page.getByText('额度窗口与重置倒计时').waitFor()
    }
    await click('关闭设置')
  },
  async integrations() {
    await click('设置')
    await click('集成')
    for (const [driver, path] of [['Codex', '.codex/config.toml'], ['Claude Code', '.claude.json']]) {
      const section = page.locator('[data-setting^=connect-]').filter({ hasText: driver })
      await click('接入', section)
      await button('应用变更').waitFor()
      if (driver === 'Codex') await capture('integrations')
      await click('应用变更')
      await button('撤销变更', section).waitFor()
      assert.ok(existsSync(join(home, path)))
      await click('撤销变更', section)
      await until(() => !existsSync(join(home, path)))
    }
    if (phone) {
      await click('手机与中继')
      await click('生成配对码')
      await page.locator('.qr svg').waitFor()
      await click('取消配对')
      await page.getByText('未配置', { exact: true }).waitFor()
    }
    await click('关闭设置')
  },
  async integrationUpdates() {
    const oldSkill = '---\nname: clef-orchestration\n---\nlegacy dispatch instructions\n'
    const manager = integrations({ home, directory: data, node: process.execPath, skill: oldSkill,
      mcp: resolve(import.meta.dirname, '../../../packages/engine/dist/mcp.js'),
      status: resolve(import.meta.dirname, '../../../packages/engine/dist/status.js') })
    const files = ['codex', 'claude'].map(driver => {
      const preview = manager.preview(driver, true)
      manager.apply(driver, true, preview.revision)
      return preview.changes.find(c => c.entry === 'skill').path
    })
    const contents = () => files.map(path => readFileSync(path, 'utf8'))
    const before = contents()
    const prompt = page.locator('dialog.integration-prompt')
    await page.reload()
    await prompt.waitFor()
    assert.equal(await prompt.locator('li').count(), 2)
    await prompt.getByText(/沿用执行端的权限/).waitFor()
    await capture('integration-update')
    await click('稍后', prompt)
    const title = await page.locator('.rail-chat .clip').innerText()
    await page.reload()
    await click('总览', page.locator('.rail-nav'))
    await page.locator('.delivery').getByText(title, { exact: true }).waitFor()
    await pause(1300)
    assert.equal(await prompt.count(), 0)
    assert.deepEqual(contents(), before)
    await click('设置')
    await click('集成')
    const panel = page.locator('.integration-panel')
    await button('一键更新', panel).waitFor()
    await capture('integration-settings')
    await click('一键更新', panel)
    await panel.getByText('暂无可用更新').waitFor()
    const current = contents()
    assert.ok(current.every(text => text.includes('permission_mode') && !text.includes('legacy dispatch')))
    await click('撤销上次更新', panel)
    await button('一键更新', panel).waitFor()
    assert.deepEqual(contents(), before)
    await click('关闭设置')
    await page.evaluate(() => localStorage.removeItem('integrationDeferred'))
    await page.reload()
    await click('立即更新', prompt)
    await page.locator('.integration-saved').waitFor()
    assert.deepEqual(contents(), current)
  },
}
try {
  service = await supervise(data, resolve(import.meta.dirname, '../../../packages/engine/dist/index.js'))
  const client = new LocalEngine(desktopSocketPath(data), 'desktop')
  const { result } = await client.request({ type: 'command', operationId: 'create', body: {
    kind: 'dispatch', runId: '外观设置', taskId: 'theme', projectId: project, label: '适配界面配色',
    prompt: '调整默认主题色', execution: { routeId: 'codex', model: 'gpt-5' }, isolation: 'shared',
  } })
  assert.equal(result.status, 'accepted')
  await until(async () => {
    const { item } = await client.call('agent_view', { detail: 'item', ref: 'changes/' + result.turnId }, new AbortController().signal)
    return item?.text?.includes('"checkpoint":"committed"')
  })
  app = await _electron.launch({ executablePath, args: [join(home, 'test.mjs')], cwd: home, env: {
    ...env, FIXTURE_VERSION: product.version, FIXTURE_MAIN: new URL('../out/main/index.js', import.meta.url).href,
  } })
  registry.registerDetached(app.process().pid)
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  page.setDefaultTimeout(8000)
  page.on('pageerror', e => errors.push(e.message))
  await page.locator('.delivery').getByText('适配界面配色').waitFor()
  for (const pid of await app.evaluate(({ app }) => app.getAppMetrics().map(item => item.pid))) registry.registerDetached(pid)
  const selected = process.argv.slice(2).filter(a => !a.startsWith('--'))
  for (const [key, test] of Object.entries(tests)) {
    if (selected.length && !selected.includes(key)) continue
    console.log('Running', key)
    await test()
    console.log('Passed', key)
  }
  assert.deepEqual(errors, [])
} catch (error) {
  console.error('Renderer errors:', errors)
  if (page) console.error(await page.locator('body').innerText().catch(() => 'closed'))
  throw error
} finally {
  if (existsSync(join(home, 'pids'))) {
    for (const pid of new Set(readFileSync(join(home, 'pids'), 'utf8').trim().split(/\s+/).map(Number))) registry.registerDetached(pid)
  }
  await app?.close()
  await service?.close()
  await until(() => !registry.sample().residualProcesses)
  const report = registry.sample()
  assert.deepEqual(report.unknown, [])
  console.log('Registered PIDs checked, residualProcesses=' + report.residualProcesses)
}
