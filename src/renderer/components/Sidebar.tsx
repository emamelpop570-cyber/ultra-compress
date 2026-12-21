import type { Page } from '../App';

const items: { id: Page; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: '⚡' },
  { id: 'video', label: 'Video Compressor', icon: '🎬' },
  { id: 'file', label: 'File Compressor', icon: '📁' },
  { id: 'batch', label: 'Batch Compression', icon: '📦' },
  { id: 'history', label: 'History', icon: '🕒' },
  { id: 'settings', label: 'Settings', icon: '⚙️' },
  { id: 'about', label: 'About', icon: 'ℹ️' }
];

export default function Sidebar({
  page, onNavigate
}: { page: Page; onNavigate: (p: Page) => void }) {
  return (
    <aside className="w-64 bg-bg-100 border-r border-white/5 flex flex-col">
      <div className="p-6 border-b border-white/5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-accent to-accent-light
                          flex items-center justify-center text-xl font-bold">U</div>
          <div>
            <div className="font-bold text-lg tracking-tight">ULTRA COMPRESS</div>
            <div className="text-xs text-gray-500">Pro Compression Suite</div>
          </div>
        </div>
      </div>
      <nav className="flex-1 p-3 space-y-1">
        {items.map((item) => (
          <button
            key={item.id}
            onClick={() => onNavigate(item.id)}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm
                        transition-colors ${
              page === item.id
                ? 'bg-accent/20 text-accent-light font-medium'
                : 'text-gray-400 hover:bg-bg-300 hover:text-gray-200'
            }`}
          >
            <span className="text-base">{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>
      <div className="p-4 border-t border-white/5 text-xs text-gray-500">
        v1.0.0 — Offline Edition
      </div>
    </aside>
  );
}
