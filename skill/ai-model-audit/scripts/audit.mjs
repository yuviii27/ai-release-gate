#!/usr/bin/env node
// AI model exposure audit. Zero dependencies, offline, read-only.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, extname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = fileURLToPath(new URL('..', import.meta.url));
const LIFECYCLE_PATH = join(SKILL_DIR, 'data', 'lifecycle.json');
const DAY_MS = 86_400_000;
const WARN_DAYS = 90;
const MAX_FILE_BYTES = 512_000;

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', 'coverage', 'vendor',
  '__pycache__', '.venv', 'venv', 'target', '.cache', '.turbo', 'out', '.openhands',
]);
const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.java',
  '.json', '.yaml', '.yml', '.toml', '.env', '.md', '.txt', '.sh', '.rs', '.php',
]);
const MODEL_PATTERN =
  /\b(gpt-[0-9][\w.\-]*|o[134](?:-(?:mini|pro|preview))?|claude-[\w.\-]+|gemini-[\w.\-]+|llama-[\w.\-]+|mistral-[\w.\-]+|text-embedding-[\w.\-]+)\b/g;

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = argv[i + 1];
  return next && !next.startsWith('--') ? next : true;
};

const root = resolve(String(flag('dir', '.') || '.'));
const asJson = Boolean(flag('json', false));
const warnDays = Number(flag('window', WARN_DAYS)) || WARN_DAYS;
const exclude = String(flag('exclude', '') || '').split(',').filter(Boolean);

function daysBetween(from, isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  if (!y || !m || !d) return null;
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  return Math.round((Date.UTC(y, m - 1, d) - start) / DAY_MS);
}

async function walk(dir, found, excluded) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && !entry.name.startsWith('.env')) continue;
    const path = join(dir, entry.name);
    if (excluded(path)) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(path, found, excluded);
    } else if (TEXT_EXT.has(extname(entry.name).toLowerCase()) || entry.name.startsWith('.env')) {
      found.push(path);
    }
  }
}

function lookup(id, models) {
  const exact = models.find((m) => m.id === id);
  if (exact) return exact;
  return models.filter((m) => id.startsWith(m.id)).sort((a, b) => b.id.length - a.id.length)[0] ?? null;
}

const excluded = (p) => p.endsWith('lifecycle.json') || exclude.some((e) => p.includes(e));

const target = await stat(root).catch(() => null);
if (!target || !target.isDirectory()) {
  console.error(`Not a directory: ${root}`);
  process.exit(2);
}

const files = [];
await walk(root, files, excluded);

const hits = new Map();
for (const file of files) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    continue;
  }
  if (text.length > MAX_FILE_BYTES) continue;
  const rel = file.startsWith(root) ? file.slice(root.length + 1) : file;
  text.split('\n').forEach((line, i) => {
    for (const match of line.matchAll(MODEL_PATTERN)) {
      const id = match[0].toLowerCase();
      const entry = hits.get(id) ?? { id, count: 0, files: new Map() };
      entry.count += 1;
      const f = entry.files.get(rel) ?? { count: 0, samples: [] };
      f.count += 1;
      if (f.samples.length < 2) f.samples.push(`${rel}:${i + 1}  ${line.trim().slice(0, 120)}`);
      entry.files.set(rel, f);
      hits.set(id, entry);
    }
  });
}

let lifecycle = { models: [] };
try {
  lifecycle = JSON.parse(await readFile(LIFECYCLE_PATH, 'utf8'));
} catch {
  // ship a report anyway; every model will read as "unknown"
}

const now = new Date();
const models = [...hits.values()]
  .map((entry) => {
    const known = lookup(entry.id, lifecycle.models ?? []);
    const daysLeft = known ? daysBetween(now, known.retiresOn) : null;
    const severity = !known ? 'unknown' : daysLeft < 0 ? 'retired' : daysLeft <= warnDays ? 'critical' : 'ok';
    const docLast = (p) => Number(p.endsWith('.md'));
    const fileList = [...entry.files.keys()].sort((a, b) => docLast(a) - docLast(b));
    return {
      id: entry.id,
      hits: entry.count,
      files: fileList,
      samples: fileList.flatMap((f) => entry.files.get(f).samples),
      provider: known?.provider ?? 'unknown',
      retiresOn: known?.retiresOn ?? null,
      replacement: known?.replacement ?? null,
      daysLeft,
      severity,
    };
  })
  .sort((a, b) => {
    const rank = { retired: 0, critical: 1, unknown: 2, ok: 3 };
    return rank[a.severity] - rank[b.severity] || b.hits - a.hits;
  });

const blocking = models.filter((m) => m.severity === 'retired' || m.severity === 'critical');
const today = now.toISOString().slice(0, 10);

if (asJson) {
  console.log(JSON.stringify({ root, scannedFiles: files.length, date: today, blocking: blocking.length, models }, null, 2));
  process.exit(0);
}

const out = [];
out.push(`# AI model exposure — ${basename(root)}`, '');
out.push(`Scanned ${files.length} files · ${models.length} model IDs · ${today} · read-only, nothing leaves this machine`, '');

out.push('## Finding', '');
if (!models.length) {
  out.push('No model identifiers found. Either the AI calls sit behind a gateway, or the model names live outside the scanned files.', '');
} else if (blocking.length) {
  const worst = blocking[0];
  const when =
    worst.severity === 'retired'
      ? `was retired on ${worst.retiresOn}, ${Math.abs(worst.daysLeft)} days ago`
      : `retires on ${worst.retiresOn}, ${worst.daysLeft} days from today`;
  out.push(
    `**${blocking.length} of ${models.length} pinned models are inside their retirement window.** The earliest, \`${worst.id}\`, ${when}. Retired model IDs are not redirected: requests to them fail.`,
    ''
  );
} else {
  out.push(`**None of the ${models.length} pinned models are inside the ${warnDays}-day retirement window.**`, '');
}

if (models.length) {
  out.push('## Exposure', '');
  out.push('| Model | Provider | Retires | Days left | Status | Suggested replacement |');
  out.push('| --- | --- | --- | --- | --- | --- |');
  for (const m of models) {
    const status =
      m.severity === 'retired' ? '⛔ retired' : m.severity === 'critical' ? '🔴 critical' : m.severity === 'ok' ? '✅ ok' : '❔ unknown';
    const days = m.daysLeft === null ? '—' : m.daysLeft < 0 ? `${Math.abs(m.daysLeft)}d ago` : `${m.daysLeft}d`;
    out.push(`| \`${m.id}\` | ${m.provider} | ${m.retiresOn ?? 'unknown'} | ${days} | ${status} | ${m.replacement ?? '—'} |`);
  }
  out.push('');

  const shown = models.filter((m) => m.severity !== 'ok').slice(0, 5);
  if (shown.length) {
    out.push('## Where they appear', '');
    for (const m of shown) {
      out.push(`**\`${m.id}\`** — ${m.hits} reference(s) in ${m.files.length} file(s)`, '');
      for (const s of m.samples.slice(0, 3)) out.push(`- \`${s}\``);
      out.push('');
    }
  }
}

out.push('---', '');
out.push('Retirement dates are a point-in-time snapshot of published provider deprecation pages and change without notice. A diagnostic, not legal or compliance advice.');
console.log(out.join('\n'));
