/** @type {import('tailwindcss').Config} */
// Dynamic Open Commerce theme: Settings → Theme & colours updates --brand, --brand-fg, --secondary, --secondary-fg,
// plus Header, Category bar, and Footer colours at run time.
module.exports = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['var(--font-sans)', 'var(--font-bangla)', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'] },
      colors: {
        canvas: '#FAF9F5',
        cream: '#F2F1EC',
        obsidian: {
          DEFAULT: 'rgb(var(--secondary) / <alpha-value>)',
          fg: 'rgb(var(--secondary-fg) / <alpha-value>)',
          soft: '#232326',
          line: '#2C2C30',
        },
        secondary: {
          DEFAULT: 'rgb(var(--secondary) / <alpha-value>)',
          fg: 'rgb(var(--secondary-fg) / <alpha-value>)',
        },
        brand: {
          DEFAULT: 'rgb(var(--brand) / <alpha-value>)',
          fg: 'rgb(var(--brand-fg) / <alpha-value>)',
          ink: 'rgb(var(--brand-ink) / <alpha-value>)',
        },
        ink: '#141513',
        mute: '#6B6E67',
        line: '#E5E4DE',
        buy: {
          DEFAULT: 'rgb(var(--brand) / <alpha-value>)',
          fg: 'rgb(var(--brand-fg) / <alpha-value>)',
          text: 'rgb(var(--brand-ink) / <alpha-value>)',
        },
        gray: {
          50: '#FAF9F5',
          100: '#F2F1EC',
          200: '#E5E4DE',
          300: '#D1D0C8',
          400: '#9B9D95',
          500: '#6E7069',
          600: '#4D5049',
          700: '#353732',
          800: '#222320',
          900: '#18181A',
          950: '#0E0E10',
        },
      },
      maxWidth: { content: '1440px' },
    },
  },
  plugins: [],
};
