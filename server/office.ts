// Word and Excel files, written and read without any outside program. Both are zip files with XML inside.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export interface Sheet { name: string; columns: string[]; rows: (string | number)[][] }
/** The parts of a Markdown tree that are used here. */
interface Node { type: string; value?: string; depth?: number; ordered?: boolean | null; checked?: boolean | null; url?: string; alt?: string | null; align?: (string | null)[]; children?: Node[] }

const tree = (markdown: string) => unified().use(remarkParse).use(remarkGfm).parse(markdown) as unknown as Node
const plain = (node: Node): string => node.value ?? node.alt ?? (node.children ?? []).map(plain).join(['root', 'list', 'table', 'tableRow', 'blockquote'].includes(node.type) ? ' ' : '')
export const toPlain = (markdown: string) => plain(tree(markdown))

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
/** Text for XML, without the control characters it does not allow. */
const esc = (text: string) => text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const list: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const path = Buffer.from(name)
    const raw = Buffer.from(text)
    const packed = deflateRawSync(raw)
    const info = Buffer.alloc(26)
    info.writeUInt16LE(20, 0) // version needed
    info.writeUInt16LE(0x0800, 2) // names are UTF-8
    info.writeUInt16LE(8, 4) // deflate
    info.writeUInt16LE(0x0021, 8) // 1 January 1980
    info.writeUInt32LE(crc32(raw), 10)
    info.writeUInt32LE(packed.length, 14)
    info.writeUInt32LE(raw.length, 18)
    info.writeUInt16LE(path.length, 22)
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), info, path, packed)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(at, 10)
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), info, tail, path)
    at += 30 + path.length + packed.length
  }
  const directory = Buffer.concat(list)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, directory, end])
}
const relations = (rows: string[]) => `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rows.join('')}</Relationships>`
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const types = (rows: string[]) => `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${rows.join('')}</Types>`

// ---- Word
const FONT = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>'
const heading = (level: number, size: number) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 360 : 240}" w:after="100"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`
const STYLES = `${HEAD}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${FONT}<w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[36, 28, 24, 22, 22, 22].map((size, index) => heading(index + 1, size)).join('')}<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="480"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F3F3"/><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style></w:styles>`
const level = (index: number, format: string, text: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (index + 1)}" w:hanging="360"/></w:pPr></w:lvl>`

export function toDocx(markdown: string, title: string): Buffer {
  const links: string[] = []
  let numbered = 1 // 1 is the bullet list. Every numbered list gets a number of its own, so it starts at 1 again.
  const runs = (nodes: Node[] = [], look = ''): string => nodes.map((node): string => {
    if (node.type === 'strong') return runs(node.children, `${look}<w:b/>`)
    if (node.type === 'emphasis') return runs(node.children, `${look}<w:i/>`)
    if (node.type === 'delete') return runs(node.children, `${look}<w:strike/>`)
    if (node.type === 'break') return '<w:r><w:br/></w:r>'
    if (node.type === 'link' && /^(https?:|mailto:)/i.test(node.url ?? '')) {
      links.push(node.url!)
      return `<w:hyperlink r:id="link${links.length}">${runs(node.children, `${look}<w:color w:val="1B64BE"/><w:u w:val="single"/>`)}</w:hyperlink>`
    }
    if (node.children) return runs(node.children, look)
    const text = node.value ?? node.alt ?? ''
    return text && `<w:r><w:rPr>${node.type === 'inlineCode' ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : ''}${look}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`
  }).join('')
  const line = (inside: string, look = '') => `<w:p>${look && `<w:pPr>${look}</w:pPr>`}${inside}</w:p>`
  const block = (node: Node, depth = 0, look = ''): string => {
    const inner = (extra = look) => (node.children ?? []).map((child) => block(child, depth, extra)).join('')
    switch (node.type) {
      case 'heading': return line(runs(node.children), `<w:pStyle w:val="Heading${node.depth}"/>`)
      case 'paragraph': return line(runs(node.children), look)
      case 'blockquote': return inner('<w:pStyle w:val="Quote"/>')
      case 'code': return line((node.value ?? '').split('\n').map((text, index) => `<w:r>${index ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`).join(''), '<w:pStyle w:val="Code"/>')
      case 'thematicBreak': return line('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BBBBBB"/></w:pBdr>')
      case 'list': {
        const id = node.ordered ? ++numbered : 1
        return (node.children ?? []).map((item) => (item.children ?? []).map((child, index) => {
          if (child.type !== 'paragraph') return block(child, depth + 1)
          const box = index === 0 && typeof item.checked === 'boolean' ? `<w:r><w:t xml:space="preserve">${item.checked ? '☑' : '☐'} </w:t></w:r>` : ''
          return line(box + runs(child.children), index === 0 ? `<w:numPr><w:ilvl w:val="${Math.min(depth, 5)}"/><w:numId w:val="${id}"/></w:numPr><w:spacing w:after="60"/>` : `<w:spacing w:after="60"/><w:ind w:left="${720 * (depth + 1)}"/>`)
        }).join('')).join('')
      }
      case 'table': {
        const wide = node.children?.[0]?.children?.length ?? 1
        const rows = (node.children ?? []).map((row, r) => `<w:tr>${r ? '' : '<w:trPr><w:tblHeader/></w:trPr>'}${(row.children ?? []).map((cell, c) => `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(9360 / wide)}" w:type="dxa"/>${r ? '' : '<w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/>'}</w:tcPr>${line(runs(cell.children, r ? '' : '<w:b/>'), `<w:spacing w:before="40" w:after="40"/><w:jc w:val="${node.align?.[c] ?? 'left'}"/>`)}</w:tc>`).join('')}</w:tr>`)
        const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="C9C9C9"/>`).join('')
        return `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders>${border}</w:tblBorders></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${Math.floor(9360 / wide)}"/>`.repeat(wide)}</w:tblGrid>${rows.join('')}</w:tbl>${line('')}`
      }
      default: return node.children ? inner() : node.value ? line(runs([{ type: 'text', value: node.value }]), look) : ''
    }
  }
  const body = (tree(markdown).children ?? []).map((node) => block(node)).join('')
  const document = `${HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${OFFICE}"><w:body>${body || line('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
  const depths = [0, 1, 2, 3, 4, 5]
  const numbering = `${HEAD}<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${depths.map((index) => level(index, 'bullet', ['•', '◦', '▪'][index % 3]!)).join('')}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${depths.map((index) => level(index, ['decimal', 'lowerLetter', 'lowerRoman'][index % 3]!, `%${index + 1}.`)).join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${Array.from({ length: numbered - 1 }, (_, index) => `<w:num w:numId="${index + 2}"><w:abstractNumId w:val="1"/>${depths.map((depth) => `<w:lvlOverride w:ilvl="${depth}"><w:startOverride w:val="1"/></w:lvlOverride>`).join('')}</w:num>`).join('')}</w:numbering>`
  const word = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  return zip({
    '[Content_Types].xml': types([`<Override PartName="/word/document.xml" ContentType="${word}.document.main+xml"/>`, `<Override PartName="/word/styles.xml" ContentType="${word}.styles+xml"/>`, `<Override PartName="/word/numbering.xml" ContentType="${word}.numbering+xml"/>`, '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>']),
    '_rels/.rels': relations([`<Relationship Id="doc" Type="${OFFICE}/officeDocument" Target="word/document.xml"/>`, '<Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>']),
    'docProps/core.xml': `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title></cp:coreProperties>`,
    'word/document.xml': document,
    'word/styles.xml': STYLES,
    'word/numbering.xml': numbering,
    'word/_rels/document.xml.rels': relations([`<Relationship Id="styles" Type="${OFFICE}/styles" Target="styles.xml"/>`, `<Relationship Id="numbering" Type="${OFFICE}/numbering" Target="numbering.xml"/>`, ...links.map((url, index) => `<Relationship Id="link${index + 1}" Type="${OFFICE}/hyperlink" Target="${esc(url)}" TargetMode="External"/>`)]),
  })
}

// ---- Excel
function column(index: number): string {
  return (index >= 26 ? column(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26))
}
/** Excel does not open a file whose sheet names are the same or hold these characters. */
function sheetNames(sheets: Sheet[]): string[] {
  const used = new Set<string>()
  return sheets.map((sheet, index) => {
    const base = sheet.name.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 28) || `Sheet ${index + 1}`
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 26)} ${n}`
    used.add(name.toLowerCase())
    return name
  })
}
export function toXlsx(sheets: Sheet[]): Buffer {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const names = sheetNames(sheets)
  // Text is always stored as text, so nothing a contact wrote can run as a formula.
  const cell = (value: string | number, r: number, c: number, style = 0) => (typeof value === 'number' && Number.isFinite(value)
    ? `<c r="${column(c)}${r}" s="${style}"><v>${value}</v></c>`
    : `<c r="${column(c)}${r}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(String(value)).slice(0, 32_000)}</t></is></c>`)
  const page = ({ columns, rows }: Sheet) => {
    const widths = columns.map((name, c) => Math.min(60, Math.max(8, name.length + 2, ...rows.slice(0, 200).map((row) => String(row[c] ?? '').length + 2))))
    return `${HEAD}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((width, c) => `<col min="${c + 1}" max="${c + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${[columns, ...rows].map((row, r) => `<row r="${r + 1}">${row.map((value, c) => cell(value, r + 1, c, r ? 0 : 1)).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${column(columns.length - 1)}${rows.length + 1}"/></worksheet>`
  }
  const excel = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
  return zip({
    '[Content_Types].xml': types([`<Override PartName="/xl/workbook.xml" ContentType="${excel}.sheet.main+xml"/>`, `<Override PartName="/xl/styles.xml" ContentType="${excel}.styles+xml"/>`, ...sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${excel}.worksheet+xml"/>`)]),
    '_rels/.rels': relations([`<Relationship Id="book" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/>`]),
    'xl/workbook.xml': `${HEAD}<workbook xmlns="${main}" xmlns:r="${OFFICE}"><sheets>${names.map((name, index) => `<sheet name="${esc(name)}" sheetId="${index + 1}" r:id="sheet${index + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relations([...sheets.map((_, index) => `<Relationship Id="sheet${index + 1}" Type="${OFFICE}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`), `<Relationship Id="styles" Type="${OFFICE}/styles" Target="styles.xml"/>`]),
    'xl/styles.xml': `${HEAD}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDEDED"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`,
    ...Object.fromEntries(sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, page(sheet)])),
  })
}

// ---- Reading a Word file someone attached
/** One file out of a zip, or nothing. The size limit stops a small file that unpacks into a huge one. */
export function unzip(bytes: Buffer, wanted: string): string | undefined {
  const end = bytes.lastIndexOf('PK\x05\x06', bytes.length, 'latin1')
  if (end < 0) return undefined
  let at = bytes.readUInt32LE(end + 16)
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left--) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) return undefined
    const [method, size, name, extra, comment, start] = [bytes.readUInt16LE(at + 10), bytes.readUInt32LE(at + 20), bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32), bytes.readUInt32LE(at + 42)]
    if (bytes.toString('utf8', at + 46, at + 46 + name) === wanted) {
      const from = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28)
      const packed = bytes.subarray(from, from + size)
      return (method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: 30_000_000 })).toString('utf8')
    }
    at += 46 + name + extra + comment
  }
  return undefined
}
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }
/** The words of a Word file, or null when it is not one. */
export function readDocx(bytes: Buffer): string | null {
  let xml: string | undefined
  try { xml = unzip(bytes, 'word/document.xml') } catch { return null }
  if (xml === undefined) return null
  let text = ''
  for (const [piece, words] of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<\/w:p>|<\/w:tc>|<\/w:tr>/g)) {
    if (words !== undefined) text += words
    else if (piece === '<w:tab/>') text += '\t'
    else if (piece === '</w:tc>') text = `${text.trimEnd()} | `
    else text += '\n'
  }
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => (name[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, Number(name[1]?.toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1)))) : ENTITIES[name] ?? whole)).trim()
}
