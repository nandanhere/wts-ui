#!/usr/bin/env bash
set -euo pipefail

# Exercise the same CLI and output path as the workspace adapter.
root="$(mktemp -d "${TMPDIR:-/tmp}/wts-graph-check.XXXXXXXX")"
trap 'rm -rf "$root"' EXIT
mkdir "$root/orders-api"
printf '%s\n' 'export function total(count, amount) { return count * amount; }' > "$root/orders-api/total.js"
(
  cd "$root"
  graphify update "$PWD" --no-cluster
  node --input-type=module <<'NODE'
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const graph = JSON.parse(readFileSync("graphify-out/graph.json", "utf8"));
assert.ok(graph.nodes.some(node => JSON.stringify(node).includes("orders-api/total.js")),
  "The workspace graph must contain the sample source file.");
NODE
)
