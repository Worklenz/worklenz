// colors.ts
// Aligned with client-portal dark mode colors for consistency
export const colors = {
  white: '#fff',
  darkGray: '#111318', // Updated to match client-portal layout background
  darkContainer: '#191b21', // Added for consistent container background in dark mode
  lightGray: '#686d78',
  deepLightGray: '#d1d0d3',
  lightBeige: '#fde8b5',
  skyBlue: '#1f65e0',
  midBlue: '#b9cef1',
  paleBlue: '#ebf3ff',
  vibrantOrange: '#f56a00',
  limeGreen: '#2b9a66',
  lightGreen: '#c2e4d0',
  yellow: '#f8d914',
  darkYellow: '#d4b106', // Darker yellow for better light theme visibility
  orange: '#ff7a45', // Added standard orange
  red: '#e5484d', // Added red for errors/warnings
  transparent: 'transparent',
};

export const applyCssVariables = () => {
  const root = document.documentElement;
  Object.entries(colors).forEach(([key, value]) => {
    root.style.setProperty(`--color-${key}`, value);
  });
};
