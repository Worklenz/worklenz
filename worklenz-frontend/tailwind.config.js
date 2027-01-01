/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{js,jsx,ts,tsx}', './public/index.html'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '"Inter"',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          '"Helvetica Neue"',
          'Arial',
          '"Noto Sans"',
          'sans-serif',
          '"Apple Color Emoji"',
          '"Segoe UI Emoji"',
          '"Noto Color Emoji"',
        ],
      },
      colors: {
        // Mirrors src/config/design-tokens.ts
        blue: {
          50: '#f3f8ff',
          100: '#dceaff',
          200: '#c2daff',
          300: '#98c0fd',
          400: '#629cf6',
          500: '#3a7eee',
          600: '#1f65e0',
          700: '#1a51b8',
          800: '#1a438f',
          900: '#1a3870',
          950: '#12244a',
        },
        gray: {
          50: '#f8f9fb',
          100: '#f2f3f6',
          200: '#e6e8ec',
          300: '#d3d7de',
          400: '#9ba2b0',
          500: '#6c7382',
          600: '#4b5160',
          700: '#2f333d',
          750: '#282b34',
          800: '#1e2027',
          850: '#1a1c22',
          900: '#15171c',
          950: '#111318',
        },
      },
    },
  },
  plugins: [],
  darkMode: 'class',
};
