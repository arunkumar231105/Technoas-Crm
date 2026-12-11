/* Ek artwork ka naam badalta hai, usi folder ke andar.
 *
 * Naam is dukaan me design ki pehchaan hai, isliye yeh halka kaam nahi. Chalane
 * ki wajah sirf ek hai: do alag customers ki file ka naam bilkul ek nikla, jis
 * se ghalat artwork chhap sakti hai.
 *
 * Bina --apply ke kuch nahi hota. Agar nayi jagah par pehle se koi file ho to
 * rukta hai — badalna hai, mitana nahi.
 */
import { ncExists, ncMove, ncConfigured, NC_ROOT } from './nextcloud.js'

const APPLY = process.argv.includes('--apply')
const [dir, oldName, newName] = process.argv.slice(2).filter((a) => !a.startsWith('--'))

if (!ncConfigured()) { console.log('NextCloud set nahi hai'); process.exit(1) }
if (!dir || !oldName || !newName) {
  console.log('istemal: node rename-artwork.mjs "<folder/sub>" "<purana naam>" "<naya naam>" [--apply]')
  process.exit(1)
}

const src = `${NC_ROOT}/${dir}/${oldName}`
const dst = `${NC_ROOT}/${dir}/${newName}`

if (!(await ncExists(src))) { console.log(`nahi mila: ${src}`); process.exit(1) }
if (await ncExists(dst)) { console.log(`ruk gaya — wahan pehle se hai: ${dst}`); process.exit(1) }

console.log(`${dir}/`)
console.log(`   ${oldName}`)
console.log(`-> ${newName}${APPLY ? '' : '   (dry run)'}`)

if (APPLY) console.log(await ncMove(src, dst) ? '\nho gaya' : '\nFAIL')
process.exit(0)
