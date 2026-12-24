export const usd = (n: number | null | undefined, digits = 0) =>
  n == null ? "" : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits });
export const money = (n: number | null | undefined) => usd(n, n != null && n % 1 ? 2 : 0);
/** $1.2k, $3.4M */
export const compact = (n: number) =>
  Math.abs(n) < 1000 ? usd(n) : n.toLocaleString("en-US", { style: "currency", currency: "USD", notation: "compact", maximumSignificantDigits: 3 }).replace("K", "k");
export const pct = (n: number | null | undefined, digits = 1) => (n == null ? "" : `${(n * 100).toFixed(digits)}%`);
export const num = (n: number) => n.toLocaleString("en-US");

/** The API sends UTC; SQLite drops the zone. */
export function parse(iso: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return new Date(iso + "T00:00:00Z");
  return new Date(/(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : iso + "Z");
}

// The demo bank runs on its own clock. Everything relative is measured against the server's time.
let offset = 0;
export const setServerNow = (iso: string) => { offset = parse(iso).getTime() - Date.now(); };
export const now = () => new Date(Date.now() + offset);

export const day = (iso?: string | null) =>
  iso ? parse(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
export const when = (iso?: string | null) =>
  iso ? parse(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" }) : "";

export function due(iso?: string | null): { text: string; late: boolean; soon: boolean } | null {
  if (!iso) return null;
  const hours = (parse(iso).getTime() - now().getTime()) / 3_600_000;
  if (hours < 0) return { text: hours > -48 ? "Overdue" : `Overdue ${Math.round(-hours / 24)} d`, late: true, soon: false };
  if (hours < 24) return { text: `${Math.max(1, Math.round(hours))} h left`, late: false, soon: true };
  return { text: `Due ${day(iso)}`, late: false, soon: hours < 48 };
}

export const KIND: Record<string, string> = {
  loan_review: "Loan", vendor_payment: "Invoice", aml_triage: "Alert", network_case: "Network",
};
export const person = (email?: string | null) =>
  !email ? "" : email === "system" || email === "workflow-engine" ? "System"
    : email.split("@")[0].split(".")[0].replace(/^./, (c) => c.toUpperCase());
/** Summaries name people by email; show the person. */
export const names = (text: string) => text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (e) => person(e));
/** A check's detail for reading: "Oct 29" for 2026-10-29 and "$950" for $950.00. */
export const plain = (text: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => day(d)).replace(/(\d)\.00\b/g, "$1");
