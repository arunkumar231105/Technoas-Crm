// Tasks — Decoinks Task Management, CRM ke andar.
//
// Pehle yahan ek saadi list thi jo CRM ke admin service account se chalti thi:
// har task "admin" ke naam se banti, "My Tasks" ka koi matlab na tha, aur task
// khol kar us par kaam karne ki koi jagah nahi thi — comment, checklist, file,
// awaz ka note, kuch bhi nahi.
//
// Ab yahan Design Studio ka wahi module hai jo wo Task Management se chalata
// hai: har call usi shakhs ke tor par jati hai jo CRM me login hai, aur jo
// nazara us ko milta hai wo us ke *task app* ke role se tay hota hai. Data,
// qawaid aur ijazatein sab Task Management ki hain — CRM un ki naql nahi rakhta.
//
// Safha sirf CRM ka dhancha deta hai (sidebar aur topbar); andar ka sab kuch
// TaskManager sambhalta hai.
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import TaskManager from '../components/tasks/TaskManager.jsx'

export default function Tasks() {
  return (
    <div className="crm-shell flex h-screen overflow-hidden bg-slate-50">
      <SidebarCrm active="tasks" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
          <div className="min-w-0">
            <div className="text-[15px] font-bold text-slate-800">Tasks</div>
            <div className="truncate text-[11px] text-slate-500">Decoinks Task Management — same tasks, same people, inside the CRM</div>
          </div>
          <TopBarUser />
        </div>
        {/* TaskManager apni scroll khud sambhalta hai, is liye yahan overflow-hidden. */}
        <div className="min-h-0 flex-1 overflow-hidden">
          <TaskManager />
        </div>
      </div>
    </div>
  )
}
