/* Ek chat ka Word document — wahi jo CRM ka "Download chat" banata hai.
 *
 * Endpoint browser ke token se chalta hai, isliye yeh script wahi kaam seedha
 * database se karta hai: wahi tarteeb, wahi shakl, wahi images. Kuch badalta
 * nahi — sirf padh kar file likhta hai.
 *
 * istemal: node export-chat.mjs <conversation_id> <out.doc>
 */
import fs from 'node:fs'
import pg from 'pg'
import { Document, Packer, Paragraph, TextRun, ImageRun, AlignmentType, HeadingLevel } from 'docx'
import sizeOfMod from 'image-size'
import { getArtworkFileByName } from './artwork-capture.js'

const sizeOf = sizeOfMod.default || sizeOfMod.imageSize || sizeOfMod
const [convId, outPath] = process.argv.slice(2)
const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL, max: 2 })

const { rows: convRows } = await pool.query(
  `SELECT c.conversation_id::text AS id, c.legacy_id, cu.full_name
     FROM app.conversations c JOIN app.customers cu ON cu.customer_id=c.customer_id
    WHERE c.conversation_id = $1`, [convId])
const conv = convRows[0]
if (!conv) { console.log('conversation nahi mili'); process.exit(1) }

const { rows: msgs } = await pool.query(
  `SELECT direction, body, attachments, sent_at, created_at
     FROM app.messages WHERE conversation_id = $1
    ORDER BY COALESCE(sent_at, created_at) ASC NULLS LAST`, [convId])

const custName = conv.full_name || 'Customer'
const channel = String(conv.legacy_id || '').startsWith('ig:') ? 'Instagram' : 'Facebook'
const RASTER = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp'])
const fmtTs = (m) => {
  const d = m.sent_at || m.created_at
  return d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
}

const children = [
  new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(custName)] }),
  new Paragraph({ spacing: { after: 160 }, children: [new TextRun({
    text: `${channel} · ${msgs.length} messages · exported ${new Date().toLocaleString('en-GB')}`,
    color: '888888', size: 18 })] }),
]

let lastDay = '', shown = 0, withImage = 0
for (const m of msgs) {
  const isIn = m.direction === 'in'
  const who = isIn ? custName : 'Agent'
  const ts = fmtTs(m)
  const align = isIn ? AlignmentType.LEFT : AlignmentType.RIGHT
  const day = (ts.split(',')[0] || '').trim()
  if (day && day !== lastDay) {
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200, after: 60 },
      children: [new TextRun({ text: `— ${day} —`, color: '9aa0a6', size: 16 })] }))
    lastDay = day
  }
  children.push(new Paragraph({ alignment: align, spacing: { before: 140 },
    children: [new TextRun({ text: `${who} · ${ts}`, bold: true, size: 15, color: '5b6470' })] }))

  if (m.body) {
    const lines = String(m.body).split('\n')
    children.push(new Paragraph({ alignment: align,
      children: lines.map((ln, i) => new TextRun({ text: ln, break: i > 0 ? 1 : 0, size: 22 })) }))
  }

  for (const a of (m.attachments || [])) {
    if (a?.type !== 'image' || !a.name) continue
    try {
      const f = await getArtworkFileByName(a.name)
      if (f?.image_data) {
        let ext = String(f.file_type || 'jpg').toLowerCase()
        if (ext === 'jpeg') ext = 'jpg'
        const buf = Buffer.from(f.image_data)
        if (RASTER.has(ext)) {
          let w = 340, h = 255
          try { const dim = sizeOf(buf); if (dim?.width) { w = Math.min(340, dim.width); h = Math.round(dim.height * (w / dim.width)) } } catch { /* default */ }
          children.push(new Paragraph({ alignment: align, spacing: { before: 40, after: 40 },
            children: [new ImageRun({ data: buf, transformation: { width: w, height: h } })] }))
          withImage++
        } else {
          children.push(new Paragraph({ alignment: align, children: [new TextRun({ text: `[image: ${ext}]`, italics: true, color: '888888', size: 16 })] }))
        }
      } else {
        children.push(new Paragraph({ alignment: align, children: [new TextRun({ text: '[image unavailable]', italics: true, color: 'b00000', size: 16 })] }))
      }
    } catch { /* skip */ }
  }
  shown++
}

const doc = new Document({ sections: [{ children }] })
fs.writeFileSync(outPath, await Packer.toBuffer(doc))
console.log(`${custName} (${channel})`)
console.log(`  messages likhe : ${shown}`)
console.log(`  images shaamil : ${withImage}`)
console.log(`  file           : ${outPath}`)
await pool.end()
process.exit(0)
