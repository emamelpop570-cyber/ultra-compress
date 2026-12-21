/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/renderer/**/*.{html,tsx,ts}'],
  theme: {
    extend: {
      colors: {
        bg: { DEFAULT: '#0a0a0f', 100: '#0f0f18', 200: '#151522', 300: '#1c1c2e' },
        accent: { DEFAULT: '#7c3aed', hover: '#8b5cf6', light: '#a78bfa' },
        success: '#10b981',
        danger: '#ef4444',
        warn: '#f59e0b'
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', '-apple-system', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Mono', 'Consolas', 'ui-monospace', 'monospace']
      }
    }
  },
  plugins: []
};
