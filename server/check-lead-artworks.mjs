/* Sirf padhta hai: CRM ka artwork panel is chat par kya dikhata hai. */
import { leadArtworks } from './artwork-capture.js'

const out = await leadArtworks(process.argv[2])
console.log('folder :', out.folder, out.reason ? `(${out.reason})` : '')
console.log('kul    :', (out.artworks || []).length)
for (const a of (out.artworks || []).slice(0, 12)) {
  console.log(`   ${a.stage ? String(a.stage).padEnd(3) : '?  '}  ${a.name}`)
}
process.exit(0)
