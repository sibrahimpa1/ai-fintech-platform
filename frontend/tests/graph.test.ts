import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Network } from "../src/api.ts";
import { brief, conflicts, layout } from "../src/components/graphLayout.ts";

// The seeded networks. backend/tests/test_networks.py fails if this file no longer matches the seed.
const networks: Network[] = JSON.parse(readFileSync(new URL("./networks.json", import.meta.url), "utf8"));

for (const n of networks)
  for (const height of [320, 400])
    test(`${n.id}: no label touches another label, node, arrowhead or line at height ${height}`, () => {
      for (let width = 560; width <= 1400; width += 7) assert.deepEqual(conflicts(layout(n, width, height), width, height), [], `width ${width}`);
    });

for (const n of networks)
  test(`${n.id}: the short names fit on a phone`, () => {
    for (let width = 316; width < 560; width += 4) assert.deepEqual(conflicts(layout(brief(n), width, 540), width, 540), [], `width ${width}`);
  });

test("a collision is found", () => {
  const l = layout(networks[0], 640, 320);
  l.nodes[1].text = { ...l.nodes[0].text };
  assert.ok(conflicts(l, 640, 320).length > 0);
});
