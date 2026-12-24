/** The demo answers like the backend. Requests and replies were recorded by backend/scripts/demo_parity.py. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import * as db from "../src/demo/db.ts";
import { boot, expireOverdue, handle } from "../src/demo/server.ts";

const data = new URL("../src/demo/data/", import.meta.url), trace = new URL("./demo-trace.json.gz", import.meta.url);
type Entry = Record<string, any>;

// Made by chance or measured, so never the same twice.
const SKIP = new Set(["duration_ms", "latency_ms", "hash", "prev_hash", "head_hash", "ip", "usage", "prompt_sha256", "masked_values",
  "actions"]); // the audit page has no use for the list of actions
const TIME = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)?$/;
/** The backend writes UTC with or without a zone, and microseconds. */
const moment = (s: string) => Date.parse(s.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1") + (/(Z|[+-]\d\d:\d\d)$/.test(s) ? "" : "Z"));
const RANDOM = /\b(?:[0-9a-f]{64}|[0-9a-f]{12}|T[0-9A-F]{11}|(?:ACH|SAR|LN)-[0-9A-F-]{6,})\b/g;

/** New ids differ. Each one has to stand for the same thing everywhere. */
class Names {
  there = new Map<string, string>();
  back = new Map<string, string>();
  bind(expected: string, actual: string) {
    if (!this.there.has(expected) && !this.back.has(actual)) { this.there.set(expected, actual); this.back.set(actual, expected); }
    return this.there.get(expected) === actual;
  }
  translate(x: any): any {
    if (typeof x === "string") return x.replace(RANDOM, (id) => this.there.get(id) ?? id);
    if (Array.isArray(x)) return x.map((y) => this.translate(y));
    return x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, this.translate(v)])) : x;
  }
}

/** The first difference, or null. */
function difference(expected: any, actual: any, names: Names, at = ""): string | null {
  const wrong = () => `${at}: expected ${JSON.stringify(expected)?.slice(0, 300)}, got ${JSON.stringify(actual)?.slice(0, 300)}`;
  if (typeof expected === "string" && typeof actual === "string") {
    if (expected === actual) return null;
    if (TIME.test(expected) && TIME.test(actual)) return moment(expected) === moment(actual) ? null : wrong();
    const a = expected.match(RANDOM) ?? [], b = actual.match(RANDOM) ?? [];
    return expected.replace(RANDOM, "#") === actual.replace(RANDOM, "#") && a.every((id, i) => names.bind(id, b[i])) ? null : wrong();
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return wrong() + ` (${expected.length} and ${actual?.length} items)`;
    for (let i = 0; i < expected.length; i++) {
      const d = difference(expected[i], actual[i], names, `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object") return wrong();
    for (const k of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (SKIP.has(k)) continue;
      const d = difference(expected[k], actual[k], names, `${at}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return Object.is(expected, actual) || expected === actual ? null : wrong();
}

// CI sets DEMO_PARITY, so that a missing recording fails instead of being skipped.
const ready = !!process.env.DEMO_PARITY || existsSync(trace) && existsSync(new URL("core.json", data));
test("every recorded request gets the backend's answer", { skip: !ready && "run scripts.demo_data and scripts.demo_parity first" }, () => {
  for (const f of readdirSync(data)) db.provide(f.replace(".json", ""), JSON.parse(readFileSync(new URL(f, data), "utf8")));
  boot();
  const names = new Names(), wrong: string[] = [];
  const send = (method: string, path: string, body: unknown, token?: string) => {
    try {
      return { ok: true, reply: handle({ method, path, body, token }) as any };
    } catch (e) {
      if (!(e instanceof db.HttpError)) throw e;
      return { ok: false, status: e.status, reply: { detail: e.detail } };
    }
  };
  const entries: Entry[] = JSON.parse(gunzipSync(readFileSync(trace)).toString());
  entries.forEach((e, i) => {
    if (e.at) db.clock.freeze(Date.parse(e.at));
    if (e.login) { send("POST", "/api/auth/login", { email: e.login }); return; }
    if ("expire" in e) { expireOverdue(); return; }
    if (e.put) { db.put(e.put, e.row); db.commit(); return; }
    if (e.patch) { db.patch(e.patch, e.id, e.fields); db.commit(); return; }
    const got = send(e.method, names.translate(e.path), names.translate(e.body), e.user), about = `#${i} ${e.method} ${e.path} by ${e.user}`;
    if (got.ok !== e.status < 400 || (!got.ok && got.status !== e.status)) {
      wrong.push(`${about}: expected ${e.status} ${JSON.stringify(e.reply).slice(0, 200)}, got ${got.ok ? 200 : got.status} ${JSON.stringify(got.reply)?.slice(0, 200)}`);
      return;
    }
    // Field errors: the same fields are refused; the wording belongs to the form that shows it.
    const plain = (r: any) => (e.status === 422 && Array.isArray(r.detail) ? { detail: r.detail.map((x: any) => ({ loc: x.loc, msg: x.msg })) } : r);
    const d = difference(plain(e.reply), JSON.parse(JSON.stringify(plain(got.reply))), names);
    if (d) wrong.push(`${about}${d}`);
  });
  assert.equal(wrong.length, 0, `${wrong.length} of ${entries.length} differ:\n${wrong.slice(0, 12).join("\n")}`);
  db.clock.freeze(null);
});
