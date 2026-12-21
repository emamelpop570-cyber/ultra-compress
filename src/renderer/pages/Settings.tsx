import { useEffect, useState } from 'react';
import type { AppSettings } from '@shared/types';

export default function Settings() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { window.api.getSettings().then(setSettings); }, []);

  const update = (patch: Partial<AppSettings>) => {
    setSaved(false);
    setSettings((s) => s ? { ...s, ...patch } : s);
  };

  const save = async () => {
    if (!settings) return;
    const next = await window.api.saveSettings(settings);
    setSettings(next);
    setSaved(true);
  };

  const chooseDir = async () => {
    const dir = await window.api.openFolderDialog();
    if (dir) update({ outputDirectory: dir });
  };

  if (!settings) return <div>Loading...</div>;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <h1 className="text-3xl font-bold">Settings</h1>
      <div className="card space-y-5">
        <div>
          <label className="label">Default Output Directory</label>
          <div className="flex gap-2">
            <input className="input" value={settings.outputDirectory} readOnly />
            <button className="btn-secondary" onClick={chooseDir}>Browse</button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Default Mode</label>
            <select className="input" value={settings.defaultMode}
              onChange={(e) => update({ defaultMode: e.target.value as any })}>
              <option value="high">High Quality</option>
              <option value="balanced">Balanced</option>
              <option value="extreme">Extreme</option>
            </select>
          </div>
          <div>
            <label className="label">Default Codec</label>
            <select className="input" value={settings.defaultCodec}
              onChange={(e) => update({ defaultCodec: e.target.value as any })}>
              <option value="h264">H.264</option>
              <option value="h265">H.265 / HEVC</option>
              <option value="av1">AV1</option>
            </select>
          </div>
          <div>
            <label className="label">Default Resolution</label>
            <select className="input" value={settings.defaultResolution}
              onChange={(e) => update({ defaultResolution: e.target.value as any })}>
              <option value="original">Original</option>
              <option value="2160p">2160p (4K)</option>
              <option value="1080p">1080p</option>
              <option value="720p">720p</option>
              <option value="480p">480p</option>
              <option value="360p">360p</option>
            </select>
          </div>
          <div>
            <label className="label">CPU Usage (encoder threads)</label>
            <select className="input" value={settings.cpuUsage}
              onChange={(e) => update({ cpuUsage: e.target.value as any })}>
              <option value="low">Low — a quarter of the cores</option>
              <option value="medium">Medium — half of the cores</option>
              <option value="high">High — all cores</option>
            </select>
          </div>
          <div>
            <label className="label">Max Simultaneous Jobs</label>
            <input type="number" className="input" min="1" max="8"
              value={settings.maxConcurrentJobs}
              onChange={(e) => update({ maxConcurrentJobs: parseInt(e.target.value) || 1 })} />
          </div>
        </div>

        <div className="flex flex-col gap-2 pt-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={settings.autoOpenOutput}
              onChange={(e) => update({ autoOpenOutput: e.target.checked })} />
            <span className="text-sm">Open the output folder when a job finishes</span>
          </label>
        </div>

        <div className="text-xs text-gray-500">
          Defaults apply to the next compression you start. CPU usage sets the encoder
          thread count; max simultaneous jobs applies immediately.
        </div>

        <button className="btn-primary w-full py-3" onClick={save}>
          💾 Save Settings
        </button>
        {saved && (
          <div className="text-sm text-success text-center">Settings saved</div>
        )}
      </div>
    </div>
  );
}
