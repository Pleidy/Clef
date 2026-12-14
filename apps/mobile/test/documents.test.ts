import { expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { canRead, columnName, csv, distinctFiles, readDocument } from '../src/documents'
import { stopReceipt } from '../src/reading'

it('hides synthetic stop receipts without suppressing real errors or replies', () => {
  expect(stopReceipt({ id: 'stop/t', kind: 'error', text: 'stopped' })).toBe(true)
  expect(stopReceipt({ id: 'stop/t', kind: 'error' })).toBe(true)
  expect(stopReceipt({ id: 'stop/t', kind: 'error', text: 'failed to stop' })).toBe(false)
  expect(stopReceipt({ id: 'other', kind: 'error', text: 'stopped' })).toBe(false)
  expect(stopReceipt({ id: 'other', kind: 'result', text: 'stopped' })).toBe(false)
})

it('coalesces repeated file revisions while retaining originals and independent lookalikes', () => {
  const assets = ['a', 'a', 'b', undefined, undefined].map((revision, index) => ({
    index, asset: { id: String(index), size: 21, revision, name: 'compare-1x.md', input: false },
  }))
  expect(distinctFiles(assets).map(f => f.index)).toEqual([0, 2, 3, 4])
})

it('handles Unicode, CSV quoting, missing values and bounded rows', () => {
  expect(csv('名称,内容,备注\r\n"上海,杭州","多行\n""引用""",\r\n')).toEqual({
    rows: [['名称', '内容', '备注'], ['上海,杭州', '多行\n"引用"', '']], clipped: false,
  })
  expect(csv('a\n'.repeat(301)).clipped).toBe(true)
  expect([0, 25, 26, 31].map(columnName)).toEqual(['A', 'Z', 'AA', 'AF'])
  expect(readDocument('README.MD', strToU8('\uFEFF## 说明'))).toEqual({ kind: 'md', text: '## 说明' })
  expect(canRead('legacy.xls')).toBe(false)
  expect(canRead('legacy.doc')).toBe(false)
})

it('extracts Word headings, multiple text runs and tables in source order', () => {
  const archive = zipSync({ 'word/document.xml': strToU8(
    '<w:document xmlns:w="urn:w"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
    '<w:r><w:t>总</w:t><w:t>览</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>结果</w:t></w:r>' +
    '</w:p></w:tc></w:tr></w:tbl></w:body></w:document>') })
  expect(readDocument('doc.docx', archive)).toEqual({ kind: 'word', blocks: [{ text: '总览', level: 1 }, { table: [['结果']] }] })
})

it('selects visible worksheets in workbook order, retaining coordinates, dates, percentages and cached values', () => {
  const archive = zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="urn:rel"><sheets><sheet name="一" r:id="r2"/>' +
      '<sheet state="hidden" name="隐藏" r:id="r1"/><sheet name="二" r:id="r1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="r2" Target="/xl/worksheets/sheet2.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>结果</t></si></sst>'),
    'xl/styles.xml': strToU8('<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><row r="2"><c r="B2" t="inlineStr"><is><t>说明</t></is></c></row></worksheet>'),
    'xl/worksheets/sheet2.xml': strToU8('<worksheet><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>25569</v></c>' +
      '<c r="C1" s="2"><f>A1/B1</f><v>0.25</v></c></row><row r="99999"><c r="A99999"/></row></worksheet>'),
  })
  const book = readDocument('check.xlsx', archive)
  if (book.kind !== 'book') throw Error()
  expect(book.sheets.map(s => s.name)).toEqual(['一', '二'])
  expect(book.sheets[0].read()).toEqual({ rows: [['结果', '1970-01-01', '25.00%']], clipped: true })
  expect(book.sheets[1].read().rows[1][1]).toBe('说明')
})

it('defers damaged or oversized documents and XML declarations with entities to system preview', () => {
  expect(() => readDocument('report.xlsx', strToU8('invalid'))).toThrow()
  expect(() => readDocument('large.docx', new Uint8Array(9 * 1024 * 1024))).toThrow()
  const malicious = zipSync({ 'word/document.xml': strToU8('<!DOCTYPE xml><xml/>') })
  expect(() => readDocument('doc.docx', malicious)).toThrow()
})
