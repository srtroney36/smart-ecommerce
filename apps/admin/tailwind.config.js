/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'Hind Siliguri', 'system-ui', 'sans-serif'] },
      colors: {
        ink: { DEFAULT: '#0f172a', soft: '#334155', mute: '#64748b', faint: '#94a3b8' },
        line: '#e2e8f0',
        brand: { DEFAULT: '#4f46e5', soft: '#eef2ff', dark: '#3730a3' },
      },
    },
  },
  plugins: [],
};
