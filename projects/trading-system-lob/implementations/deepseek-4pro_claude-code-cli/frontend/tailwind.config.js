/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        panel: '#0b1220',
        panel2: '#101827',
        accent: '#7cf7c0',
        danger: '#ff6b6b',
        warn: '#ffb86b',
      },
      boxShadow: {
        glow: '0 0 12px rgba(124, 247, 192, 0.15)',
      },
    },
  },
  plugins: [],
};
