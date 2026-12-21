import { useEffect, useState } from 'react';
import type { HistoryEntry } from '@shared/types';
import { formatBytes } from '@shared/format';

export default function History() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const load = () => window.api.getHistory().then(setEntries);
  useEffect(() => { load(); }, []);

  const clear = async () => {
    if (!confirm('Clear all compression history?')) return;
    await window.api.clearHistory();
    load();
  };

  const backup = async () => {
    setNotice(null);
    try {
      const r = await window.api.backupHistory();
      if (r.canceled) return;
      setNotice(r.ok ? `Backup saved (${r.bytes} bytes): ${r.path}` : 'Backup failed.');
    } catch (e: any) { setNotice(`Backup failed: ${e.message}`); }
  };

  const restore = async () => {
    setNotice(null);
    if (!confirm('Replace the current history with a backup file?')) return;
    try {
      const r = await window.api.restoreHistory();
      if (r.canceled) return;
      if (r.ok) {
        setNotice(`History restored from backup (${r.rows} entries).`);
        load();
      } else {
        setNotice(`Restore refused: ${r.error}`);
      }
    } catch (e: any) { setNotice(`Restore failed: ${e.message}`); }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">History</h1>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={backup}>Backup</button>
          <button className="btn-secondary" onClick={restore}>Restore</button>
          <button className="btn-secondary" onClick={clear}
            disabled={entries.length === 0}>Clear History</button>
        </div>
      </div>

      {notice && (
        <div className="card text-sm text-gray-300">{notice}</div>
      )}

      {entries.length === 0 ? (
        <div className="card text-center py-16 text-gray-500">
          <div className="text-4xl mb-3">📭</div>
          <div>No compression history yet</div>
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-gray-500 text-xs uppercase">
              <tr className="border-b border-white/5">
                <th className="text-left py-2 px-2">File</th>
                <th className="text-left py-2 px-2">Original</th>
                <th className="text-left py-2 px-2">Compressed</th>
                <th className="text-left py-2 px-2">Saved</th>
                <th className="text-left py-2 px-2">Method</th>
                <th className="text-left py-2 px-2">Date</th>
                <th className="text-left py-2 px-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-b border-white/5 last:border-0">
                  <td className="py-2 px-2 truncate max-w-xs">{e.fileName}</td>
                  <td className="py-2 px-2">{formatBytes(e.originalSize)}</td>
                  <td className="py-2 px-2">{formatBytes(e.compressedSize)}</td>
                  <td className={`py-2 px-2 ${
                    e.status === 'success' ? 'text-success' : 'text-gray-500'
                  }`}>
                    {e.status === 'success' ? `${e.savedPercent.toFixed(1)}%` : '—'}
                  </td>
                  <td className="py-2 px-2 text-gray-500">{e.method}</td>
                  <td className="py-2 px-2 text-gray-500">
                    {new Date(e.date).toLocaleString()}
                  </td>
                  <td className="py-2 px-2">
                    <span className={`px-2 py-0.5 rounded text-xs ${
                      e.status === 'success'
                        ? 'bg-success/20 text-success'
                        : 'bg-danger/20 text-danger'
                    }`}>{e.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
