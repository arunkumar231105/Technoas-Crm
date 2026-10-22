// ── Task Management client ───────────────────────────────────────────────────
// CRM task ki screenein kheenchta hai; har task, user aur state transition Task
// Management app ka hi rehta hai (pm2 `task-app`, port 4100). Koi doosra
// database nahi, qawaid ki doosri naql nahi.
//
// Design Studio wahan se seedha baat karta hai aur apna alag token rakhta hai.
// CRM apne hi backend ke `/api/tm/*` se guzarta hai, jo call ko usi shakhs ke
// tor par aage bhejta hai jo CRM me login hai. Faida: ek hi token sambhalna
// padta hai (CRM ka), aur :8190 par — jahan aage Authentik nahi hota — bhi
// module waise hi chalta hai.

import { api } from './api.js'

const qs = (params = {}) => {
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null))
  const s = new URLSearchParams(clean).toString()
  return s ? '?' + s : ''
}

export const taskApi = {
  // Task Management ke hisaab se main kaun hoon — role aur suiteAdmin isi se.
  whoami: () => api.get('/api/tm/whoami'),

  stats: (params) => api.get('/api/tm/tasks/stats' + qs(params)),
  tasks: (params) => api.get('/api/tm/tasks' + qs(params)),
  task: (id) => api.get('/api/tm/tasks/' + id),
  createTask: (payload) => api.post('/api/tm/tasks', payload),
  transition: (id, body) => api.post(`/api/tm/tasks/${id}/transition`, body),
  assignTask: (id, body) => api.post(`/api/tm/tasks/${id}/assign`, body),
  comment: (id, commentText, audioData, audioTranscript) =>
    api.post(`/api/tm/tasks/${id}/comments`, {
      commentText,
      ...(audioData ? { audioData } : {}),
      ...(audioData && audioTranscript ? { audioTranscript } : {}),
    }),
  // "Issue / Current status", aur der ki wajah + remarks. Dono task ke metadata
  // me jate hain aur Activity me bhi darj hote hain — wahi raasta jo app khud
  // istemal karta hai, is liye wahan bhi foran nazar aate hain.
  updateNotes: (id, body) => api.patch(`/api/tm/tasks/${id}/notes`, body),
  // Recordings — task banne ke BAAD lagayi gayi awazein (create wali voice note alag hai).
  addRecording: (id, body) => api.post(`/api/tm/tasks/${id}/voice-notes`, body),
  deleteRecording: (id, noteId) => api.del(`/api/tm/tasks/${id}/voice-notes/${noteId}`),
  toggleChecklist: (taskId, itemId, isCompleted) =>
    api.patch(`/api/tm/tasks/${taskId}/checklist/${itemId}`, { isCompleted }),
  uploadFile: (id, body) => api.post(`/api/tm/tasks/${id}/files`, body),
  getFile: (id, fileId) => api.get(`/api/tm/tasks/${id}/files/${fileId}`),
  deleteFile: (id, fileId) => api.del(`/api/tm/tasks/${id}/files/${fileId}`),
  remind: (id) => api.post(`/api/tm/tasks/${id}/remind`, {}),
  deleteTask: (id, reason) => api.del('/api/tm/tasks/' + id, { reason }),
  assignableUsers: () => api.get('/api/tm/users?assignable=1'),
  transcribe: (audioData) => api.post('/api/tm/transcribe', { audioData }),

  // CRM ka apna hissa: task kis lead ki hai.
  leads: (q) => api.get('/api/tm/leads' + qs({ q })),
}

export function initials(name = '') {
  return name
    .split(' ')
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase()
}
