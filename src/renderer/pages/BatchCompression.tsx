import { useEffect, useState } from 'react';
import type { Job, CompressionSettings } from '@shared/types';
import { formatBytes } from '@shared/format';
import FileDropZone from '../components/FileDropZone';
import ProgressBar from '../components/ProgressBar';

const VIDEO_EXT = /\.(mp4|mkv|mov|avi|webm|wmv|flv|m4v)$/i;
const IMAGE_EXT = /\.(jpg|jpeg|png|webp|bmp|tiff)$/i;

export default function BatchCompression() {
  const [files, setFiles] = useState<string[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [outputDir, setOutputDir] = useState('');
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<CompressionSettings>({
    mode: 'balanced', codec: 'h264', resolution: 'original',
    audioQuality: 'medium', fps: 'original',
    removeAudio: false, qualityBased: true
  });

  const merge = (incoming: Job[]) => setJobs((prev) => {
    const next = [...prev];
    for (const j of incoming) {
      const idx = next.findIndex((x) => x.id === j.id);
      if (idx === -1) next.push(j); else next[idx] = j;
    }
    return next;
  });

  useEffect(() => {
    window.api.getSettings().then((s: any) => {
      setOutputDir(s.outputDirectory);
      setSettings((prev) => ({
        ...prev,
        mode: s.defaultMode ?? prev.mode,
        codec: s.defaultCodec ?? prev.codec,
        resolution: s.defaultResolution ?? prev.resolution
      }));
    });
    // Jobs started in an earlier visit (or finished before this screen mounted) are
    // pulled from the job manager, not guessed from events that already happened.
    window.api.listJobs().then(merge);
    window.api.getJobsState().then((s: any) => setPaused(Boolean(s && s.paused)));
  }, []);

  useEffect(() => {
    const unsub = window.api.onJobUpdate((j: Job) => merge([j]));
    return unsub;
  }, []);

  const addFiles = (paths: string[]) =>
    setFiles((prev) => Array.from(new Set([...prev, ...paths])));

  const addFolder = async () => {
    const folder = await window.api.openFolderDialog();
    if (!folder) return;
    const scanned = await window.api.scanFolder(folder);
    const supported = scanned
      .filter((f: any) => VIDEO_EXT.test(f.path) || IMAGE_EXT.test(f.path))
      .map((f: any) => f.path);
    addFiles(supported);
  };

  const startAll = async () => {
    setError(null);
    const queued = [...files];
    setFiles([]);
    let failures = 0;
    for (const f of queued) {
      try {
        if (VIDEO_EXT.test(f)) {
          await window.api.startVideoCompression({
            inputPath: f, settings, outputDirectory: outputDir
          });
        } else if (IMAGE_EXT.test(f)) {
          await window.api.startFileCompression({
            inputPath: f,
            settings: { mode: 'image', imageQuality: 80, imageFormat: 'webp' },
            outputDirectory: outputDir
          });
        }
      } catch (e: any) {
        failures++;
        console.error('queue failed', f, e);
      }
    }
    if (failures > 0) setError(`${failures} file(s) could not be queued. See the job list.`);
    // Reconcile with the manager so the list matches the real state of every job.
    merge(await window.api.listJobs());
  };

  const togglePause = async () => {
    const state = paused ? await window.api.resumeJobs() : await window.api.pauseJobs();
    setPaused(Boolean(state && state.paused));
  };

  const cancelAll = async () => {
    merge(await window.api.cancelAllJobs());
  };

  const running = jobs.filter((j) => ['pending', 'analyzing', 'running'].includes(j.status)).length;
  const overallProgress = jobs.length > 0
    ? jobs.reduce((acc, j) =>
        acc + (j.status === 'completed' ? 100 : j.progress), 0) / jobs.length
    : 0;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <h1 className="text-3xl font-bold">Batch Compression</h1>

      <div className="flex gap-3">
        <button className="btn-secondary" onClick={addFolder}>📁 Add Folder</button>
        <button className="btn-secondary"
          onClick={() => setFiles([])} disabled={files.length === 0}>
          Clear Queue
        </button>
        <button className="btn-secondary" onClick={togglePause} disabled={jobs.length === 0}>
          {paused ? '▶ Resume queue' : '⏸ Pause queue'}
        </button>
        <button className="btn-secondary" onClick={cancelAll} disabled={running === 0}>
          ✕ Cancel all
        </button>
      </div>

      <FileDropZone onFiles={addFiles}
        label={`Drop files or folders (${files.length} queued)`} />

      {error && (
        <div className="card bg-danger/10 border-danger/30 text-danger text-sm">{error}</div>
      )}

      {files.length > 0 && (
        <div className="card">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold">{files.length} files queued</h3>
            <button className="btn-primary" onClick={startAll}>🚀 Start All</button>
          </div>
          <div className="max-h-64 overflow-y-auto space-y-1">
            {files.map((f) => (
              <div key={f} className="text-sm text-gray-400 truncate py-1">
                {f.split(/[\\/]/).pop()}
              </div>
            ))}
          </div>
        </div>
      )}

      {jobs.length > 0 && (
        <div className="card space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Progress ({jobs.length} jobs)</h3>
            <div className="text-sm text-gray-500">
              {paused ? 'Paused · ' : ''}{running} running · {overallProgress.toFixed(0)}% overall
            </div>
          </div>
          <ProgressBar value={overallProgress} />
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {jobs.map((j) => (
              <div key={j.id} className="bg-bg-300 rounded-lg p-3">
                <div className="flex items-center justify-between mb-1">
                  <div className="text-sm font-medium truncate flex-1">{j.fileName}</div>
                  <div className="text-xs text-gray-500 ml-2">{j.status}</div>
                </div>
                <ProgressBar value={j.progress} />
                {j.status === 'completed' && j.result && (
                  <div className="text-xs text-success mt-1">
                    {j.result.targetMet === false
                      ? `Target not met - ${formatBytes(j.result.compressedSize)}`
                      : `Saved ${j.result.savedPercent.toFixed(1)}% (${formatBytes(j.result.savedBytes)})`}
                  </div>
                )}
                {j.status === 'failed' && (
                  <div className="text-xs text-danger mt-1">{j.error}</div>
                )}
                {j.status === 'cancelled' && (
                  <div className="text-xs text-warn mt-1">Cancelled - no partial file left</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
