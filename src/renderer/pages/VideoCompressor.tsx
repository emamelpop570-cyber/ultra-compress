import { useEffect, useState, useRef } from 'react';
import type {
  VideoInfo, CompressionSettings, CompressionPlan, Job
} from '@shared/types';
import { formatBytes } from '@shared/format';
import FileDropZone from '../components/FileDropZone';
import ProgressBar from '../components/ProgressBar';
import ResultCard from '../components/ResultCard';

const defaultSettings: CompressionSettings = {
  mode: 'balanced',
  codec: 'h264',
  resolution: 'original',
  audioQuality: 'medium',
  fps: 'original',
  removeAudio: false,
  qualityBased: true
};

export default function VideoCompressor() {
  const [file, setFile] = useState<string | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [settings, setSettings] = useState<CompressionSettings>(defaultSettings);
  const [plan, setPlan] = useState<CompressionPlan | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [outputDir, setOutputDir] = useState<string>('');
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);

  useEffect(() => {
    // Settings are not decoration: the configured defaults seed the controls here.
    window.api.getSettings().then((s: any) => {
      setOutputDir(s.outputDirectory);
      setSettings((prev) => ({
        ...prev,
        mode: s.defaultMode ?? prev.mode,
        codec: s.defaultCodec ?? prev.codec,
        resolution: s.defaultResolution ?? prev.resolution
      }));
    });
    const preload = sessionStorage.getItem('preload_file');
    if (preload) {
      sessionStorage.removeItem('preload_file');
      handleFileSelected([preload]);
    }
  }, []);

  const handleFileSelected = async (paths: string[]) => {
    setError(null);
    setFile(paths[0]);
    setInfo(null);
    setPlan(null);
    setJob(null);
    jobIdRef.current = null;
    setAnalyzing(true);
    try {
      const result = await window.api.analyzeVideo(paths[0]);
      setInfo(result);
    } catch (e: any) {
      setError(`Failed to analyze: ${e.message}`);
    }
    setAnalyzing(false);
  };

  useEffect(() => {
    if (!info) return;
    window.api.planVideo(info, settings).then(setPlan).catch(console.error);
  }, [info, settings]);

  useEffect(() => {
    const unsub = window.api.onJobUpdate((j: Job) => {
      if (jobIdRef.current && j.id === jobIdRef.current) setJob(j);
    });
    return unsub;
  }, []);

  const startCompression = async () => {
    if (!info || !outputDir) return;
    try {
      const j = await window.api.startVideoCompression({
        inputPath: info.path,
        settings,
        outputDirectory: outputDir
      });
      jobIdRef.current = j.id;
      setJob(j);
      // Pull the real state once: a very fast job may finish before this component's
      // event listener sees anything, and the UI must not stay on "pending".
      const current = await window.api.getJob(j.id);
      if (current) setJob(current);
    } catch (e: any) {
      setError(`Failed to start: ${e.message}`);
    }
  };

  const cancel = async () => {
    if (job) await window.api.cancelJob(job.id);
  };

  if (!file) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <h1 className="text-3xl font-bold">Video Compressor</h1>
        <FileDropZone
          onFiles={handleFileSelected}
          accept={['.mp4', '.mkv', '.mov', '.avi', '.webm', '.wmv', '.flv', '.m4v']}
          multiple={false}
          label="Drop a video file"
        />
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">Video Compressor</h1>
        <button className="btn-secondary"
          onClick={() => {
            setFile(null); setInfo(null); setJob(null);
            jobIdRef.current = null;
          }}>
          ← Choose Another
        </button>
      </div>

      {analyzing && (
        <div className="card text-center py-8">
          <div className="text-2xl mb-2">🔍</div>
          <div className="text-gray-400">Analyzing video...</div>
        </div>
      )}

      {error && (
        <div className="card bg-danger/10 border-danger/30 text-danger">{error}</div>
      )}

      {info && !job && (
        <>
          <div className="card">
            <h3 className="font-semibold mb-3">Source File</h3>
            <div className="grid grid-cols-4 gap-4 text-sm">
              <div>
                <div className="text-gray-500 text-xs">Name</div>
                <div className="truncate font-medium">{info.path.split('\\').pop()}</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Size</div>
                <div className="font-medium">{formatBytes(info.size)}</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Resolution</div>
                <div className="font-medium">{info.width}×{info.height}</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Duration</div>
                <div className="font-medium">{info.duration.toFixed(1)}s</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">FPS</div>
                <div className="font-medium">{info.fps.toFixed(1)}</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Video Bitrate</div>
                <div className="font-medium">{Math.round(info.videoBitrate)} kbps</div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Audio</div>
                <div className="font-medium">
                  {info.hasAudio ? `${Math.round(info.audioBitrate ?? 0)} kbps` : 'None'}
                </div>
              </div>
              <div>
                <div className="text-gray-500 text-xs">Codec</div>
                <div className="font-medium">{info.videoCodec}</div>
              </div>
            </div>
          </div>

          <div className="card space-y-5">
            <h3 className="font-semibold">Compression Settings</h3>

            <div>
              <label className="label">Compression Mode</label>
              <div className="grid grid-cols-3 gap-2">
                {(['high', 'balanced', 'extreme'] as const).map((m) => (
                  <button key={m}
                    onClick={() => setSettings({ ...settings, mode: m })}
                    className={`px-4 py-3 rounded-lg border text-sm transition-all ${
                      settings.mode === m
                        ? 'border-accent bg-accent/20 text-accent-light'
                        : 'border-white/10 hover:border-white/20'
                    }`}>
                    <div className="font-medium capitalize">{m}</div>
                    <div className="text-xs text-gray-500 mt-0.5">
                      {m === 'high' && 'Best quality'}
                      {m === 'balanced' && 'Recommended'}
                      {m === 'extreme' && 'Smallest size'}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label">Codec</label>
                <select className="input" value={settings.codec}
                  onChange={(e) => setSettings({ ...settings, codec: e.target.value as any })}>
                  <option value="h264">H.264 (Max compatibility)</option>
                  <option value="h265">H.265 / HEVC (Better compression)</option>
                  <option value="av1">AV1 (Best compression, slower)</option>
                </select>
              </div>
              <div>
                <label className="label">Resolution</label>
                <select className="input" value={settings.resolution}
                  onChange={(e) => setSettings({ ...settings, resolution: e.target.value as any })}>
                  <option value="original">Original ({info.width}×{info.height})</option>
                  <option value="2160p">2160p (4K)</option>
                  <option value="1080p">1080p</option>
                  <option value="720p">720p</option>
                  <option value="480p">480p</option>
                  <option value="360p">360p</option>
                </select>
              </div>
              <div>
                <label className="label">Audio Quality</label>
                <select className="input" value={settings.audioQuality}
                  disabled={settings.removeAudio}
                  onChange={(e) => setSettings({ ...settings, audioQuality: e.target.value as any })}>
                  <option value="high">High (192 kbps)</option>
                  <option value="medium">Medium (128 kbps)</option>
                  <option value="low">Low (96 kbps)</option>
                  <option value="none">None</option>
                </select>
              </div>
              <div>
                <label className="label">FPS</label>
                <select className="input" value={settings.fps}
                  onChange={(e) => setSettings({ ...settings, fps: e.target.value as any })}>
                  <option value="original">Original ({info.fps.toFixed(1)})</option>
                  <option value="30">30 fps</option>
                  <option value="24">24 fps</option>
                  <option value="15">15 fps</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={settings.removeAudio}
                onChange={(e) => setSettings({ ...settings, removeAudio: e.target.checked })} />
              <span className="text-sm">Remove audio track</span>
            </label>

            <div className="border-t border-white/5 pt-4">
              <div className="flex gap-2 mb-4">
                <button
                  onClick={() => setSettings({ ...settings, qualityBased: true, targetSizeMB: undefined })}
                  className={`flex-1 px-3 py-2 rounded-lg text-sm border transition-all ${
                    settings.qualityBased
                      ? 'border-accent bg-accent/20 text-accent-light' : 'border-white/10'
                  }`}>
                  Quality-based
                </button>
                <button
                  onClick={() => setSettings({ ...settings, qualityBased: false, targetSizeMB: 10 })}
                  className={`flex-1 px-3 py-2 rounded-lg text-sm border transition-all ${
                    !settings.qualityBased
                      ? 'border-accent bg-accent/20 text-accent-light' : 'border-white/10'
                  }`}>
                  Target size
                </button>
              </div>

              {!settings.qualityBased && (
                <div>
                  <label className="label">Target Size (MB)</label>
                  <input type="number" className="input"
                    value={settings.targetSizeMB ?? ''}
                    onChange={(e) => setSettings({
                      ...settings,
                      targetSizeMB: parseFloat(e.target.value) || undefined
                    })}
                    min="1" step="1" />
                </div>
              )}
            </div>
          </div>

          {plan && (
            <div className={`card space-y-3 ${
              !plan.achievable ? 'border-warn/50 bg-warn/5' : ''
            }`}>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">Compression Plan</h3>
                {plan.estimatedSizeMB > 0 && (
                  <div className="text-sm text-gray-500">
                    Estimated output: <span className="text-gray-200 font-medium">
                      {plan.estimatedSizeMB.toFixed(2)} MB
                    </span>
                  </div>
                )}
              </div>
              <div className="text-sm text-gray-400">{plan.reasoning}</div>
              {plan.videoBitrate > 0 && (
                <div className="grid grid-cols-4 gap-3 text-xs">
                  <div className="bg-bg-300 rounded p-2">
                    <div className="text-gray-500">Video</div>
                    <div className="font-medium">{plan.videoBitrate} kbps</div>
                  </div>
                  <div className="bg-bg-300 rounded p-2">
                    <div className="text-gray-500">Audio</div>
                    <div className="font-medium">{plan.audioBitrate} kbps</div>
                  </div>
                  <div className="bg-bg-300 rounded p-2">
                    <div className="text-gray-500">Resolution</div>
                    <div className="font-medium">{plan.width}×{plan.height}</div>
                  </div>
                  <div className="bg-bg-300 rounded p-2">
                    <div className="text-gray-500">FPS</div>
                    <div className="font-medium">{plan.fps.toFixed(1)}</div>
                  </div>
                </div>
              )}
              {plan.warnings.map((w, i) => (
                <div key={i} className="text-sm text-warn flex gap-2">
                  <span>⚠</span><span>{w}</span>
                </div>
              ))}
            </div>
          )}

          <button className="btn-primary w-full py-3" onClick={startCompression}>
            🚀 Start Compression
          </button>
        </>
      )}

      {job && (
        <div className="card space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">
              {job.status === 'completed'
                ? (job.result?.targetMet === false ? 'Finished — target not met' : 'Complete')
                : job.status === 'failed' ? 'Failed'
                : job.status === 'cancelled' ? 'Cancelled'
                : job.status === 'analyzing' ? 'Analyzing...' : 'Compressing...'}
            </h3>
            {['running', 'analyzing'].includes(job.status) && (
              <button className="btn-secondary text-sm" onClick={cancel}>Cancel</button>
            )}
          </div>

          {!['completed', 'failed', 'cancelled'].includes(job.status) && (
            <>
              <ProgressBar value={job.progress}
                indeterminate={job.status === 'analyzing'} />
              <div className="text-sm text-gray-500">{job.message}</div>
            </>
          )}

          {job.status === 'cancelled' && (
            <div className="text-sm text-warn">
              Cancelled — the partial file was deleted and the original is untouched.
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
