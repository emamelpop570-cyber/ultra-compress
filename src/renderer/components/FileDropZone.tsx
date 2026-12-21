import { useCallback, useState } from 'react';

export default function FileDropZone({
  onFiles, accept, multiple = true, label = 'Drop files here'
}: {
  onFiles: (paths: string[]) => void;
  accept?: string[];
  multiple?: boolean;
  label?: string;
}) {
  const [drag, setDrag] = useState(false);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const files = Array.from(e.dataTransfer.files);
    // webUtils.getPathForFile (via the preload) is the supported way to turn a dropped
    // File into a path; File.path no longer exists in current Electron.
    let paths = files
      .map((f: File) => window.api.getPathForFile(f))
      .filter((p): p is string => Boolean(p));
    if (!multiple) paths = paths.slice(0, 1);
    if (accept && accept.length) {
      const lowered = accept.map((a) => a.toLowerCase());
      paths = paths.filter((p) => lowered.some((a) => p.toLowerCase().endsWith(a)));
    }
    if (paths.length) onFiles(paths);
  }, [accept, multiple, onFiles]);

  const handleClick = async () => {
    const filters = accept
      ? [{ name: 'Files', extensions: accept.map((a) => a.replace('.', '')) }]
      : undefined;
    const paths = await window.api.openFilesDialog(filters);
    if (paths?.length) onFiles(multiple ? paths : paths.slice(0, 1));
  };

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={handleDrop}
      onClick={handleClick}
      className={`border-2 border-dashed rounded-2xl p-12 text-center cursor-pointer
                  transition-all ${drag
        ? 'border-accent bg-accent/10 scale-[1.01]'
        : 'border-white/10 hover:border-accent/50 hover:bg-bg-200'}`}
    >
      <div className="text-4xl mb-3">📥</div>
      <p className="text-lg font-medium">{label}</p>
      <p className="text-sm text-gray-500 mt-1">or click to browse</p>
    </div>
  );
}
