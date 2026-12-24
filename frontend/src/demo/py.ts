/** Python's number formatting and rounding, so the demo prints what the server prints. */

/** Decimal digits of x rounded to n places the way Python does: exactly, ties to even. */
function digits(x: number, n: number): string {
  const s = Math.abs(x).toFixed(n);
  const rest = Math.abs(x).toFixed(Math.min(100, n + 40)).slice(n ? s.length : s.length + 1);
  // toFixed rounds an exact tie up. A tie that landed on an odd digit has to go down again.
  if (/^50*$/.test(rest.slice(0, 40)) && "13579".includes(s.at(-1)!)) {
    const unit = 10 ** -n;
    return (Number(s) - unit).toFixed(n);
  }
  return s;
}
export function round(x: number, n = 0): number {
  const v = Number(digits(x, n));
  return x < 0 && v ? -v : v;
}
export function fixed(x: number, n: number): string {
  return (x < 0 || Object.is(x, -0) ? "-" : "") + digits(x, n);
}
/** f"{x:,.nf}" */
export const commas = (x: number, n = 0) => fixed(x, n).replace(/\d+/, (int) => int.replace(/\B(?=(\d{3})+$)/g, ","));
export const usd = (x: number, n = 2) => `$${commas(x, n)}`;
export const percent = (x: number, n = 1) => `${fixed(x * 100, n)}%`;
export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** json.dumps(value, sort_keys=True, separators=(",", ":")) */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${text(k)}:${canonical(v)}`).join(",")}}`;
  return typeof value === "string" ? text(value) : JSON.stringify(value ?? null);
}
const text = (s: string) => JSON.stringify(s).replace(/[\u007f-\uffff]/g, (c) => c === "\u007f" ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const K = new Uint32Array(64), H0 = new Uint32Array(8);
for (let n = 2, i = 0; i < 64; n++) {
  let prime = true;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
  if (!prime) continue;
  const frac = (x: number) => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
  if (i < 8) H0[i] = frac(Math.sqrt(n));
  K[i++] = frac(Math.cbrt(n));
}
/** crypto.subtle is asynchronous; the audit chain has to grow inside one step. */
export function sha256(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const data = new Uint8Array(((bytes.length + 8) >> 6 << 6) + 64), view = new DataView(data.buffer);
  data.set(bytes);
  data[bytes.length] = 0x80;
  view.setUint32(data.length - 8, Math.floor(bytes.length / 2 ** 29));
  view.setUint32(data.length - 4, bytes.length << 3);
  const h = H0.slice(), w = new Uint32Array(64);
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < data.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = w[i - 16] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7] + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, x] = h;
    for (let i = 0; i < 64; i++) {
      const t = (x + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const u = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [x, g, f, e, d, c, b, a] = [g, f, e, (d + t) | 0, c, b, a, (t + u) | 0];
    }
    [a, b, c, d, e, f, g, x].forEach((v, i) => { h[i] += v; });
  }
  return [...h].map((v) => v.toString(16).padStart(8, "0")).join("");
}

export const DAY = 86_400_000;
export const time = (iso: string) => Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
export const iso = (ms: number) => new Date(ms).toISOString();
export const date = (ms: number) => iso(ms).slice(0, 10);
export function addBusinessDays(start: number, days: number): number {
  let out = start;
  while (days > 0) {
    out += DAY;
    if (new Date(out).getUTCDay() % 6 !== 0) days--;
  }
  return out;
}
