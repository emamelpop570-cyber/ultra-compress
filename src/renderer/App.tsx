import { useState } from 'react';
import Sidebar from './components/Sidebar';
import Dashboard from './pages/Dashboard';
import VideoCompressor from './pages/VideoCompressor';
import FileCompressor from './pages/FileCompressor';
import BatchCompression from './pages/BatchCompression';
import History from './pages/History';
import Settings from './pages/Settings';
import About from './pages/About';

export type Page =
  | 'dashboard' | 'video' | 'file' | 'batch' | 'history' | 'settings' | 'about';

export default function App() {
  const [page, setPage] = useState<Page>('dashboard');
  return (
    <div className="flex h-screen bg-bg">
      <Sidebar page={page} onNavigate={setPage} />
      <main className="flex-1 overflow-y-auto p-8">
        {page === 'dashboard' && <Dashboard onNavigate={setPage} />}
        {page === 'video' && <VideoCompressor />}
        {page === 'file' && <FileCompressor />}
        {page === 'batch' && <BatchCompression />}
        {page === 'history' && <History />}
        {page === 'settings' && <Settings />}
        {page === 'about' && <About />}
      </main>
    </div>
  );
}
