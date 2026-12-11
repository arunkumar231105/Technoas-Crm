// ── Payment Link tab ─────────────────────────────────────────────────────────
// Wahi kaam jo sidebar ke "Payment Link" safhe par hota hai, magar chat ke
// andar: ek raqam tay karo aur Printshop ka pay link bana kar customer ko bhej
// do.
//
// Isay saath wale "Payment" tab se mat milayein: wo tab har invoice ka apna link
// dikhata hai (jo invoice bhejte waqt banta hai). Yahan link kisi invoice ka
// mohtaj nahi — advance, jama shuda raqam, ya koi bhi aisi adaigi jis ke liye
// abhi bill nahi bana.
//
// Paisa poora ka poora Printshop ka maamla hai: wahi customer banata hai, wahi
// link banata hai, raqam usi par likh deta hai, paisa wahi leta hai aur apne
// khaton me darj karta hai.
//
// Customer wahi hota hai jo is chat ka hai — naam chat se aata hai. Agar ye chat
// abhi Printshop customer nahi bani, to "Generate" pehle customer banata hai
// (chat ki details se), phir link. Sidebar wale safhe par customer dhoonda ja
// sakta hai; yahan dhoondna rakhna khatarnak hota — kisi aur ki chat khol kar
// ghalat shakhs ko bill bhej dena bohat asaan ho jata.
//
// Har link URL ke saath dobara dikhta hai (Copy / Send), aur tab khula ho to
// har kuch second baad Printshop se status poocha jata hai — payment aate hi
// agent ko "Payment received" dikh jata hai. Asal kaam AdvancePaymentLink me.
import { AdvancePaymentLink } from './AdvancePaymentLink.jsx'

// latestLink / alwaysShowLink / onLinkSent: Pre-Order → Links (XvLinks) ke liye — seedhe AdvancePaymentLink ko.
export default function PrintshopPaymentLinkTab({ conversationId, lead, notify, active = true, latestLink, alwaysShowLink, onLinkSent }) {
  if (lead?.loading) {
    return <div className="ps-embed-shell"><p className="py-6 text-center text-[12px] text-slate-400">Loading…</p></div>
  }
  if (lead?.error) {
    return (
      <div className="ps-embed-shell">
        <div className="rounded-lg border border-dashed border-rose-200 bg-rose-50/50 p-5 text-center">
          <p className="text-[12px] font-semibold text-rose-700">Printshop is not reachable</p>
          <p className="mt-1 text-[11px] text-rose-600">{lead.error}</p>
          <button onClick={lead.reload} className="mt-2 rounded-md bg-rose-600 px-3 py-1 text-[11px] font-bold text-white">Retry</button>
        </div>
      </div>
    )
  }
  return (
    <div className="ps-embed-shell">
      <div className="mx-auto max-w-xl">
        <AdvancePaymentLink conversationId={conversationId} lead={lead} notify={notify} active={active}
          latestLink={latestLink} alwaysShowLink={alwaysShowLink} onLinkSent={onLinkSent} />
      </div>
    </div>
  )
}
