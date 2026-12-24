/** Claims checked against the evidence they cite. A port of backend/app/evidence.py. */
import type { Claim, EvidenceItem } from "../api.ts";
import { constants } from "./db.ts";
import { commas, round } from "./py.ts";

const W = "[\\p{L}\\p{N}_]", START = `(?<!${W})`, END = `(?!${W})`;
// An id carries a digit, so a word in capitals is not one. Alerts have 12 hexadecimal characters: their
// digits are a name, never an amount or a count.
const ID = new RegExp(`${START}(?:[A-Z]{1,4}-(?=[A-Z0-9-]*[0-9])[A-Z0-9]+(?:-[A-Z0-9]+)*|T(?=[A-Z]*[0-9])[A-Z0-9]{8,13}|[0-9a-f]{12})${END}`, "gu");
const ISO_DATE = new RegExp(`${START}([0-9]{4})-([0-9]{2})-([0-9]{2})${END}`, "gu");
const MONTH_DAY = new RegExp(`${START}([A-Z][a-z]+)\\.? ([0-9]{1,2})(?:,? ([0-9]{4}))?${END}`, "gu");
const DAY_MONTH = new RegExp(`${START}([0-9]{1,2}) ([A-Z][a-z]+)\\.?(?: ([0-9]{4}))?${END}`, "gu");
const NUMBER = new RegExp(`([$€£]?)([0-9]{1,3}(?:,[0-9]{3})+(?![0-9])|[0-9]+)(\\.[0-9]+)?(?:(k|m|bn)${END}| (thousand|million|billion)${END})?(%| percent${END})?`, "giu");
const SPACE = /(?:(?!\ufeff)[\s\x1c-\x1f\x85])+/;
const words = (text: string) => text.split(SPACE).filter(Boolean).join(" ");

export class Evidence {
  items: EvidenceItem[] = [];
  add(label: string, value: string, source: string, ref: string | null = null): string {
    const id = `E${this.items.length + 1}`;
    this.items.push({ id, label, value, source, ref });
    return id;
  }
}

/** The value of a digit of any script: each has its ten in a row, starting at zero. */
function digit(c: string): string {
  let at = c.codePointAt(0)!, n = 0;
  if (at >= 0x1d7ce && at <= 0x1d7ff) return String((at - 0x1d7ce) % 10);
  while (/\p{Nd}/u.test(String.fromCodePoint(--at))) n++;
  return String(n % 10);
}

/** Numbers written as words: "twelve", "thirty-five", "two hundred". "One" and "zero" alone are left out,
 * since "one of them" is not a count. */
function spelled(text: string): number[] {
  const { words: units, groups } = constants(), out: number[] = [];
  const value = (w: string | null, of: Record<string, number>) => (w !== null && Object.hasOwn(of, w) ? of[w] : null);
  let total = 0, current = 0, last: string | null = null;
  for (const w of [...(text.toLowerCase().match(/[a-z]+/g) ?? []), ""]) {
    const group = value(w, groups), unit = value(w, units), before = value(last, units);
    if (group !== null && last !== null) {
      if (group >= 1_000) [total, current] = [total + Math.max(current, 1) * group, 0];
      else current = Math.max(current, 1) * group;
    } else if (unit !== null && (value(last, groups) !== null || (before !== null && before >= 20 && unit > 0 && unit < 10))) current += unit;
    else {
      if (last !== null && !((last === "one" || last === "zero") && total + current <= 1)) out.push(total + current);
      [total, last] = [0, null];
      if (unit === null && group === null) continue;
      [total, current] = group !== null && group >= 1_000 ? [group, 0] : [0, unit ?? group!];
    }
    last = w;
  }
  return out;
}

interface Dated { year: number | null; month: number; day: number }
interface Amount { unit: string; n: number }
/** The checkable tokens in a text: ids, dates and numbers with their unit. */
function facts(raw: string) {
  const { months, scales } = constants(), text = raw.replace(/\p{Nd}/gu, digit);
  const ids = new Set(text.match(ID) ?? []), dates = new Map<string, Dated>(), numbers = new Map<string, Amount>();
  const add = (unit: string, n: number) => numbers.set(`${unit}${n}`, { unit, n });
  const take = (year: string | undefined, month: string, day: string, whole: string) => {
    const key = month.toLowerCase(), m = /^\d+$/.test(key) ? +key : Object.hasOwn(months, key) ? months[key] : null;
    if (m === null) return whole;
    dates.set(`${year}-${m}-${+day}`, { year: year ? +year : null, month: m, day: +day });
    return " ";
  };
  const rest = text.replace(ID, " ").replace(ISO_DATE, (all, y, m, d) => take(y, m, d, all))
    .replace(MONTH_DAY, (all, m, d, y) => take(y, m, d, all)).replace(DAY_MONTH, (all, d, m, y) => take(y, m, d, all))
    .replace(NUMBER, (_, unit, whole, part, short, long, percent) => {
      add(unit || (percent ? "%" : ""), round(Number(whole.replaceAll(",", "") + (part ?? "")) * (scales[(short ?? long ?? "").toLowerCase()] ?? 1), 2));
      return " ";
    });
  for (const n of spelled(rest)) add("", n);
  return { ids, dates: [...dates.values()], numbers: [...numbers.values()] };
}

const dateOk = (said: Dated, known: Dated[]) => known.some((k) => said.month === k.month && said.day === k.day && (said.year === null || said.year === k.year));
/** "$14,820" may stand for 14,820.35; "$14,000" may not, and neither may "$30" for 30 days. */
const numberOk = ({ unit, n }: Amount, known: Amount[]) =>
  known.some((k) => (unit === "" || unit === k.unit) && (Math.abs(n - k.n) < 0.005 || (k.n >= 100 && Number.isInteger(n) && round(k.n) === n)));
const two = (n: number) => String(n).padStart(2, "0");
const show = ({ unit, n }: Amount) => {
  const text = commas(n, 2).replace(/\.00$/, "");
  return unit === "%" ? `${text}%` : unit + text;
};

export function check(claims: { text: string; evidence: string[] }[], evidence: EvidenceItem[]): Claim[] {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  return claims.map((claim) => {
    const text = words(claim.text), all = [...new Set(claim.evidence)];
    const issues = all.filter((e) => !byId.has(e)).map((e) => `${e} does not exist`);
    const cited = all.filter((e) => byId.has(e));
    if (!cited.length) issues.push("No evidence cited");
    else {
      const source = facts(cited.map((e) => byId.get(e)!).map((e) => `${e.label} ${e.value} ${e.ref ?? ""}`).join(" ")), said = facts(text);
      issues.push(...[...said.ids].filter((x) => !source.ids.has(x)).sort().map((x) => `${x} is not in the cited evidence`));
      issues.push(...said.dates.sort((a, b) => (a.year ?? 0) - (b.year ?? 0) || a.month - b.month || a.day - b.day).filter((d) => !dateOk(d, source.dates))
        .map((d) => `${d.year ? `${d.year}-` : ""}${two(d.month)}-${two(d.day)} is not a date in the cited evidence`));
      issues.push(...said.numbers.sort((a, b) => a.n - b.n || (a.unit < b.unit ? -1 : 1)).filter((n) => !numberOk(n, source.numbers))
        .map((n) => `${show(n)} is not in the cited evidence`));
    }
    return { text, evidence: cited, issues };
  });
}
export function draft(claims: { text: string; evidence: string[] }[], evidence: EvidenceItem[], version = 1, edited_by: string[] = []) {
  const checked = check(claims, evidence);
  return { version, claims: checked, evidence, edited_by, unsupported: checked.filter((c) => c.issues.length).length };
}
export const narrative = (d: { claims: { text: string }[] }) => d.claims.map((c) => c.text).join(" ");
