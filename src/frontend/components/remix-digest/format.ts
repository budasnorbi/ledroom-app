export const fmt = (n: number) =>
  new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
export const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("sv-SE").slice(0, 16) : "–";
