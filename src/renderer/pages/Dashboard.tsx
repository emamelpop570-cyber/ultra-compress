import { useEffect, useState } from 'react';
import type { Page } from '../App';
import type { DashboardStats } from '@shared/types';
import { formatBytes } from '@shared/format';

export default function Dashboard({ onNavigate }: { onNavigate: (p: Page) => void }) {
  const [stats, setStats] = useState<DashboardStats | null>(null);

  useEffect(() => { window.api.getDashboardStats().then(setStats); }, []);

  const handleFiles = (paths: string[]) => {
    const first = paths[0];
    const isVideo = /\.(mp4|mkv|mov|avi|webm|wmv|flv|m4v)$/i.test(first);
    sessionStorage.setItem('preload_file', first);
    onNavigate(isVideo ? 'video' : 'file');
  };

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
        <p className="text-gray-500 mt-1">Compress video and files with precision.</p>
      </div>

      <div
        onDrop={(e) => {
          e.preventDefault();
          const paths = Array.from(e.dataTransfer.files)
            .map((f: File) => window.api.getPathForFile(f))
            .filter((p): p is string => Boolean(p));
          if (paths.length) handleFiles(paths);
        }}
        onDragOver={(e) => e.preventDefault()}
        onClick={async () => {
          const paths = await window.api.openFilesDialog();
          if (paths.length) handleFiles(paths);
        }}
        className="border-2 border-dashed border-white/10 hover:border-accent/50
                   hover:bg-bg-200 rounded-2xl p-16 text-center cursor-pointer
                   transition-all"
      >
        <div className="text-5xl mb-4">🚀</div>
        <h2 className="text-2xl font-semibold">Drop files to compress</h2>
        <p className="text-gray-500 mt-2">Videos, images, archives — click or drop</p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="card">
          <div className="text-sm text-gray-500">Total Files Compressed</div>
          <div className="text-3xl font-bold mt-2">
            {stats?.totalFilesCompressed ?? 0}
          </div>
        </div>
        <div className="card">
          <div className="text-sm text-gray-500">Total Space Saved</div>
          <div className="text-3xl font-bold mt-2 text-success">
            {stats ? formatBytes(stats.totalSpaceSaved) : '—'}
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-semibold mb-3">Quick Actions</h3>
        <div className="grid grid-cols-3 gap-3">
          <button onClick={() => onNavigate('video')}
            className="card hover:border-accent/50 text-left transition-all">
            <div className="text-2xl mb-2">🎬</div>
            <div className="font-medium">Compress Video</div>
            <div className="text-xs text-gray-500 mt-1">MP4, MKV, MOV, AVI, WebM</div>
          </button>
          <button onClick={() => onNavigate('file')}
            className="card hover:border-accent/50 text-left transition-all">
            <div className="text-2xl mb-2">📁</div>
            <div className="font-medium">Compress Files</div>
            <div className="text-xs text-gray-500 mt-1">Images and archives</div>
          </button>
          <button onClick={() => onNavigate('batch')}
            className="card hover:border-accent/50 text-left transition-all">
            <div className="text-2xl mb-2">📦</div>
            <div className="font-medium">Batch Process</div>
            <div className="text-xs text-gray-500 mt-1">Process folders at once</div>
          </button>
        </div>
      </div>

      {stats && stats.recentFiles.length > 0 && (
        <div>
          <h3 className="text-lg font-semibold mb-3">Recent Files</h3>
          <div className="card space-y-2">
            {stats.recentFiles.map((f) => (
              <div key={f.id}
                className="flex items-center justify-between py-2 border-b border-white/5 last:border-0">
                <div className="flex-1 truncate">
                  <div className="text-sm font-medium truncate">{f.fileName}</div>
                  <div className="text-xs text-gray-500">
                    {formatBytes(f.originalSize)} → {formatBytes(f.compressedSize)}
                  </div>
                </div>
                <div className={`text-sm font-medium ${
                  f.status === 'success' ? 'text-success' : 'text-danger'
                }`}>
                  {f.status === 'success' ? `-${f.savedPercent.toFixed(1)}%` : 'Failed'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
