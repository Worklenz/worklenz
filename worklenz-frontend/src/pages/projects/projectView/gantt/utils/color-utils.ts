/** Convert a `#rrggbb` (or `rrggbb`) hex colour to an `rgba(r, g, b, alpha)` string. */
export const addAlphaToHex = (hex: string, alpha: number): string => {
  const cleanHex = hex.replace('#', '');

  const r = parseInt(cleanHex.substring(0, 2), 16);
  const g = parseInt(cleanHex.substring(2, 4), 16);
  const b = parseInt(cleanHex.substring(4, 6), 16);

  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};
