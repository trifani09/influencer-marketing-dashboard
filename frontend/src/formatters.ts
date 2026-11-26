export const compactCount = (value: number) =>
  value >= 1e6
    ? (value / 1e6).toFixed(1) + "M"
    : value >= 1e3
      ? Math.round(value / 1000) + "K"
      : String(value);
