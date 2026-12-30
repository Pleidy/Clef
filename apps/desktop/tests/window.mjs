import { app, nativeTheme } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const home = process.env.HOME
assert.ok(home.startsWith('/tmp/clef-ui-'))
for (const key of ['home', 'appData', 'userData', 'sessionData', 'crashDumps']) app.setPath(key, home)
const timeout = setTimeout(() => { console.error('Desktop did not become ready'); app.exit(1) }, 40000)
app.once('browser-window-created', (_, win) => {
  const page = win.webContents
  const evaluate = fn => page.executeJavaScript('(' + fn + ')()')
  const overview = () => evaluate(() => [...document.querySelectorAll('.rail-nav button')]
    .find(button => /^(总览|Overview)$/.test(button.textContent)).click())
  const wait = fn => page.executeJavaScript(`new Promise((resolve, reject) => {
    const test = ${fn}
    const observer = new MutationObserver(check)
    const timer = setTimeout(() => reject(Error('Missing ' + test + ' on ' + document.body.innerText)), 12000)
    function check() {
      if (!test()) return
      observer.disconnect()
      clearTimeout(timer)
      resolve()
    }
    observer.observe(document.body, { attributes: true, childList: true, characterData: true, subtree: true })
    check()
  })`)
  async function capture(name) {
    if (!process.argv.includes('--screenshots')) return
    for (const mode of ['light', 'dark']) {
      nativeTheme.themeSource = mode
      await page.executeJavaScript('document.fonts.ready.then(() => true)')
      await delay(200)
      const file = new URL('../../../docs/next/design/desktop/' + name + '-' + mode + '.png', import.meta.url)
      writeFileSync(file, (await page.capturePage()).toPNG())
    }
  }
  win.once('show', async () => {
    try {
      // Small CI displays clamp the native window below the right-panel breakpoint.
      // Exercise the same three-column layout as the 1440px desktop reference.
      const [width] = win.getContentSize()
      if (width < 1440) page.setZoomFactor(width / 1440)
      await wait(() => document.querySelector('.home-overview .home-calm') && !document.querySelector('.destination'))
      await wait(() => document.querySelector('.home-side'))
      await capture('01-empty')
      await evaluate(() => {
        const { setInterval, clearInterval } = window
        window.clocks = new Set()
        window.setInterval = (fn, ms, ...args) => {
          const id = setInterval(fn, ms, ...args)
          if (ms === 1000) window.clocks.add(id)
          return id
        }
        window.clearInterval = id => { window.clocks.delete(id); clearInterval(id) }
      })
      writeFileSync(join(home, 'empty'), '')
      await wait(() => document.querySelectorAll('.work-run').length === 1 &&
        document.querySelector('.work-run')?.innerText.includes('检查流式回复') &&
        document.querySelector('.work-request[data-kind=approval]') && document.querySelector('.delivery') &&
        document.querySelectorAll('.rail-chat').length === 2 &&
        document.querySelector('.top-needs [data-needs]')?.textContent === '1')
      await capture('02-overview')
      writeFileSync(join(home, 'ask-quick'), '')
      await wait(() => document.querySelector('.home-overview .turn-quick button')?.innerText === '继续检查' &&
        document.querySelector('.top-needs [data-needs]')?.textContent === '2')
      await evaluate(() => document.querySelector('.top-needs').click())
      await wait(() => document.querySelector('.home-inbox .turn-quick button') &&
        document.querySelector('.home-inbox .work-summary')?.innerText.includes('要继续检查吗？'))
      await evaluate(() => document.querySelector('.home-inbox .turn-quick button').click())
      await wait(() => !document.querySelector('.home-inbox .turn-quick') &&
        document.querySelector('.top-needs [data-needs]')?.textContent === '1')
      assert.deepEqual(await evaluate(() => window.clef.quickNotices()), [])
      assert.equal(await evaluate(() => document.querySelectorAll('.home-inbox .home-card').length), 1)
      assert.doesNotMatch(await evaluate(() => document.querySelector('.home-inbox').innerText), /未读动态|执行失败|stopped|标为已读/)
      await evaluate(() => [...document.querySelectorAll('.rail-chat button:first-child')].find(b => b.innerText.includes('检查中断状态')).click())
      await wait(() => document.querySelector('.session[data-status=failed]'))
      await wait(() => document.querySelector('.child-line > button')?.innerText.includes('检查启动失败'))
      await evaluate(() => document.querySelector('.child-line > button').click())
      await wait(() => document.querySelector('.session[data-status=unknown]'))
      await overview()
      await wait(() => document.querySelector('.work-run time'))
      await evaluate(() => document.querySelector('.list-trigger').click())
      await wait(() => document.querySelector('#session-options:popover-open'))
      assert.deepEqual(await evaluate(() => [...document.querySelectorAll('#session-options [role=menuitemradio]')].map(b => b.innerText)),
        ['项目', '仓库', '环境', '状态', '时间', '不分组'])
      assert.equal(await evaluate(() => document.querySelectorAll('#session-options [role=menuitem]').length), 2)
      await evaluate(() => document.querySelectorAll('#session-options [role=menuitemradio]')[3].click())
      await wait(() => document.querySelector('.rail-group .list-section')?.innerText === '待处理')
      const waiting = await evaluate(() => [...document.querySelectorAll('.rail-group')]
        .find(g => g.querySelector('.list-section')?.innerText === '待处理')
        ?.querySelectorAll('.rail-chat').length)
      assert.equal(waiting, 1)
      assert.match(await evaluate(() => document.querySelector('.rail-group .rail-chat').innerText), /检查流式回复/)
      assert.match(await evaluate(() => [...document.querySelectorAll('.rail-group')]
        .find(g => g.querySelector('.list-section')?.innerText === '空闲')?.innerText), /检查中断状态/)
      await evaluate(() => document.querySelector('.list-trigger').click())
      await wait(() => document.querySelector('#session-options:popover-open [role=menuitem]:disabled'))
      assert.equal(await evaluate(() => document.querySelector('#session-options [aria-checked=true]').innerText), '状态')
      await evaluate(() => document.querySelectorAll('#session-options [role=menuitemradio]')[4].click())
      await wait(() => document.querySelector('.rail-group .list-section')?.innerText === '今天')
      await evaluate(() => document.querySelector('.list-trigger').click())
      await wait(() => document.querySelector('#session-options:popover-open [aria-checked=true]')?.innerText === '时间')
      if (process.env.CLEF_TEST_SHOTS) {
        await delay(100)
        writeFileSync(join(process.env.CLEF_TEST_SHOTS, 'session-time.png'), (await page.capturePage()).toPNG())
      }
      await evaluate(() => document.querySelector('#session-options [role=menuitemradio]').click())
      await wait(() => document.querySelector('.rail-folder') && !document.querySelector('#session-options:popover-open'))
      // macOS may occlude a background test window. Exercise the clock while visible.
      win.moveTop()
      win.focus()
      await wait(() => /^\d+:\d\d$/.test(document.querySelector('.work-run time').textContent))
      assert.equal(await evaluate(() => window.clocks.size), 1)
      win.hide()
      await evaluate(() => document.hidden || new Promise(resolve =>
        document.addEventListener('visibilitychange', () => resolve(true), { once: true })))
      assert.equal(await evaluate(() => window.clocks.size), 0)
      win.show()
      await wait(() => window.clocks.size === 1 && !document.hidden)
      assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.top-tabs button')].map(b => b.firstChild.textContent)),
        ['工作台', '实时会话', '待办', '终端', '文件'])
      await evaluate(() => document.querySelector('.top-tabs button:nth-child(2)').click())
      await wait(() => document.querySelectorAll('.pane-heading').length === 2 && document.querySelector('.pane .du-compact textarea'))
      assert.ok(await evaluate(() => [...document.querySelectorAll('.pane-slot')].every(slot =>
        slot.querySelector('.pane-heading').offsetHeight === 74 && slot.querySelector('.pane-progress') && slot.querySelector('.pane-model').textContent &&
        slot.clientWidth >= 280 && slot.offsetHeight === document.querySelector('.pane-strip').clientHeight)))
      await evaluate(() => document.querySelector('.pane .du-settings-toggle').click())
      await wait(() => document.querySelector('.pane .du-settings:popover-open .cf-choice'))
      await evaluate(() => document.querySelector('.pane .du-settings-toggle').click())
      // A macOS window covering Clef must not destroy the reading position or draft selection.
      await evaluate(() => {
        window.liveTimelines = [...document.querySelectorAll('.pane .timeline')]
        window.liveEditor = document.querySelector('.pane .du-compact textarea')
        window.liveEditor.focus()
        document.execCommand('insertText', false, '保留选区')
        window.liveEditor.setSelectionRange(1, 3)
      })
      win.hide()
      await evaluate(() => document.hidden || new Promise(resolve =>
        document.addEventListener('visibilitychange', () => resolve(true), { once: true })))
      await delay(150)
      win.show()
      await evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
      assert.ok(await evaluate(() => window.liveTimelines.length === 2 && window.liveTimelines.every(el => el.isConnected)
        && window.liveEditor.isConnected), 'live timelines and composer must survive window occlusion')
      assert.deepEqual(await evaluate(() => [window.liveEditor.value, window.liveEditor.selectionStart, window.liveEditor.selectionEnd]),
        ['保留选区', 1, 3])
      await evaluate(() => document.querySelector('.top-tabs button:first-child').click())
      await wait(() => document.querySelector('.work-run .work-body'))
      await evaluate(() => document.querySelector('.top-tabs button:nth-child(2)').click())
      await wait(() => document.querySelector('.pane .du-compact textarea')?.value === '保留选区')
      assert.deepEqual(await evaluate(() => {
        window.liveEditor = document.querySelector('.pane .du-compact textarea')
        return [window.liveEditor.selectionStart, window.liveEditor.selectionEnd]
      }), [1, 3])
      await evaluate(() => {
        window.liveEditor.focus()
        window.liveEditor.select()
        document.execCommand('delete')
        delete window.liveEditor
        delete window.liveTimelines
      })
      await evaluate(() => document.querySelector('.top-tabs button:first-child').click())
      await wait(() => document.querySelector('.work-run .work-body'))
      await evaluate(() => document.querySelector('.work-run .work-body').click())
      await wait(() => document.querySelector('.session .requests .decision .note-action button'))
      assert.equal(await evaluate(() => document.querySelectorAll('.session .running-line').length), 0)
      await evaluate(() => document.querySelector('.session .requests .decision .note-action button').click())
      await wait(() => {
        const line = document.querySelector('.session .timeline .running-line')
        const input = document.querySelector('.session .live textarea')
        return line?.checkVisibility() && line.querySelector('time') &&
          input && line.getBoundingClientRect().bottom <= input.getBoundingClientRect().top
      })
      await evaluate(() => { window.sessionTimeline = document.querySelector('.session .timeline') })
      win.hide()
      await evaluate(() => document.hidden || new Promise(resolve =>
        document.addEventListener('visibilitychange', () => resolve(true), { once: true })))
      win.show()
      await wait(() => !document.hidden && document.querySelector('.session .timeline'))
      assert.ok(await evaluate(() => window.sessionTimeline.isConnected))
      writeFileSync(join(home, 'subscribed'), '')
      await wait(() => document.querySelector('.session[data-status=running]') &&
        document.querySelector('.timeline')?.innerText.includes('你好，世界！'))
      await capture('03-live')
      writeFileSync(join(home, 'rendered'), '')
      await wait(() => document.querySelector('.session[data-status=completed]'))
      assert.equal(await evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.clocks.size))))), 0)
      await evaluate(() => document.querySelector('.list-search').click())
      await wait(() => document.querySelector('.tree-scroll input[type=search]'))
      await evaluate(() => {
        const search = document.querySelector('.tree-scroll input[type=search]')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, '检查流式回复')
        search.dispatchEvent(new Event('input', { bubbles:true }))
      })
      await wait(() => document.querySelector('.rail-chat button'))
      await evaluate(() => [...document.querySelectorAll('.rail-chat button:first-child')].find(b => b.innerText.includes('检查流式回复')).click())
      await wait(() => document.querySelector('.child-line > button'))
      await evaluate(() => [...document.querySelectorAll('.child-line > button')].find(b => b.innerText.includes('生成审批记录')).click())
      await wait(() => document.querySelector('.rail-chat[aria-current=true]')?.innerText.includes('检查流式回复') &&
        !document.querySelector('.chat-unread,.rail-running,.rail-wait,.panel-run,.child-preview'))
      await wait(() => document.querySelector('.live .decision')?.innerText.includes('Recording approval'))
      await capture('04-decision')
      await evaluate(() => document.querySelector('.decision [data-tone=primary]').click())
      await wait(() => document.querySelector('.session[data-status=completed]') &&
        document.querySelector('.timeline')?.innerText.includes('OK') &&
        !document.querySelector('.requests') && document.querySelector('.approval-log')?.innerText.includes('本机桌面'))
      await evaluate(() => document.querySelector('.right-panel .cf-tabs button:nth-child(2)').click())
      await wait(() => document.querySelector('.ready button'))
      await evaluate(() => document.querySelector('.ready button').click())
      await wait(() => document.querySelector('.merge-review')?.innerText.includes('report.txt'))
      await wait(() => !document.querySelector('.top-needs [data-needs]'))
      await capture('05-merge')
      await evaluate(() => document.querySelector('.merge-review .session-title button').click())
      await wait(() => document.querySelector('.right-panel .cf-tabs button:nth-child(2)'))
      await evaluate(() => document.querySelector('.right-panel .cf-tabs button:nth-child(2)').click())
      await wait(() => document.querySelector('.inspector .past-change button.link'))
      await evaluate(() => document.querySelector('.inspector .past-change button.link').click())
      await wait(() => document.querySelector('.patch-code.add')?.textContent.includes('+APPROVAL'))
      await evaluate(() => document.querySelector('.merge-review button[aria-label="关闭差异"]').click())
      await overview()
      await wait(() => document.querySelectorAll('.delivery').length === 3 &&
        document.querySelector('.recent')?.innerText.includes('生成审批记录') && !document.querySelector('.work-run'))
      await evaluate(() => document.querySelector('.top-needs').click())
      await wait(() => document.querySelector('.home-inbox .home-calm') && !document.querySelector('.top-needs [data-needs]'))
      assert.equal(await evaluate(() => document.querySelectorAll('.home-inbox .home-card').length), 0)
      console.log('Desktop E2E passed: Codex live delta, quick reply, three sessions, interrupt, error, approval, completion, merge preview and diff')
      process.exitCode = 0
    } catch (err) {
      console.error(err)
      process.exitCode = 1
    } finally {
      clearTimeout(timeout)
      appendFileSync(join(home, 'pids'), app.getAppMetrics().map(p => p.pid).join(' ') + ' ')
      if (process.exitCode) app.exit(1)
      else app.quit()
    }
  })
})
await import('../out/main/index.js')
