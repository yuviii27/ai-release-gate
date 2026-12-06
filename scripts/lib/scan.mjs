import { readdir, readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { daysBetween } from './eol.mjs';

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

const MAX_FILE_BYTES = 512_000;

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

function lookupLifecycle(id, models) {
  const exact = models.find((m) => m.id === id);
  if (exact) return exact;
  const prefixes = models.filter((m) => id.startsWith(m.id)).sort((a, b) => b.id.length - a.id.length);
  return prefixes[0] ?? null;
}

export async function scanRepo({ root = '.', exclude = [], lifecycle = { models: [] }, now = new Date() } = {}) {
  const excluded = (path) => path.endsWith('model-lifecycle.json') || exclude.some((e) => path.includes(e));
  const rootPrefix = root.replace(/\/+$/, '');
  const relative = (path) => {
    const clean = path.replace(/^\.\//, '');
    return rootPrefix && clean.startsWith(`${rootPrefix}/`) ? clean.slice(rootPrefix.length + 1) : clean;
  };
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
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const match of line.matchAll(MODEL_PATTERN)) {
        const id = match[0].toLowerCase();
        const entry = hits.get(id) ?? { id, count: 0, files: new Map() };
        entry.count += 1;
        const rel = relative(file);
        const fileEntry = entry.files.get(rel) ?? { count: 0, samples: [] };
        fileEntry.count += 1;
        if (fileEntry.samples.length < 2) {
          fileEntry.samples.push(`${rel}:${i + 1}  ${line.trim().slice(0, 120)}`);
        }
        entry.files.set(rel, fileEntry);
        hits.set(id, entry);
      }
    });
  }

  const models = [...hits.values()]
    .map((entry) => {
      const known = lookupLifecycle(entry.id, lifecycle.models ?? []);
      const daysLeft = known ? daysBetween(now, known.retiresOn) : null;
      const severity = !known ? 'unknown' : daysLeft < 0 ? 'retired' : daysLeft <= 90 ? 'critical' : 'ok';
      const docFirst = (path) => Number(path.endsWith('.md'));
      return {
        id: entry.id,
        count: entry.count,
        files: [...entry.files.keys()].sort((a, b) => docFirst(a) - docFirst(b)),
        samples: [...entry.files.entries()]
          .sort(([a], [b]) => docFirst(a) - docFirst(b))
          .flatMap(([, f]) => f.samples),
        provider: known?.provider ?? 'unknown',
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

  return { root, filesScanned: files.length, models };
}
