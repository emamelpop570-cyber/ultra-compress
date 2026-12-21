/**
 * The app's Content-Security-Policy, in one place so the build (meta tag) and the main
 * process (response header) cannot drift apart, and so a test can assert its contents.
 *
 * The page is a local file with a React bundle. It needs exactly: its own scripts, its
 * own styles (Tailwind's stylesheet plus inline style attributes), data: images.
 * No remote origin, no 'unsafe-eval', no frames, no forms, no plugins.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ');
