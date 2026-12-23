import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from '../src/markdown.tsx'
import { describe, expect, it } from 'vitest'
import type { MessageBlock } from '@clef/contracts'
import { BlockStream, blockKey, sections } from '../src/blocks.ts'
import { allowedExecution, completion, pastedFiles, DraftSession, hasContent, projectPath, type Submission } from '../src/drafts.ts'
import { patchRows } from '../src/patch.ts'
import { deletionBlock, groupSessions } from '../src/records.ts'
import { capabilities, sample } from '../preview/fixtures.ts'

const text: MessageBlock = {
  sessionId: 's', turnId: 't', messageId: 'm', blockId: 'b', kind: 'text', text: '好', version: 1, mode: 'delta',
}

describe('v3 messages', () => {
  it('keeps equal deltas, replays once, and seals the same row at final', () => {
    const frames = [text, text, { ...text, version: 2 }]
    expect(sections(frames)[0].text).toBe('好好')
    const final = { ...text, version: 3, mode: 'final' as const, text: '好好' }
    expect(sections([...frames, final, { ...text, version: 4 }])).toEqual([final])
    expect(blockKey(text)).toBe(blockKey(final))
  })

  it('waits at gaps, resumes from replacement and keeps turn order', () => {
    const stream = new BlockStream()
    expect(stream.push({ ...text, version: 3 })).toBe('gap')
    stream.push({ ...text, turnId: 'other' })
    expect(stream.snapshot()).toHaveLength(1)
    stream.push({ ...text, version: 2, mode: 'replace', text: '你' })
    expect(stream.snapshot().map(b => b.text)).toEqual(['你好', '好'])
  })

  it('merges adjacent summaries across message IDs within one turn', () => {
    const first: MessageBlock = { ...text, kind: 'reasoningSummary', text: '一', mode: 'final' }
    const next = { ...first, messageId: 'next', text: '二' }
    const other = { ...next, turnId: 'other' }
    expect(sections([first, next, other])).toEqual([{ ...first, text: '一\n\n二' }, other])
    expect(sections([first, { ...next, mode: 'replace' }])[0].mode).toBe('replace')
  })

  it('joins split delimiters without treating identical text from other messages as replay', () => {
    const [first, second] = sections([
      { ...text, text: '``' }, { ...text, blockId: 'c', text: '`ts\nconst a = 1\n```' },
      { ...text, messageId: 'm2', text: '```ts\nconst a = 1\n```' },
    ])
    expect(first.text).toBe(second.text)
    expect(blockKey(first)).not.toBe(blockKey(second))
  })
})

it('links turn files in inline code and images and keeps unknown code inline', () => {
  const html = renderToStaticMarkup(createElement(Markdown, {
    text: '`index.html` `other` ![图](plot.png) ![外链](https://example.org/a) ![说明](missing.png)',
    resolveFile: (name: string) => ['index.html', 'plot.png'].includes(name) ? 'file:///work/' + name : undefined,
  }))
  expect(html.match(/class="du-file"/g)).toHaveLength(2)
  expect(html).toContain('title="file:///work/index.html"><b>HTML</b>')
  expect(html).toContain('title="file:///work/plot.png"><b>PNG</b>')
  expect(html).toContain('<code>other</code>')
  expect(html).toContain('href="https://example.org/a"')
  expect(html).toContain('说明')
  expect(html).not.toContain('![')
})

describe('unified patch', () => {
  const patch = '@@ -2,3 +7,4 @@\n same\n-old\n+new\n+extra\n end\n@@ -33 +81 @@\n--- option\n+++ option\n'
  it('aligns uneven edits and resets numbers at hunk boundaries', () => {
    const { added, removed, rows } = patchRows(patch, true)
    expect([added, removed]).toEqual([3, 2])
    expect(rows[2]).toMatchObject({ left: { before: 3 }, right: { after: 8 } })
    expect(rows[3]).toEqual({ right: { type: 'add', after: 9, text: 'extra' } })
    expect(rows.at(-1)).toMatchObject({ left: { before: 33, text: '-- option' }, right: { after: 81 } })
  })
  it('preserves separate deletions and additions in unified mode', () => {
    const { rows } = patchRows(patch, false)
    expect(rows[2]).toEqual({ left: { type: 'remove', before: 3, text: 'old' } })
    expect(rows[3]).toEqual({ right: { type: 'add', after: 8, text: 'new' } })
  })
})

function drafts() {
  const map = new Map<string, string>()
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => map.set(key, value) }
  return (id: string) => new DraftSession(id, storage)
}
function send(store: DraftSession): Submission {
  return { ...store.read().draft, execution: allowedExecution(capabilities()), mode: 'send', sessionId: 'a' }
}
describe('composer', () => {
  it('opens only at token boundaries, keeps the suffix and accepts only project paths', () => {
    expect(completion('see @cache.ts next', 8)).toEqual({ kind: 'file', query: 'cac', start: 4, end: 13 })
    expect(completion('a@b', 3)).toBeUndefined()
    expect(completion('/comp', 5)?.kind).toBe('command')
    expect(['a.ts', 'src/a b', '../a', '/home/x', 'a/../x', 'C:\\temp'].filter(projectPath)).toEqual(['a.ts', 'src/a b'])
  })
  it('defaults all chat routes to full access when available and keeps a manual choice', () => {
    for (const routeId of ['codex', 'claude', 'my-relay', 'agy', 'opencode', 'pi', 'dsh', 'direct']) {
      const caps = { ...capabilities(), routeId, permissionModes: ['ask', 'assisted', 'full-access'] }
      expect(allowedExecution(caps).permissionMode).toBe('full-access')
      expect(allowedExecution(caps, { routeId, permissionMode: 'assisted' }).permissionMode).toBe('assisted')
      expect(allowedExecution(caps, { routeId, permissionMode: 'ask' }).permissionMode).toBe('ask')
    }
  })
  it('takes the available full access by default and omits unsupported options on model change', () => {
    const initial = allowedExecution(capabilities())
    expect(initial.permissionMode).toBe('full-access')
    const changed = allowedExecution(capabilities('Atlas Mini'), { ...initial, model: 'Atlas Mini', fast: true, permissionMode: 'read-only' })
    expect(changed.permissionMode).toBe('read-only')
    expect(changed.fast).toBeUndefined()
    expect(changed.effort).toBeUndefined()
  })
  it('leaves the Claude default to the engine and preserves an explicit choice', () => {
    const caps = { ...capabilities(), routeId: 'claude', route: { kind: 'native', driver: 'claude', transport: 'stream-json' } as const }
    expect(allowedExecution(caps).permissionMode).toBeUndefined()
    expect(allowedExecution(caps, { routeId: 'claude', permissionMode: 'ask' }).permissionMode).toBe('ask')
  })
  it('persists references and attachments without requiring prose or crossing sessions', async () => {
    const open = drafts()
    const a = open('a')
    await a.attach(new File(['1'], 'one.txt'), async f => ({ id: 'ref1', name: f.name, image: false }))
    expect(hasContent(a.read().draft)).toBe(true)
    a.edit({ references: ['src/test.ts'] })
    expect(open('a').read().draft).toEqual(a.read().draft)
    expect(hasContent(open('b').read().draft)).toBe(false)
  })
  it('keeps a queued provider selection without repeating the handoff', async () => {
    const open = drafts()
    const a = open('a')
    a.edit({ prompt: 'next', handoff: 'share once', configured: true })
    const execution = { routeId: 'claude', model: 'test-model' }
    await a.submit({ ...send(a), mode: 'queue', execution }, async () => {})
    expect(open('a').read().draft).toMatchObject({ prompt: '', execution, configured: true })
    expect(a.read().draft.handoff).toBeUndefined()
    await a.submit({ ...send(a), prompt: 'last', execution }, async () => {})
    expect(a.read().draft.configured).toBeUndefined()
  })
  it('restores a failed submission to an untouched editor', async () => {
    const a = drafts()('a')
    a.edit({ prompt: 'old' })
    await a.submit(send(a), async () => { throw new Error('rejected') })
    expect(a.read().draft.prompt).toBe('old')
    expect(a.read().error).toContain('rejected')
  })
  it('retains the new draft, allowing the user to recover the prior submission separately', async () => {
    const a = drafts()('a')
    a.edit({ prompt: 'old' })
    const rejection = Promise.withResolvers<void>()
    const sent = a.submit(send(a), () => rejection.promise)
    a.edit({ prompt: 'next' })
    rejection.reject(new Error('rejected'))
    await sent
    expect(a.read().draft.prompt).toBe('next')
    expect(a.read().failures[0].draft.prompt).toBe('old')
    a.restore(0)
    expect(a.read().draft.prompt).toBe('next\nold')
  })
})

describe('session management', () => {
  const { sessions } = sample('en')
  const labels = { pinned: 'Pinned', project: 'Other', main: 'Main', delegated: 'Child', provider: 'Provider' }
  it('separates same-title records by ID and groups pinned items first', () => {
    const groups = groupSessions(sessions, '', 'all', 'project', labels, 'en')
    expect(groups.map(g => g.name)).toEqual(['Pinned', 'Atlas Web', 'Atlas API'])
    expect(groupSessions(sessions, 'cache policy', 'attention', 'origin', labels, 'en')
      .flatMap(g => g.records.map(r => r.sessionId))).toEqual(['s-32', 's-46'])
    expect(groupSessions(sessions, '', 'archived', 'project', labels, 'en')[0].records).toHaveLength(1)
  })
  it('distinguishes unmerged worktrees, active children and active turns', () => {
    expect(deletionBlock({ ...sessions[0], status: 'idle' })).toBe('children')
    expect(deletionBlock(sessions[2])).toBe('unmerged')
    expect(deletionBlock(sessions[1])).toBe('busy')
    expect(deletionBlock(sessions[3])).toBeUndefined()
  })
})

it('renders Markdown and inline images for each carousel slide', () => {
  const html = renderToStaticMarkup(createElement(Markdown, {
    text: '```carousel\n**Before**\n\n![one](a.png)\n<!-- slide -->\n![two](file:///b.png)\n```',
    renderImage: (src, alt) => createElement('span', { title: src }, alt),
  }))
  expect(html.match(/<section>/g)).toHaveLength(2)
  expect(html).toContain('<strong>Before</strong>')
  expect(html).toContain('<span title="a.png">one</span>')
  expect(html).toContain('<span title="file:///b.png">two</span>')
  expect(html).not.toContain('du-code')
})

it('completes full-width commands and mentions at the beginning of the input', () => {
  expect(completion('／rev', 4)).toEqual(completion('/rev', 4))
  expect(completion('＠src', 4)).toEqual(completion('@src', 4))
})

it('drops a rendered image only beside text and keeps named files', () => {
  const render = new File([], 'image.png', {type:'image/png'})
  const file = new File([], 'map.png', {type:'image/png'})
  expect(pastedFiles([render, file], 'a\tb')).toEqual([file])
  expect(pastedFiles([render], '')).toEqual([render])
})
