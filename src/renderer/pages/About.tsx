export default function About() {
  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <h1 className="text-3xl font-bold">About ULTRA COMPRESS</h1>
      <div className="card space-y-4">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-accent to-accent-light
                          flex items-center justify-center text-3xl font-bold">U</div>
          <div>
            <div className="text-xl font-bold">ULTRA COMPRESS</div>
            <div className="text-sm text-gray-500">Version 1.0.0</div>
          </div>
        </div>
        <p className="text-gray-400 leading-relaxed">
          Professional offline compression suite for video and file formats.
          All processing happens locally — your files never leave your machine.
        </p>
        <div className="border-t border-white/5 pt-4 space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-gray-500">Compression Engine</span>
            <span>FFmpeg (bundled)</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Video Codecs</span>
            <span>H.264, H.265, AV1</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">File Formats</span>
            <span>MP4, MKV, MOV, WebP, ZIP</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">License</span>
            <span>App: MIT · FFmpeg: GPLv3</span>
          </div>
          <div className="text-xs text-gray-500 pt-1">
            The bundled FFmpeg includes GPL-licensed encoders (libx264, libx265).
            See LICENSE-NOTICE.md in the app folder for the details.
          </div>
        </div>
      </div>
    </div>
  );
}
