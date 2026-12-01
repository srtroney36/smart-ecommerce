/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'Hind Siliguri', 'system-ui', 'sans-serif'] },
      colors: {
        canvas: '#FAF9F5',
        obsidian: {
          DEFAULT: 'rgb(var(--admin-secondary) / <alpha-value>)',
          fg: 'rgb(var(--admin-secondary-fg) / <alpha-value>)',
          soft: '#212225',
          line: '#2A2B2F',
        },
        ink: { DEFAULT: '#141513', soft: '#3A3D37', mute: '#6B6E67', faint: '#989B93' },
        line: '#E5E4DE',
        brand: {
          DEFAULT: '#437A08',
          lime: 'rgb(var(--admin-primary) / <alpha-value>)',
          limeFg: 'rgb(var(--admin-primary-fg) / <alpha-value>)',
          limeHover: '#68BA00',
          soft: '#F3FCE3',
          border: '#BCE87E',
          dark: '#325E06',
          onDark: '#9BE836',
        },
        slate: {
          50: '#FAF9F5',
          100: '#F2F1EC',
          200: '#E5E4DE',
          300: '#D1D0C8',
          400: '#9B9D95',
          500: '#6E7069',
          600: '#4D5049',
          700: '#353732',
          800: '#222320',
          900: '#151517',
          950: '#0D0D0F',
        },
      },
    },
  },
  plugins: [],
};
