import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import MobileNav, { closeNav } from './MobileNav.jsx'
import { can } from '../lib/auth.js'
import { api } from '../lib/api.js'
import { printshop } from '../lib/printshop.js'

// CRM ka EK hi sidebar — Inbox page bhi yahi use karta hai.
//
// Naya menu (owner ka mockup, 18 Nov 2026): Dashboard, Leads, Unified Inbox (har channel
// alag, apni ginti ke saath), CRM 360, Tasks, Notifications, Alerts, Design Studio,
// Reports … Admin Panel, Settings. Owner: "jo windows match ho rahi hain woh rehne do, jo
// nahi ho rahi woh bhi rehne do" — is liye CRM ke saare purane safhe bhi isi menu me hain
// (AI Tools, Sales Tools, Admin Panel ke andar). Mockup ke jo hisse abhi bane hi nahi
// (WhatsApp, Email, TikTok, Marketplace, Blanktex, Knowledge Base …) wo halke rang me
// "Soon" ke saath dikhte hain — click nahi hote, aur koi farzi ginti nahi. Koi channel
// jud jaye to us item se `soon` hata kar `to` de do. "Dashboard" = Reports (owner ka faisla).
// 23 Nov 2026 (owner: "sidebar bohat jagah leta hai"): Soon wale ab default CHHUPE hain;
// neeche "Show coming soon (N)" se dikhte hain, browser yaad rakhta hai (sbShowSoon).
//
// Props (sirf Inbox page deta hai; baaki pages ko kuch nahi dena):
//   counts    { inbox, bookmarks, crm360, byChannel } — live ginti; na do to har 30s stats se
//   collapsed / onToggle — Inbox page apna collapse khud sambhalta hai (#app-shell grid)
const sv = (d, extra) => <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...extra}>{d}</svg>
const I = {
  home: <><path d="m3 10 9-7 9 7"/><path d="M5 9v11a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9"/></>,
  leads: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></>,
  inbox: <><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z"/></>,
  layers: <><path d="m12 2 10 5-10 5L2 7z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/></>,
  mail: <><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></>,
  phone: <><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/><path d="M15 3a6 6 0 0 1 6 6M15 7a2 2 0 0 1 2 2"/></>,
  cart: <><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h8.7a2 2 0 0 0 2-1.6L22 7H6"/></>,
  flask: <><path d="M9 3h6"/><path d="M10 3v6L4.5 18.5A2 2 0 0 0 6.2 21.5h11.6a2 2 0 0 0 1.7-3L14 9V3"/><path d="M7 15h10"/></>,
  crm360: <><circle cx="9" cy="7" r="4"/><path d="M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/><path d="M17 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.9"/></>,
  tasks: <><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/></>,
  shirt: <path d="M20.4 3.5 16 2a4 4 0 0 1-8 0L3.6 3.5a2 2 0 0 0-1.3 2.2l.6 3.5a1 1 0 0 0 1 .8H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.1a1 1 0 0 0 1-.8l.6-3.5a2 2 0 0 0-1.3-2.2z"/>,
  bell: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></>,
  alerts: <><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></>,
  palette: <><circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2a10 10 0 0 0 0 20c.9 0 1.7-.8 1.7-1.7 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.8-1.7 1.7-1.7h2a5.6 5.6 0 0 0 5.4-5.5C22 6 17.5 2 12 2z"/></>,
  reports: <><path d="M3 3v18h18"/><rect x="7" y="12" width="3" height="6" rx="1"/><rect x="12" y="7" width="3" height="11" rx="1"/><rect x="17" y="10" width="3" height="8" rx="1"/></>,
  book: <><path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/></>,
  mentions: <><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></>,
  bookmarks: <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>,
  ai: <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>,
  after: <><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></>,
  mapping: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></>,
  dedup: <><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></>,
  tools: <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>,
  pay: <><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></>,
  truck: <><path d="M10 17h4V5H2v12h3M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h1"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></>,
  catalog: <><path d="M3 9l1.5-5h15L21 9"/><path d="M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z"/><path d="M5 13.5V20h14v-6.5"/></>,
  calc: <><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15v3"/></>,
  vault: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5V6M15.5 12H18M12 15.5V18M8.5 12H6"/></>,
  printer: <><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></>,
  mockup: <><path d="M20.4 3.5 16 2a4 4 0 0 1-8 0L3.6 3.5a2 2 0 0 0-1.3 2.2l.6 3.5a1 1 0 0 0 1 .8H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.1a1 1 0 0 0 1-.8l.6-3.5a2 2 0 0 0-1.3-2.2z"/><rect x="9.5" y="11" width="5" height="4" rx="1"/></>,
  admin: <><circle cx="12" cy="8" r="3.5"/><path d="M5 21v-1.5A5.5 5.5 0 0 1 10.5 14h3a5.5 5.5 0 0 1 5.5 5.5V21"/><circle cx="4.5" cy="9" r="2.2"/><circle cx="19.5" cy="9" r="2.2"/></>,
  team: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/></>,
  roles: <><path d="M12 2 4 5v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V5z"/><path d="m9 12 2 2 4-4"/></>,
  meta: <path d="M22 12c0-5.5-4.5-10-10-10S2 6.5 2 12c0 5 3.7 9.1 8.4 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.3v7C18.3 21.1 22 17 22 12z"/>,
  integrations: <><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></>,
}

// Channel ke rangeen nishan (chhote tile) — mockup ki tarah, har channel pehchana jaye.
const tile = (bg, child, fg = '#fff') => (
  <span aria-hidden="true" className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[11px] font-black leading-none" style={{ background: bg, color: fg }}>{child}</span>
)
const mini = (d, stroke = '#fff', w = 14) => <svg width={w} height={w} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const LOGO = {
  whatsapp: tile('#25D366', mini(<><path d="M3 21l1.7-5A8.5 8.5 0 1 1 8 19.3z"/><path d="M9 9.5c.3 2 2.5 4.3 4.8 4.8l1-1.2 1.7.8c-.2 1-.9 1.6-2 1.6-3 0-6.5-3.4-6.5-6.4 0-1.1.6-1.9 1.6-2l.7 1.7z" fill="#fff" stroke="none"/></>)),
  messenger: tile('linear-gradient(135deg,#0099FF,#A033FF,#FF5280)', mini(<path d="m6 14 4-4 3 2.5L18 9l-4 4.5-3-2.5z" fill="#fff" stroke="none"/>)),
  instagram: tile('linear-gradient(45deg,#FEDA75,#FA7E1E 30%,#D62976 60%,#962FBF 85%,#4F5BD5)', mini(<><rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.6"/><circle cx="17" cy="7" r=".8" fill="#fff"/></>)),
  email: tile('rgba(255,255,255,.08)', mini(I.mail, '#cbd5e1')),
  gads: tile('rgba(255,255,255,.08)', <svg width="15" height="15" viewBox="0 0 24 24"><path d="M9.5 3.5 2.6 15.4a3.3 3.3 0 0 0 5.7 3.3l6.9-11.9z" fill="#FBBC04"/><path d="M14.5 3.5a3.3 3.3 0 0 0-5.7 3.3l6.9 11.9a3.3 3.3 0 0 0 5.7-3.3z" fill="#4285F4"/><circle cx="5.5" cy="17.4" r="3.3" fill="#34A853"/></svg>),
  tiktok: tile('#000', mini(<path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5M14 3c.4 2.5 2 4 4.5 4.3" stroke="#fff"/>)),
  x: tile('#000', mini(<path d="M4 4l16 16M20 4 4 20" stroke="#fff"/>, '#fff', 12)),
  voice: tile('rgba(255,255,255,.08)', mini(I.phone, '#cbd5e1')),
  amazon: tile('#fff', <span style={{ fontFamily: 'Arial', fontSize: 13 }}>a</span>, '#111'),
  ebay: tile('#fff', <span style={{ fontSize: 8, letterSpacing: '-.5px' }}><b style={{ color: '#E53238' }}>e</b><b style={{ color: '#0064D2' }}>b</b><b style={{ color: '#F5AF02' }}>a</b><b style={{ color: '#86B817' }}>y</b></span>),
  etsy: tile('#F1641E', <span style={{ fontFamily: 'Georgia, serif', fontSize: 13 }}>E</span>),
  faire: tile('#111', <span style={{ fontFamily: 'Georgia, serif', fontSize: 13 }}>F</span>),
  walmart: tile('#0071DC', mini(<path d="M12 3v6M12 15v6M4.2 7.5l5.2 3M14.6 13.5l5.2 3M4.2 16.5l5.2-3M14.6 10.5l5.2-3" stroke="#FFC220"/>)),
}

// 25 Nov 2026 (owner: admin decide kare kaun kya dekhe): har asli item ki apni `perm`
// chabi (Roles & Access → User access se har shakhs ke liye Allow/Block). `perm` array
// ho to SAB chahiye. Inbox ke items jaan-boojh kar bina perm — Inbox hi ghar hai.
// Menu ka naqsha. key = `active` prop (pages wahi bhejte hain), perm = can() check,
// badge = ginti ki chabi, soon = abhi bana nahi (halka, click nahi), children = andar ki list.
const INBOX = '/dashboard?view=all&channel='
const NAV = [
  { key: 'dashboard', label: 'Dashboard', tip: 'Overview — opens Reports', to: '/reports', icon: I.home, perm: 'page:reports' },
  { key: 'leads', label: 'Leads', to: '/leads', icon: I.leads, perm: 'page:leads' },
  // Customer ko jo bhejte hain (artworks, receipts, documents, shipments) — owner ka mockup, 18 Nov 2026.
  { key: 'output-vault', label: 'Output Vault', tip: 'What we send to customers — artworks, payments, documents, shipments', to: '/output-vault', icon: I.vault, perm: 'page:output-vault' },
  { key: 'g-inbox', label: 'Unified Inbox', to: INBOX, icon: I.inbox, badge: 'inbox', badgeNoun: 'unread', perm: 'page:inbox', children: [
    { key: 'inbox', label: 'All Channels', to: INBOX, icon: I.layers, badge: 'inbox', badgeNoun: 'unread' },
    { key: 'ch-whatsapp', label: 'WhatsApp', to: INBOX + 'WhatsApp', logo: LOGO.whatsapp, badge: 'ch:WhatsApp', badgeNoun: 'unread' },
    { key: 'ch-messenger', label: 'Messenger', to: INBOX + 'Facebook', logo: LOGO.messenger, badge: 'ch:Facebook', badgeNoun: 'unread' },
    { key: 'ch-instagram', label: 'Instagram', to: INBOX + 'Instagram', logo: LOGO.instagram, badge: 'ch:Instagram', badgeNoun: 'unread' },
    { key: 'ch-email', label: 'Email', logo: LOGO.email, soon: true },
    { key: 'ch-gads', label: 'Google Ads Leads', logo: LOGO.gads, soon: true },
    { key: 'ch-tiktok', label: 'TikTok', logo: LOGO.tiktok, soon: true },
    { key: 'ch-x', label: 'X / Twitter', logo: LOGO.x, soon: true },
    { key: 'ch-voice', label: 'Voice & SMS', logo: LOGO.voice, soon: true },
    { key: 'g-market', label: 'Marketplace', icon: I.cart, children: [
      { key: 'mk-amazon', label: 'Amazon', logo: LOGO.amazon, soon: true },
      { key: 'mk-ebay', label: 'eBay', logo: LOGO.ebay, soon: true },
      { key: 'mk-etsy', label: 'Etsy', logo: LOGO.etsy, soon: true },
      { key: 'mk-faire', label: 'Faire', logo: LOGO.faire, soon: true },
      { key: 'mk-walmart', label: 'Walmart', logo: LOGO.walmart, soon: true },
      { key: 'mk-tiktokshop', label: 'TikTok Shop', logo: LOGO.tiktok, soon: true },
    ] },
    { key: 'mentions', label: 'Mentions', to: '/dashboard?view=mentions', icon: I.mentions },
    { key: 'bookmarks', label: 'Bookmarks', to: '/dashboard?view=bookmarks', icon: I.bookmarks, badge: 'bookmarks', badgeNoun: 'saved' },
  ] },
  { key: 'crm360', label: 'CRM 360', tip: 'CRM 360 — converted customers', to: '/dashboard?view=converted', icon: I.crm360, badge: 'crm360', badgeNoun: 'unread', perm: 'page:crm360' },
  // Owner 28 Nov 2026: CRM ki practice copy (25 dummy chats, alag database) — /crm-test/ par, isi tab me.
  { key: 'crm-test', label: 'CRM Test', tip: 'CRM Test — practice copy with 25 dummy chats. Nothing reaches customers.', href: '/crm-test/dashboard', sameTab: true, icon: I.flask, perm: 'cap:assign_chats' },
  // Owner 9 Dec 2026: Catalog apni jagah (Sales Tools se bahar), CRM Test ke neeche — styles, photos aur product catalog sheets.
  { key: 'catalog', label: 'Catalog', tip: 'Blanktex styles, colour photos & product catalog sheets', to: '/apparel-catalog', icon: I.catalog, perm: 'page:products' },
  // Owner 9 Dec 2026: Order Fulfillment & Shipping Planner — abhi sirf UI (data/functionality baad me).
  { key: 'shipping-planner', label: 'Shipping Planner', tip: 'Order fulfillment & shipping planner — factory, carrier and service per sales order', to: '/shipping-planner', icon: I.truck, perm: 'page:output-vault' },
  { key: 'tasks', label: 'Tasks', to: '/tasks', icon: I.tasks, perm: 'page:tasks' },
  { key: 'blanktex', label: 'Blanktex', icon: I.shirt, soon: true },
  { key: 'notifications', label: 'Notifications', tip: 'Printshop notifications', to: '/notifications', icon: I.bell, badge: 'notif', badgeNoun: 'unread', perm: 'page:notifications' },
  { key: 'alerts', label: 'Alerts', tip: 'Customers waiting for a reply (1 minute +)', to: '/alerts', icon: I.alerts, badge: 'alerts', badgeNoun: 'unread', perm: 'page:alerts' },
  // 21 Nov 2026 (owner): Artwork Vault apni jagah, Design Studio ke neeche nahi — wahi files jo Design Studio aur Printshop me.
  { key: 'ds-vault', label: 'Artwork Vault', tip: 'Every customer artwork in Nextcloud — the same vault as Design Studio and Printshop', to: '/ds-vault', icon: I.vault, perm: 'page:ds-vault' },
  { key: 'g-design', label: 'Design Studio', to: '/ds/mockupv2', icon: I.palette, perm: 'page:design-studio', children: [
    { key: 'ds-mockupv2', label: 'Mockup Engine', tip: 'Design Studio’s mockup engine — garment, colour, size and placement', to: '/ds/mockupv2', icon: I.mockup, perm: 'page:design-studio' },
    // 10 Dec 2026 (owner): Design Studio ka Print Ready page bhi CRM ke andar.
    { key: 'ds-printready', label: 'Print Ready', tip: 'Design Studio’s Print Ready — inspect, upscale and export a DTF print file, then Run QA', to: '/ds/printready', icon: I.printer, perm: 'page:design-studio' },
  ] },
  { key: 'reports', label: 'Reports', to: '/reports', icon: I.reports, perm: 'page:reports' },
  { key: 'knowledge', label: 'Knowledge Base', icon: I.book, soon: true },
  { key: 'g-ai', label: 'AI Tools', to: '/ai-mapping', icon: I.ai, children: [
    { key: 'ai-assistant', label: 'AI Prompting', to: '/ai-assistant', icon: I.ai, perm: 'page:ai-assistant' },
    { key: 'after-session', label: 'After Session', to: '/after-session', icon: I.after, perm: 'page:after-session' },
    { key: 'ai-mapping', label: 'AI Mapping', to: '/ai-mapping', icon: I.mapping, perm: 'page:ai-mapping' },
    { key: 'artwork-dedup', label: 'Artwork Dedup', to: '/artwork-dedup', icon: I.dedup, perm: 'page:artwork-dedup' },
  ] },
  { key: 'g-sales', label: 'Sales Tools', to: '/payment-link', icon: I.tools, children: [
    { key: 'payment-link', label: 'Payment Link', tip: 'Generate a Printshop payment link for any customer', to: '/payment-link', icon: I.pay, perm: 'page:payment-link' },
    { key: 'gs-calculator', label: 'GS Price Calculator', tip: 'Gang sheet price — 22" roll, MaxRects packing', to: '/gs-calculator', icon: I.calc, perm: 'page:gs-calculator' },
    // Apparel catalog admin — alag app, apni login ke saath naye tab me.
    { key: 'catalog-admin', label: 'Catalog Admin', tip: 'Apparel catalog — styles, photos & quote requests (opens in a new tab)', href: import.meta.env.VITE_CATALOG_ADMIN_URL || 'http://31.97.110.197:8110/admin', icon: I.catalog, perm: 'page:catalog-admin' },
  ] },
  { divider: true },
  { key: 'g-admin', label: 'Admin Panel', to: '/admin', icon: I.admin, children: [
    { key: 'admin', label: 'Admin Panel', to: '/admin', icon: I.admin, perm: ['cap:manage_users', 'page:admin'] },
    { key: 'team', label: 'Users', to: '/team', icon: I.team, perm: 'page:team' },
    { key: 'roles', label: 'Roles & Access', to: '/roles', icon: I.roles, perm: 'cap:manage_roles' },
    { key: 'connect-meta', label: 'Connect Meta', to: '/connect-meta', icon: I.meta, perm: 'page:connect-meta' },
    { key: 'integrations', label: 'Integrations', to: '/integrations', icon: I.integrations, perm: 'page:integrations' },
  ] },
  { key: 'settings', label: 'Settings', to: '/settings', icon: I.settings, perm: 'page:settings' },
]

// Ijazat aur Settings me chhupaye gaye items nikaal kar. Khali guchha (sab bachche
// ijazat se bahar) poora hat jata hai; guchhe ka link pehle bache hue bachche par.
// hideSoon: Soon wale bhi nikaal do (sirf jo safha khula hai wo kabhi nahi chhupta).
function visible(list, off, hideSoon = false, active = null) {
  const out = []
  for (const it of list) {
    if (it.divider) { out.push(it); continue }
    if (off.includes(it.key) || (it.perm && ![].concat(it.perm).every(can))) continue
    if (hideSoon && it.soon && it.key !== active) continue
    if (it.children) {
      const kids = visible(it.children, off, hideSoon, active)
      if (!kids.length) continue
      const first = kids.find((k) => k.to || k.href)
      out.push({ ...it, children: kids, to: it.to && kids.some((k) => k.to === it.to) ? it.to : first?.to || it.to })
    } else out.push(it)
  }
  return out
}
const hasKey = (it, key) => it.key === key || (it.children || []).some((k) => hasKey(k, key))
const countSoon = (list) => list.reduce((n, it) => n + (it.children ? countSoon(it.children) : it.soon ? 1 : 0), 0)

const SOON_KEY = 'sbShowSoon'
const readSoon = () => { try { return localStorage.getItem(SOON_KEY) === '1' } catch { return false } }

const OPEN_KEY = 'sbGroupsOpen'
const readOpen = () => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) || 'null') || { 'g-inbox': true } } catch { return { 'g-inbox': true } } }

export default function SidebarCrm({ active, counts, collapsed: collapsedProp, onToggle }) {
  // Desktop sidebar collapse — same localStorage key as the Inbox page.
  const [collapsedOwn, setCollapsedOwn] = useState(() => localStorage.getItem('sidebarCollapsed') === '1')
  const controlled = collapsedProp !== undefined
  const collapsed = controlled ? collapsedProp : collapsedOwn
  const [desk, setDesk] = useState(() => typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    if (!window.matchMedia) return undefined
    const mq = window.matchMedia('(min-width: 1024px)'), on = () => setDesk(mq.matches)
    mq.addEventListener?.('change', on); return () => mq.removeEventListener?.('change', on)
  }, [])
  const toggle = controlled ? onToggle : () => setCollapsedOwn((v) => { const n = !v; localStorage.setItem('sidebarCollapsed', n ? '1' : '0'); return n })

  // Badges — Inbox page apni live ginti deta hai; baaki pages har 30s stats se.
  const live = !!counts
  const [stats, setStats] = useState(null)
  const [hiddenItems, setHiddenItems] = useState([])
  useEffect(() => {
    api.get('/api/sidebar-items')
      .then((d) => setHiddenItems(Array.isArray(d?.hidden) ? d.hidden : []))
      .catch(() => setHiddenItems([]))
  }, [])
  useEffect(() => {
    if (live) return undefined
    let on = true
    const load = () => api.get('/api/inbox/stats').then((s) => {
      if (on && s) setStats({ inbox: Math.max(0, (s.unread || 0) - (s.convertedUnread || 0)), bookmarks: s.bookmarked || 0, crm360: s.convertedUnread || 0, byChannel: s.byChannelUnread || {} })
    }).catch(() => {})
    load(); const t = setInterval(load, 30000); return () => { on = false; clearInterval(t) }
  }, [live])
  // Alerts ki ginti apni — kitne customer 1 minute se jawab ke intezar me (agent ko apne).
  const [alertN, setAlertN] = useState(0)
  useEffect(() => {
    let on = true
    const load = () => { if (document.hidden) return; api.get('/api/chat-alerts').then((d) => { if (on) setAlertN(Array.isArray(d?.rows) ? d.rows.length : 0) }).catch(() => {}) }
    load(); const t = setInterval(load, 30000); return () => { on = false; clearInterval(t) }
  }, [])
  // Printshop ki an-parhi notifications (wahi jo Inbox ki ghanti dikhati hai).
  const [notifN, setNotifN] = useState(0)
  useEffect(() => {
    let on = true
    const load = () => { if (document.hidden) return; printshop.notifications.list(1).then((r) => { if (on) setNotifN(Number(r?.unread) || 0) }).catch(() => {}) }
    // Notifications page par read/unread hua (ya nayi khabar aayi) — ginti foran taaza.
    window.addEventListener('crm-notif-changed', load); window.addEventListener('crm-notif-new', load)
    load(); const t = setInterval(load, 60000)
    return () => { on = false; clearInterval(t); window.removeEventListener('crm-notif-changed', load); window.removeEventListener('crm-notif-new', load) }
  }, [])
  const src = counts || stats || {}
  const byCh = src.byChannel || {}
  const badgeOf = (k) => {
    if (!k) return 0
    if (k.startsWith('ch:')) return Number(byCh[k.slice(3)]) || 0
    return Number({ ...src, alerts: alertN, notif: notifN }[k]) || 0
  }

  // Guchhe khule/band — browser yaad rakhta hai; jis guchhe me chuna hua safha ho wo khula.
  const [open, setOpen] = useState(readOpen)
  const isOpen = (it) => open[it.key] ?? hasKey(it, active)
  const flip = (it) => setOpen((o) => { const n = { ...o, [it.key]: !isOpen(it) }; try { localStorage.setItem(OPEN_KEY, JSON.stringify(n)) } catch { /* private */ } return n })

  // Notifications (23 Nov 2026): apna page hai (/notifications, PrintShop jaisa) — ab
  // ghanti ka dropdown nahi khulta, is liye ye ek aam link hai.

  // Soon wale dikhayein ya nahi — default nahi; browser yaad rakhta hai.
  const [showSoon, setShowSoon] = useState(readSoon)
  const flipSoon = () => setShowSoon((v) => { const n = !v; try { localStorage.setItem(SOON_KEY, n ? '1' : '0') } catch { /* private */ } return n })
  const soonN = countSoon(visible(NAV, hiddenItems))
  const items = visible(NAV, hiddenItems, !showSoon, active)

  const Badge = ({ it, n, small }) => (n > 0 ? (
    <span className={`sb-txt ml-auto min-w-[1.6rem] shrink-0 rounded-full px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums ${it.key === 'inbox' && active === 'inbox' ? 'bg-transparent text-white ring-1 ring-white/70' : it.badgeNoun === 'unread' && !small ? 'bg-rose-500 text-white' : 'bg-white/10 text-slate-200'}`}>
      <span aria-hidden="true">{n}</span><span className="sr-only">{`, ${n} ${it.badgeNoun || ''}`.trimEnd()}</span>
    </span>
  ) : null)

  const glyph = (it) => it.logo || sv(it.icon)
  const iconOnly = collapsed && desk
  const rowCls = (it, depth) => {
    if (iconOnly) return `flex w-full items-center justify-center rounded-xl py-2.5 ${active === it.key ? 'bg-gradient-to-r from-brand-600 to-brand-500 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white'}`
    const pad = depth === 0 ? 'px-3 py-2.5 text-[14px]' : depth === 1 ? 'px-2.5 py-1.5 text-[13px]' : 'px-2 py-1.5 text-[12.5px]'
    const base = `flex w-full items-center gap-3 rounded-xl ${pad} `
    if (it.soon) return base + 'cursor-default text-slate-500'
    if (active === it.key) return base + 'bg-gradient-to-r from-brand-600 to-brand-500 font-semibold text-white shadow-lg shadow-brand-900/30'
    return base + 'font-medium text-slate-300 hover:bg-white/5 hover:text-white'
  }

  function row(it, depth) {
    if (it.soon && iconOnly) return null
    const n = badgeOf(it.badge)
    const inner = (
      <>
        <span className={`grid shrink-0 place-items-center ${it.soon ? 'opacity-50' : ''}`}>{glyph(it)}</span>
        <span className={`sb-txt min-w-0 flex-1 truncate text-left ${it.soon ? 'opacity-60' : ''}`}>{it.label}</span>
        {it.soon
          ? <span className="sb-txt ml-auto shrink-0 rounded-full border border-white/10 px-1.5 py-px text-[9.5px] font-semibold uppercase tracking-wide text-slate-500">Soon</span>
          : <Badge it={it} n={n} small={depth > 0 && it.badgeNoun !== 'unread'} />}
      </>
    )
    if (it.soon) return <div aria-disabled="true" title={`${it.label} — not connected yet`} className={rowCls(it, depth)}>{inner}</div>
    if (it.href && it.sameTab) return <a href={it.href} title={it.tip || it.label} className={rowCls(it, depth)}>{inner}</a>
    if (it.href) return (
      <a href={it.href} target="_blank" rel="noopener noreferrer" title={it.tip || it.label} className={rowCls(it, depth)}>
        {inner}<span className="sr-only"> (opens in a new tab)</span>
      </a>
    )
    return <Link to={it.to} onClick={closeNav} title={it.tip || it.label} aria-current={active === it.key ? 'page' : undefined} className={rowCls(it, depth)}>{inner}</Link>
  }

  function group(it, depth) {
    const o = isOpen(it)
    const inside = hasKey(it, active)
    const n = badgeOf(it.badge)
    // Sidebar band (sirf icon) ho to guchha ek seedha link — andar ki list nahi khulti.
    if (iconOnly && depth === 0) {
      return <Link to={it.to || '#'} title={it.label} aria-current={inside ? 'page' : undefined} className={rowCls({ ...it, key: inside ? active : it.key }, 0)}><span className="grid shrink-0 place-items-center">{glyph(it)}</span><span className="sb-txt">{it.label}</span></Link>
    }
    const id = `sbg-${it.key}`
    return (
      <div className={depth === 0 && o ? 'rounded-2xl bg-white/[0.03] pb-1.5 ring-1 ring-white/5' : undefined}>
        <button type="button" onClick={() => flip(it)} aria-expanded={o} aria-controls={id}
          className={`flex w-full items-center gap-3 rounded-xl ${depth === 0 ? 'px-3 py-2.5 text-[14px]' : 'px-2.5 py-1.5 text-[13px]'} font-semibold ${inside && !o ? 'text-white' : 'text-slate-200'} hover:bg-white/5`}>
          <span className="grid shrink-0 place-items-center">{glyph(it)}</span>
          <span className="sb-txt min-w-0 flex-1 truncate text-left">{it.label}</span>
          <Badge it={it} n={n} />
          <svg aria-hidden="true" className={`sb-txt shrink-0 text-slate-400 transition-transform ${o ? 'rotate-180' : ''}`} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        {o && (
          <ul id={id} className={`mt-0.5 space-y-0.5 ${depth === 0 ? 'ml-4 border-l border-white/10 pl-2 pr-1.5' : 'ml-3 border-l border-dashed border-white/15 pl-2'}`}>
            {it.children.map((k) => <li key={k.key}>{k.children ? group(k, depth + 1) : row(k, depth + 1)}</li>)}
          </ul>
        )}
      </div>
    )
  }

  return (
    <>
    <MobileNav />
    <aside data-collapsed={collapsed || undefined} className="crm-sidebar flex flex-col bg-ink-900 text-slate-300">
      <div className="sb-brand flex h-16 items-center gap-2.5 px-4">
        <Link to="/dashboard?view=all" className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 shadow-lg shadow-brand-900/40">
            <span className="text-base font-black text-white">D</span>
          </div>
          <span className="sb-txt truncate text-[17px] font-bold tracking-tight text-white">Decoinks <span className="font-medium text-slate-300">CRM</span></span>
        </Link>
        {/* collapse — desktop only */}
        <button type="button" onClick={toggle} aria-label="Collapse sidebar" title="Collapse sidebar"
          className="sb-txt ml-auto hidden h-8 w-8 place-items-center rounded-lg border border-white/15 text-slate-300 hover:bg-white/10 hover:text-white lg:grid">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m11 17-5-5 5-5M18 17l-5-5 5-5"/></svg>
        </button>
        {/* close drawer — mobile only */}
        <button type="button" onClick={closeNav} aria-label="Close menu"
          className="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white/10 lg:hidden">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
        </button>
      </div>
      {/* expand — desktop only, shown when collapsed */}
      {collapsed && (
        <button type="button" onClick={toggle} aria-label="Expand sidebar" title="Expand sidebar"
          className="mx-auto mt-1 hidden h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white lg:grid">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m13 17 5-5-5-5M6 17l5-5-5-5"/></svg>
        </button>
      )}

      <nav aria-label="Main menu" className="sidebar-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-1">
        <ul className="space-y-1">
          {items.map((it, i) => it.divider
            ? <li key={'d' + i} role="separator" className="!my-3 border-t border-white/10" />
            : (it.soon && iconOnly) ? null : <li key={it.key}>{it.children ? group(it, 0) : row(it, 0)}</li>)}
        </ul>
        {/* Soon wale dikhao/chhupao — ek hi patti, list ke aakhir me. Band (sirf icon) sidebar
            me Soon kabhi nahi dikhte, is liye wahan ye patti bhi nahi. */}
        {soonN > 0 && !iconOnly && (
          <div className="mt-3 border-t border-white/10 pt-2">
            <button type="button" onClick={flipSoon}
              title={showSoon ? 'Hide features that are not connected yet' : 'Show features that are not connected yet'}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[12.5px] font-medium text-slate-500 hover:bg-white/5 hover:text-slate-200">
              {sv(showSoon
                ? <><path d="M9.9 4.2A10 10 0 0 1 12 4c6.5 0 10 8 10 8a17 17 0 0 1-2.2 3.2M6.6 6.6A17 17 0 0 0 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.4-1.6"/><path d="M14.1 14.1a3 3 0 0 1-4.2-4.2"/><path d="m2 2 20 20"/></>
                : <><path d="M2 12s3.5-8 10-8 10 8 10 8-3.5 8-10 8-10-8-10-8z"/><circle cx="12" cy="12" r="3"/></>,
              { width: 16, height: 16 })}
              <span className="sb-txt min-w-0 flex-1 truncate text-left">{showSoon ? 'Hide coming soon' : 'Show coming soon'}</span>
              {!showSoon && <span className="sb-txt ml-auto shrink-0 rounded-full border border-white/10 px-1.5 py-px text-[10.5px] font-semibold tabular-nums text-slate-400"><span aria-hidden="true">{soonN}</span><span className="sr-only">{`, ${soonN} items`}</span></span>}
            </button>
          </div>
        )}
      </nav>
    </aside>
    </>
  )
}
