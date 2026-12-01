/** @type {import('tailwindcss').Config} */
// Buno's look: black and white, Inter, grey neutrals, soft cards. The brand colour (Settings → Store) replaces the
// black primary at run time through a CSS variable.
module.exports = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['var(--font-sans)', 'var(--font-bangla)', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'] },
      colors: {
        brand: 'rgb(var(--brand) / <alpha-value>)',
        ink: '#111827', mute: '#6b7280', line: '#e5e7eb', cream: '#f9fafb',
        // Buno's Buy Now yellow
        buy: { DEFAULT: '#fcbc06', dark: '#e0a800', text: '#b88a00' },
      },
      maxWidth: { content: '1440px' },
    },
  },
  plugins: [],
};
