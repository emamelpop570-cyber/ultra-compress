declare module 'ffmpeg-static' {
  const path: string | null;
  export default path;
}

declare module 'ffprobe-static' {
  export const path: string;
  export const version: string;
  const ffprobe: { path: string; version: string };
  export default ffprobe;
}
