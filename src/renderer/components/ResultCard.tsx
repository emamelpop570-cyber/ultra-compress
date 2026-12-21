import { useState } from 'react';
import type { CompressionResult } from '@shared/types';
import { formatBytes, formatDuration } from '@shared/format';

/**
 * The result card tells the truth about what happened:
 *  - a requested target is shown next to the real output size, with a warning when it
 *    was missed (the job still produced a file, but it is not what was asked for);
 *  - a result that was not smaller than the source says the original was kept;
 *  - a quality-based run keeps the plain success state.
 */
export default function ResultCard({ result }: { result: CompressionResult }) {
  const [openError, setOpenError] = useState<string | null>(null);
  const isSmaller = result.savedBytes > 0;
  const keptOriginal = result.keptOriginal === true;
  const targetMissed = result.targetMet === false;
  const hasTarget = result.requestedTargetMB != null;

  const heading = keptOriginal
    ? 'No reduction — original kept'
    : targetMissed
      ? 'Finished — target not met'
      : 'Compression complete';

  const badge = keptOriginal
    ? { text: '⚠ Original kept', cls: 'bg-warn/20 text-warn' }
    : targetMissed
      ? { text: '⚠ Target missed', cls: 'bg-danger/20 text-danger' }
      : isSmaller
        ? { text: '✓ Success', cls: 'bg-success/20 text-success' }
        : { text: '⚠ Not reduced', cls: 'bg-warn/20 text-warn' };

  const open = async (fn: () => Promise<unknown>) => {
    setOpenError(null);
    try { await fn(); }
    catch (e: any) { setOpenError(e?.message ?? String(e)); }
  };

  return (
    <div className="card space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">{heading}</h3>
        <span className={`px-2 py-1 rounded text-xs font-medium ${badge.cls}`}>
          {badge.text}
        </span>
      </div>

      {targetMissed && (
        <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger space-y-1">
          <div className="font-semibold">Target not met</div>
          <div>
            You asked for {result.requestedTargetMB} MB. The file came out at{' '}
            {formatBytes(result.compressedSize)}
            {' '}({(((result.compressedSize / (result.requestedTargetMB! * 1_000_000)) - 1) * 100).toFixed(0)}% over).
            The output plays normally, it is just bigger than requested. Try a lower
            resolution, a stronger codec (H.265 / AV1) or a larger target.
          </div>
        </div>
      )}

      {keptOriginal && (
        <div className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm text-warn">
          Compressing made it bigger, so nothing was written. Your original file is
          unchanged at {formatBytes(result.originalSize)}.
        </div>
      )}

      <div className={hasTarget ? 'grid grid-cols-4 gap-4' : 'grid grid-cols-3 gap-4'}>
        <div>
          <div className="text-xs text-gray-500 mb-1">Original</div>
          <div className="text-xl font-bold">{formatBytes(result.originalSize)}</div>
        </div>
        {hasTarget && (
          <div>
            <div className="text-xs text-gray-500 mb-1">Target</div>
            <div className={`text-xl font-bold ${targetMissed ? 'text-danger' : 'text-gray-200'}`}>
              {result.requestedTargetMB} MB
            </div>
          </div>
        )}
        <div>
          <div className="text-xs text-gray-500 mb-1">
            {keptOriginal ? 'Result (kept original)' : 'Compressed'}
          </div>
          <div className="text-xl font-bold">{formatBytes(result.compressedSize)}</div>
        </div>
        <div>
          <div className="text-xs text-gray-500 mb-1">Saved</div>
          <div className={`text-xl font-bold ${
            isSmaller ? 'text-success' : 'text-warn'
          }`}>
            {result.savedPercent.toFixed(1)}%
          </div>
        </div>
      </div>

      <div className="text-xs text-gray-500">
        Completed in {formatDuration(result.durationMs)} · {result.outputFormat.toUpperCase()}
      </div>

      {openError && (
        <div className="text-danger text-xs">{openError}</div>
      )}

      <div className="flex gap-2 pt-2">
        <button className="btn-secondary flex-1"
          onClick={() => open(() => window.api.openInFileExplorer(result.outputPath))}>
          📂 {keptOriginal ? 'Show Original' : 'Open Folder'}
        </button>
        {!keptOriginal && (
          <button className="btn-secondary flex-1"
            onClick={() => open(() => window.api.openFileExternally(result.outputPath))}>
            ▶ Open File
          </button>
        )}
        <button className="btn-secondary"
          onClick={() => open(() => window.api.copyPathToClipboard(result.outputPath))}>
          📋 Copy Path
        </button>
      </div>
    </div>
  );
}
