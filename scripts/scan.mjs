#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { join, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './lib/fsx.mjs';
import { classifyModels, daysBetween } from './lib/eol.mjs';

const DEFAULT_LIFECYCLE = fileURLToPath(new URL('../data/model-lifecycle.json', import.meta.url));

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', 'coverage', 'vendor',
  '__pycache__', '.venv', 'venv', 'target', '.cache', '.turbo', 'out',
]);
const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.java',
  '.json', '.yaml', '.yml', '.toml', '.env', '.md', '.txt', '.sh', '.rs', '.php',
]);
const MODEL_PATTERN =
  /\b(gpt-[0-9][\w.\-]*|o[134](?:-(?:mini|pro|preview))?|claude-[\w.\-]+|gemini-[\w.\-]+|llama-[\w.\-]+|mistral-[\w.\-]+|text-embedding-[\w.\-]+)\b/g;

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = args[index + 1];
  return next && !next.startsWith('--') ? next : true;
};
const root = flag('dir', '.');
const asJson = Boolean(flag('json', false));
const writePath = flag('write', null);
const failOnCritical = Boolean(flag('fail-on-critical', false));
const lifecyclePath = flag('lifecycle', DEFAULT_LIFECYCLE);
const exclude = String(flag('exclude', '')).split(',').filter(Boolean);
const excluded = (path) => path.endsWith('model-lifecycle.json') || exclude.some((e) => path.includes(e));

async function walk(dir, found = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.env') continue;
    const path = join(dir, entry.name);
    if (excluded(path)) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(path, found);
    } else if (TEXT_EXT.has(extname(entry.name).toLowerCase())) {
      found.push(path);
    }
  }
  return found;
}

function snippet(lines, lineNumber) {
  return (lines[lineNumber - 1] ?? '').trim().slice(0, 120);
}

async function main() {
  const files = await walk(root);
  const hits = new Map();

  for (const file of files) {
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    if (text.length > 512_000) continue;
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const match of line.matchAll(MODEL_PATTERN)) {
        const id = match[0].toLowerCase();
        const entry = hits.get(id) ?? { id, count: 0, files: new Map() };
        entry.count += 1;
        const rel = file.replace(/^\.\//, '');
        const fileEntry = entry.files.get(rel) ?? { count: 0, samples: [] };
        fileEntry.count += 1;
        if (fileEntry.samples.length < 2) fileEntry.samples.push(`${rel}:${i + 1}  ${snippet(lines, i + 1)}`);
        entry.files.set(rel, fileEntry);
        hits.set(id, entry);
      }
    });
  }

  const lifecycle = await readJson(lifecyclePath).catch(() => ({ models: [] }));
  const rows = [...hits.values()]
    .map((entry) => {
      const known = lifecycle.models.find((m) => m.id === entry.id || entry.id.startsWith(m.id));
      const daysLeft = known ? daysBetween(new Date(), known.retiresOn) : null;
      const severity = !known ? 'unknown' : daysLeft < 0 ? 'retired' : daysLeft <= 90 ? 'critical' : 'ok';
      return {
        id: entry.id,
        count: entry.count,
        files: [...entry.files.keys()],
        retiresOn: known?.retiresOn ?? null,
        replacement: known?.replacement ?? null,
        daysLeft,
        severity,
      };
    })
    .sort((a, b) => {
      const rank = { retired: 0, critical: 1, unknown: 2, ok: 3 };
      return rank[a.severity] - rank[b.severity] || b.count - a.count;
    });

  const blocking = rows.filter((r) => r.severity === 'retired' || r.severity === 'critical');

  if (asJson) {
    console.log(JSON.stringify({ root, scannedFiles: files.length, models: rows }, null, 2));
  } else {
    console.log(`\nScanned ${files.length} files under ${root}\n`);
    if (!rows.length) {
      console.log('No model identifiers found.');
    } else {
      const pad = Math.max(...rows.map((r) => r.id.length), 5);
      console.log(`${'MODEL'.padEnd(pad)}  HITS  FILES  RETIRES      STATUS`);
      for (const row of rows) {
        const status =
          row.severity === 'unknown'
            ? '❔ no retirement date on file'
            : row.severity === 'retired'
              ? `⛔ retired ${Math.abs(row.daysLeft)}d ago`
              : row.severity === 'critical'
                ? `🔴 ${row.daysLeft}d left`
                : `✅ ${row.daysLeft}d left`;
        console.log(
          `${row.id.padEnd(pad)}  ${String(row.count).padStart(4)}  ${String(row.files.length).padStart(5)}  ${(
            row.retiresOn ?? 'unknown'
          ).padEnd(11)}  ${status}`
        );
      }
      console.log('');
      if (blocking.length) {
        console.log(`${blocking.length} model(s) need action within 90 days.`);
        for (const row of blocking) {
          if (row.replacement) console.log(`  ${row.id} → ${row.replacement}`);
        }
      } else {
        console.log('No models are inside the 90-day retirement window.');
      }
    }
  }

  if (writePath) {
    const inventory = {
      version: 1,
      service: basename(process.cwd()),
      owner: 'unknown',
      primaryModel: rows[0]?.id ?? null,
      models: rows.map((row) => ({
        id: row.id,
        provider: lifecycle.models.find((m) => row.id.startsWith(m.id))?.provider ?? 'unknown',
        alias: null,
        usedIn: row.files.slice(0, 10),
        owner: 'unknown',
        addedOn: new Date().toISOString().slice(0, 10),
      })),
      prompts: [],
      dataFlows: [],
      identityAttribution: null,
      auditRecords: 'ai-release-record.json',
      evalSuite: 'evals/golden.jsonl',
      subprocessors: [],
    };
    await writeJson(writePath, inventory);
    console.log(`\nWrote inventory skeleton to ${writePath}. Fill in owners, prompts and data flows.`);
  }

  process.exit(failOnCritical && blocking.length ? 1 : 0);
}

main().catch((err) => {
  console.error(`scan failed: ${err.message}`);
  process.exit(2);
});
