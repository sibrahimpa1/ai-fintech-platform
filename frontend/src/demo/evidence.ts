/** Claims checked against the evidence they cite. A port of backend/app/evidence.py. */
import type { Claim, EvidenceItem } from "../api.ts";
import { constants } from "./db.ts";
import { commas, round } from "./py.ts";

const W = "[\\p{L}\\p{N}_]", START = `(?<!${W})`, END = `(?!${W})`;
const ID = new RegExp(`${START}(?:[A-Z]{1,4}-[A-Z0-9]+(?:-[A-Z0-9]+)*|T[A-Z0-9]{8,13})${END}`, "gu");
const ISO_DATE = new RegExp(`${START}(\\d{4})-(\\d{2})-(\\d{2})${END}`, "gu");
const LONG_DATE = new RegExp(`${START}([A-Z][a-z]+) (\\d{1,2})(?:, (\\d{4}))?${END}`, "gu");
const NUMBER = /\$?\d[\d,]*(?:\.\d+)?%?/g;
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

/** The checkable tokens in a text: ids, dates (month, day) and numbers. */
function facts(text: string) {
  const { months, words: spelled } = constants();
  const ids = new Set(text.match(ID) ?? []);
  let rest = text.replace(ID, " ");
  const date = (m: number, d: number) => `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dates = new Set([...rest.matchAll(ISO_DATE)].map(([, , m, d]) => date(+m, +d)));
  rest = rest.replace(ISO_DATE, " ");
  for (const [, month, day, year] of [...rest.matchAll(LONG_DATE)]) {
    if (!Object.hasOwn(months, month.toLowerCase())) continue;
    dates.add(date(months[month.toLowerCase()], +day));
    rest = rest.replaceAll(`${month} ${day}${year ? `, ${year}` : ""}`, " ");
  }
  const numbers = new Set((rest.match(NUMBER) ?? []).map((raw) => round(Number(raw.replace(/[$%,]/g, "")), 2)));
  for (const w of rest.toLowerCase().match(/[a-z]+/g) ?? []) if (Object.hasOwn(spelled, w) && w !== "one" && w !== "zero") numbers.add(spelled[w]);
  return { ids, dates, numbers };
}

/** "$14,820" may stand for 14,820.35; "$14,000" may not. */
const numberOk = (n: number, known: Set<number>) => [...known].some((k) => Math.abs(n - k) < 0.005 || (Number.isInteger(n) && round(k) === n));
const missing = (said: Set<string>, source: Set<string>) => [...said].filter((x) => !source.has(x)).sort();

export function check(claims: { text: string; evidence: string[] }[], evidence: EvidenceItem[]): Claim[] {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  return claims.map((claim) => {
    const text = words(claim.text), all = [...new Set(claim.evidence)];
    const issues = all.filter((e) => !byId.has(e)).map((e) => `${e} does not exist`);
    const cited = all.filter((e) => byId.has(e));
    if (!cited.length) issues.push("No evidence cited");
    else {
      const source = facts(cited.map((e) => byId.get(e)!).map((e) => `${e.label} ${e.value} ${e.ref ?? ""}`).join(" ")), said = facts(text);
      issues.push(...missing(said.ids, source.ids).map((x) => `${x} is not in the cited evidence`));
      issues.push(...missing(said.dates, source.dates).map((x) => `${x} is not a date in the cited evidence`));
      issues.push(...[...said.numbers].sort((a, b) => a - b).filter((n) => !numberOk(n, source.numbers))
        .map((n) => `${commas(n, 2).replace(/\.00$/, "")} is not in the cited evidence`));
    }
    return { text, evidence: cited, issues };
  });
}
export function draft(claims: { text: string; evidence: string[] }[], evidence: EvidenceItem[], version = 1, edited_by: string[] = []) {
  const checked = check(claims, evidence);
  return { version, claims: checked, evidence, edited_by, unsupported: checked.filter((c) => c.issues.length).length };
}
export const narrative = (d: { claims: { text: string }[] }) => d.claims.map((c) => c.text).join(" ");
