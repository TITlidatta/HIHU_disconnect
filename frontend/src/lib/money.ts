/* Costs are whole nano-dollars, so sums are exact. Only the display rounds. */
export function usd(nano: number, digits?: number) {
  const value = nano / 1e9;
  const d = digits ?? (value === 0 || value >= 0.1 ? 2 : value >= 0.001 ? 4 : 6);
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
/** Every digit, for the detail view where numbers must add up. */
export function usdExact(nano: number) {
  const text = (nano / 1e9).toFixed(9).replace(/0+$/, '');
  const [whole, part = ''] = text.split('.');
  return `$${whole}.${part.padEnd(2, '0')}`;
}
export const compact = (n: number) =>
  n >= 1e6 ? `${n / 1e6}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
export const bytes = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1)} MB`
      : n >= 1e3
        ? `${Math.round(n / 1e3)} KB`
        : `${n} B`;
export const seconds = (ms: number) =>
  ms >= 60_000
    ? `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
    : `${(ms / 1000).toFixed(1)} s`;
