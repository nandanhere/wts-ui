#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";

const MAX_FILES = 32;
const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_WALK_ENTRIES = 8_192;
const ALLOWED_FILES = new Set([
  "agent-report.json",
  "context.json",
  "graph-manifest.json",
  "verification-plan.json",
  "verification-result.json",
]);
const ALLOWED_LOG_SUFFIX = ".log";
const SENSITIVE_KEY =
  /(access.?key|api.?key|authorization|cookie|credential|password|private.?key|secret|token)/i;
const ABSOLUTE_PATH = /\/(?:[^/\s"']+\/)+[^/\s"',)}\]]+/g;

function usage() {
  console.error(
    "Usage: node scripts/collect-selfhost-evidence.mjs <runtime-root> <output-directory>",
  );
}

function sanitizeUrl(value) {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:", "ssh:", "git:"].includes(parsed.protocol)) {
      return null;
    }
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeString(value, runtimeRoots) {
  let sanitized = value;
  for (const runtimeRoot of runtimeRoots) {
    sanitized = sanitized.split(runtimeRoot).join("[selfhost-runtime]");
  }
  const sanitizedUrl = sanitizeUrl(sanitized);
  if (sanitizedUrl !== null) {
    return sanitizedUrl;
  }
  return sanitized.replace(ABSOLUTE_PATH, (candidate) => {
    if (candidate.startsWith("/api/")) {
      return candidate;
    }
    return `[absolute-path]/${basename(candidate)}`;
  });
}

// Log lines and filenames can both contain credentials. Emit fixed labels only.
const LOG_DIAGNOSTICS = [
  [/system library .*(?:webkit2gtk|gtk\+-3|gdk-3|javascriptcoregtk).*not found/i, "Missing GTK or WebKit development package"],
  [/no space left on device/i, "Disk full"],
  [/AddrInUse|address already in use/i, "Address already in use"],
  [/permission denied|operation not permitted/i, "Permission denied"],
  [/compilation failed|could not compile/i, "Compilation failed"],
  [/test result: FAILED|^test .* \.\.\. FAILED$/m, "Tests failed"],
  [/panicked at/, "Process panicked"],
  [/timed out|deadline exceeded/i, "Time limit exceeded"],
  [/StartupExited/, "Service exited during startup"],
];

function summarizeLog(text) {
  const labels = LOG_DIAGNOSTICS
    .filter(([pattern]) => pattern.test(text))
    .map(([, label]) => label);
  return labels.length ? labels.join("\n") + "\n" : "Log content omitted.\n";
}

function evidenceName(path) {
  const name = basename(path);
  if (!name.endsWith(ALLOWED_LOG_SUFFIX)) return name;
  if (basename(join(path, "..")) === "runtime-logs") {
    if (name.endsWith(".stderr.log")) return "runtime.stderr.log";
    if (name.endsWith(".stdout.log")) return "runtime.stdout.log";
    return "runtime.log";
  }
  return /^repo-\d{1,6}-(?:(?:cargo|npm)-test|(?:go|python)-test-\d{1,6})\.log$/.test(name)
    ? name
    : "check.log";
}

function sanitize(value, runtimeRoots, key = "") {
  if (SENSITIVE_KEY.test(key)) {
    return value === null ? null : "[redacted]";
  }
  if (typeof value === "string") {
    return sanitizeString(value, runtimeRoots);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, runtimeRoots));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        sanitize(childValue, runtimeRoots, childKey),
      ]),
    );
  }
  return value;
}

async function collectEvidenceFiles(runtimeRoot) {
  const matches = [];
  const pending = [join(runtimeRoot, "workspaces")];
  let visited = 0;

  while (pending.length > 0 && matches.length < MAX_FILES) {
    const directory = pending.shift();
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_WALK_ENTRIES) {
        return matches;
      }
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") {
          continue;
        }
        pending.push(path);
        continue;
      }
      if (
        entry.isFile() &&
        ((basename(directory) === ".wts" && ALLOWED_FILES.has(entry.name)) ||
          (basename(directory) === "logs" &&
            basename(join(directory, "..")) === ".wts" &&
            entry.name.endsWith(ALLOWED_LOG_SUFFIX)) ||
          (basename(directory) === "runtime-logs" &&
            basename(join(directory, "..")) === ".wts" &&
            entry.name.endsWith(ALLOWED_LOG_SUFFIX)))
      ) {
        matches.push(path);
        if (matches.length >= MAX_FILES) {
          return matches;
        }
      }
    }
  }
  return matches.sort();
}

async function main() {
  const [runtimeArgument, outputArgument] = process.argv.slice(2);
  if (!runtimeArgument || !outputArgument) {
    usage();
    process.exitCode = 2;
    return;
  }

  const requestedRuntimeRoot = resolve(runtimeArgument);
  const runtimeRoot = await realpath(runtimeArgument);
  const outputRoot = resolve(outputArgument);
  if (
    outputRoot === runtimeRoot ||
    outputRoot.startsWith(`${runtimeRoot}${sep}`)
  ) {
    throw new Error("evidence output must be outside the disposable runtime");
  }

  await mkdir(outputRoot, { recursive: true });
  const sourceFiles = await collectEvidenceFiles(runtimeRoot);
  const manifest = {
    schemaVersion: 1,
    source: "isolated-wts-selfhost-runtime",
    bounded: true,
    redacted: true,
    limits: {
      maxFiles: MAX_FILES,
      maxSourceBytesPerFile: MAX_SOURCE_BYTES,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    },
    files: [],
    skipped: [],
  };
  let outputBytes = 0;

  for (const [index, sourcePath] of sourceFiles.entries()) {
    const sourceName = evidenceName(sourcePath);
    const source = await readFile(sourcePath);
    const sourceRelativePath = relative(runtimeRoot, sourcePath);
    if (source.byteLength > MAX_SOURCE_BYTES) {
      manifest.skipped.push({
        file: sourceName,
        reason: "source-too-large",
      });
      continue;
    }

    let serialized;
    if (sourceName.endsWith(ALLOWED_LOG_SUFFIX)) {
      serialized = summarizeLog(source.toString("utf8"));
    } else {
      let parsed;
      try {
        parsed = JSON.parse(source.toString("utf8"));
      } catch {
        manifest.skipped.push({
          file: sourceName,
          reason: "invalid-json",
        });
        continue;
      }
      serialized = `${JSON.stringify(
        sanitize(parsed, [runtimeRoot, requestedRuntimeRoot]),
        null,
        2,
      )}\n`;
    }
    const bytes = Buffer.byteLength(serialized);
    if (outputBytes + bytes > MAX_OUTPUT_BYTES) {
      manifest.skipped.push({
        file: sourceName,
        reason: "bundle-limit",
      });
      break;
    }

    const destinationName = `${String(index + 1).padStart(2, "0")}-${sourceName}`;
    await writeFile(join(outputRoot, destinationName), serialized, {
      flag: "wx",
      mode: 0o600,
    });
    outputBytes += bytes;
    manifest.files.push({
      file: destinationName,
      sourceKind: sourceName,
      sourceScopeHash: createHash("sha256")
        .update(sourceRelativePath)
        .digest("hex"),
      bytes,
      sha256: createHash("sha256").update(serialized).digest("hex"),
    });
  }

  await writeFile(
    join(outputRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log(
    `Captured ${manifest.files.length} sanitized evidence file(s); ` +
      `${manifest.skipped.length} skipped.`,
  );
}

await main();
