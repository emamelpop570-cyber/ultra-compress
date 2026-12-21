import { useEffect, useState, useRef } from 'react';
import type { FileCompressionSettings, Job } from '@shared/types';
import { modesForFile, defaultModeForFile, MODE_LABELS } from '@shared/filePolicy';
import FileDropZone from '../components/FileDropZone';
import ProgressBar from '../components/ProgressBar';
import ResultCard from '../components/ResultCard';

export default function FileCompressor() {
  const [file, setFile] = useState<string | null>(null);
  const [settings, setSettings] = useState<FileCompressionSettings>({
    mode: 'image', imageQuality: 80, imageFormat: 'webp', archiveLevel: 9
  });
  const [job, setJob] = useState<Job | null>(null);
  const [outputDir, setOutputDir] = useState('');
  const [error, setError] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);

  useEffect(() => {
    window.api.getSettings().then((s: any) => setOutputDir(s.outputDirectory));
    // A file dropped on the Dashboard arrives here through sessionStorage, the same way
    // the video screen receives one. Without this, dropping an image on the Dashboard
    // landed on an empty File Compressor screen and the file was silently lost.
    const preload = sessionStorage.getItem('preload_file');
    if (preload) {
      sessionStorage.removeItem('preload_file');
      handleFile([preload]);
    }
  }, []);

  useEffect(() => {
    const unsub = window.api.onJobUpdate((j: Job) => {
      if (jobIdRef.current && j.id === jobIdRef.current) setJob(j);
    });
    return unsub;
  }, []);

  // The modes come from the same module the main process validates with, so the
  // screen cannot offer a mode that is going to fail.
  const modes = file ? modesForFile(file) : [];
  const onlyCopy = modes.length === 1 && modes[0] === 'copy';

  const handleFile = (paths: string[]) => {
    const p = paths[0];
    setFile(p);
    setJob(null);
    setError(null);
    jobIdRef.current = null;
    setSettings((s) => ({ ...s, mode: defaultModeForFile(p) }));
  };

  const start = async () => {
    if (!file || !outputDir) return;
    setError(null);
    try {
      const j = await window.api.startFileCompression({
        inputPath: file, settings, outputDirectory: outputDir
      });
      jobIdRef.current = j.id;
      setJob(j);
      // Pull the real state once, exactly like the video screen: an image or a small
      // archive can finish before this component's event listener sees anything, and the
      // screen must show the finished job rather than sit on "pending" forever.
      const current = await window.api.getJob(j.id);
      if (current) setJob(current);
    } catch (e: any) { setError(e.message); }
  };

  const cancel = async () => {
    if (job) await window.api.cancelJob(job.id);
  };

  if (!file) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <h1 className="text-3xl font-bold">File Compressor</h1>
        <FileDropZone onFiles={handleFile} multiple={false}
          label="Drop a file (image, document, archive)" />
      </div>
    );
  }

  const running = job ? ['pending', 'analyzing', 'running'].includes(job.status) : false;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">File Compressor</h1>
        <button className="btn-secondary"
          onClick={() => {
            setFile(null); setJob(null); setError(null); jobIdRef.current = null;
          }}>
          ← Choose Another
        </button>
      </div>

      <div className="card space-y-4">
        <div className="font-medium truncate">{file.split(/[\\/]/).pop()}</div>

        {onlyCopy ? (
          <div className="rounded-lg border border-white/10 bg-bg-300 p-3 text-sm text-gray-400">
            This file type is already compressed, so it cannot be made smaller.
            The only option here is an exact copy.
          </div>
        ) : null}

        {modes.length > 1 && (
          <div>
            <label className="label">Compression Mode</label>
            <select className="input" value={settings.mode}
              onChange={(e) => setSettings({ ...settings, mode: e.target.value as any })}>
              {modes.map((m) => (
                <option key={m} value={m}>{MODE_LABELS[m]}</option>
              ))}
            </select>
          </div>
        )}

        {settings.mode === 'image' && (
          <>
            <div>
              <label className="label">Image Format</label>
              <select className="input" value={settings.imageFormat}
                onChange={(e) => setSettings({ ...settings, imageFormat: e.target.value as any })}>
                <option value="webp">WebP (recommended)</option>
                <option value="avif">AVIF (best compression, slower)</option>
                <option value="keep">Keep original format</option>
              </select>
            </div>
            <div>
              <label className="label">Quality: {settings.imageQuality}%</label>
              <input type="range" min="10" max="100" value={settings.imageQuality}
                onChange={(e) => setSettings({
                  ...settings, imageQuality: parseInt(e.target.value)
                })} className="w-full" />
            </div>
            <div className="text-xs text-gray-500">
              If the result is not smaller than the source, nothing is written and your
              original file stays as it is.
            </div>
          </>
        )}

        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
            {error}
          </div>
        )}

        <div className="flex gap-2">
          <button className="btn-primary flex-1 py-3" onClick={start} disabled={running}>
            🚀 Start Compression
          </button>
          {running && (
            <button className="btn-secondary" onClick={cancel}>Cancel</button>
          )}
        </div>
      </div>

      {job && (
        <div className="card space-y-4">
          <h3 className="font-semibold">
            {job.status === 'completed'
              ? (job.result?.targetMet === false ? 'Finished — target not met' : 'Complete')
              : job.status === 'failed' ? 'Failed'
              : job.status === 'cancelled' ? 'Cancelled'
              : 'Processing...'}
          </h3>
          {running && (
            <>
              <ProgressBar value={job.progress} />
              <div className="text-sm text-gray-500">{job.message}</div>
            </>
          )}
          {job.status === 'cancelled' && (
            <div className="text-sm text-warn">
              Cancelled — no partial file was left behind.
            </div>
          )}
          {job.status === 'failed' && (
            <div className="text-danger text-sm">{job.error}</div>
          )}
          {job.status === 'completed' && job.result && (
            <ResultCard result={job.result} />
          )}
        </div>
      )}
    </div>
  );
}
