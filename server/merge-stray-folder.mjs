/* Ek customer ka purana, haath se bana folder uske asal folder me mila deta hai.
 *
 * Do customers ke Leads 2.0 me do-do folder nikle: ek convention wala
 * (260812_Thomas_Garcia) jise CRM aur Design Studio dono jaante hain, aur ek
 * saada naam wala (Thomas Garcia) jo kisi ne khud banaya tha. Jo files us
 * doosre me pari hain wo kahin nazar nahi aatin — na CRM ke panel me, na vault
 * ke customer me — kyunke dono uske asal folder me dekhte hain.
 *
 * Naam yahan theek nahi kiye jaate. File ka naam uski pehchaan hai; usay badalna
 * alag faisla hai. Yeh sirf usay wahan le jata hai jahan dekha jata hai.
 *
 * Bina --apply ke kuch nahi hota: sirf batata hai kya hilega.
 */
import { ncList, ncMove, ncExists, ncEnsureFolder, ncConfigured, NC_ROOT } from './nextcloud.js'

const APPLY = process.argv.includes('--apply')
const [from, to] = process.argv.slice(2).filter((a) => !a.startsWith('--'))

if (!ncConfigured()) { console.log('NextCloud set nahi hai'); process.exit(1) }
if (!from || !to) { console.log('istemal: node merge-stray-folder.mjs "<purana folder>" "<asal folder>" [--apply]'); process.exit(1) }

console.log(`${from}  ->  ${to}${APPLY ? '' : '   (dry run)'}\n`)

let moved = 0, skipped = 0
for (const sub of await ncList(`${NC_ROOT}/${from}`)) {
  if (!sub.isDir) continue
  // Thumbnails hamare apne banaye hue hain — asal folder me dobara ban jayenge.
  if (/^thumbnails$/i.test(sub.name)) { console.log(`   [chhoda] ${sub.name}/ — hamare apne thumbnail`); continue }

  // Us customer ke asal folder me jo spelling pehle se chalti hai wahi rakho.
  const target = /^artworks?$/i.test(sub.name) ? 'Artworks'
    : /^(references?|reference_files)$/i.test(sub.name) ? 'references'
    : /^mock-?ups?$/i.test(sub.name) ? 'Mockups'
    : /^gang-?sheets?$/i.test(sub.name) ? 'Gangsheets'
    : sub.name

  for (const f of await ncList(`${NC_ROOT}/${from}/${sub.name}`)) {
    if (f.isDir) continue
    const src = `${NC_ROOT}/${from}/${sub.name}/${f.name}`
    const dst = `${NC_ROOT}/${to}/${target}/${f.name}`
    if (await ncExists(dst)) { console.log(`   [chhoda] ${sub.name}/${f.name} — wahan pehle se hai`); skipped++; continue }
    if (!APPLY) { console.log(`   ${sub.name}/${f.name}  ->  ${target}/${f.name}`); moved++; continue }
    await ncEnsureFolder([...NC_ROOT.split('/').filter(Boolean), to, target])
    if (await ncMove(src, dst)) { console.log(`   ok  ${sub.name}/${f.name}  ->  ${target}/`); moved++ }
    else { console.log(`   FAIL  ${sub.name}/${f.name}`); skipped++ }
  }
}
console.log(`\n${APPLY ? 'hile' : 'hilenge'}: ${moved}   chhode: ${skipped}`)
process.exit(0)
