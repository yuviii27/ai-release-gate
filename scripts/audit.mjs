#!/usr/bin/env node
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './lib/fsx.mjs';
import { scanRepo } from './lib/scan.mjs';

const DEFAULT_LIFECYCLE = fileURLToPath(new URL('../data/model-lifecycle.json', import.meta.url));

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const next = args[index + 1];
  return next && !next.startsWith('--') ? next : true;
};

const root = flag('dir', '.');
const lifecyclePath = flag('lifecycle', DEFAULT_LIFECYCLE);
const outDir = flag('out', 'audits');
const name = flag('name', null);
const preparedBy = flag('prepared-by', null);
const contact = flag('contact', null);
const toStdout = Boolean(flag('stdout', false));
const exclude = String(flag('exclude', '')).split(',').filter(Boolean);

const slug = (value) =>
  String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const lifecycle = await readJson(lifecyclePath).catch(() => ({ models: [] }));
const { filesScanned, models } = await scanRepo({ root, exclude: ['node_modules', ...exclude], lifecycle });
const blocking = models.filter((m) => m.severity === 'retired' || m.severity === 'critical');
const earliest = blocking
  .filter((m) => m.daysLeft !== null)
  .sort((a, b) => a.daysLeft - b.daysLeft)[0];

async function anyFile(dir, test) {
  try {
    const entries = await readdir(dir, { withFileTypes: true, recursive: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (await test(entry.name, join(entry.parentPath ?? dir, entry.name))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function fileMentions(path, pattern) {
  try {
    return pattern.test(await readFile(path, 'utf8'));
  } catch {
    return false;
  }
}

const readiness = [
  {
    label: 'Model inventory',
    found: await anyFile(root, (f) => /inventory.*\.json$/i.test(f)),
    detail: 'a file listing every pinned model ID, its owner and its retirement date',
  },
  {
    label: 'Golden set / evals',
    found: await anyFile(root, (f) => /\.jsonl$/i.test(f) || /eval/i.test(f)),
    detail: 'a repeatable test set that scores output quality',
  },
  {
    label: 'CI gate on AI changes',
    found: await anyFile(join(root, '.github', 'workflows'), async (f, path) =>
      (extname(f) === '.yml' || extname(f) === '.yaml') && fileMentions(path, /ai-release-gate|eval/i)
    ),
    detail: 'a check that blocks a prompt or model change when quality drops',
  },
  {
    label: 'Per-release audit record',
    found: await anyFile(root, (f) => /release-record/i.test(f)),
    detail: 'commit, model, prompt hashes, scores and decision, kept per release',
  },
];

const missing = readiness.filter((r) => !r.found);
const label = name ?? basename(root);
const today = new Date().toISOString().slice(0, 10);

function days(value) {
  if (value === null || value === undefined) return 'unknown';
  if (value < 0) return `${Math.abs(value)}d ago`;
  return `${value}d`;
}

function finding() {
  if (!models.length) return 'No model identifiers were found in the scanned source.';
  if (!blocking.length) {
    return `None of the ${models.length} pinned models found is inside its retirement window. The exposure here is documentation, not dates.`;
  }
  const when =
    earliest.daysLeft < 0
      ? `\`${earliest.id}\` was retired on ${earliest.retiresOn}, ${Math.abs(earliest.daysLeft)} days ago`
      : `\`${earliest.id}\` retires on ${earliest.retiresOn}, ${earliest.daysLeft} days from today`;
  return `**${blocking.length} of ${models.length} pinned models are inside their retirement window.** The earliest, ${when}. Retired model IDs are not redirected: requests to them fail.`;
}

const lines = [];
lines.push(`# AI model exposure audit — ${label}`);
lines.push('');
lines.push(
  `Prepared ${today} · Source: public repository only · ${filesScanned} files scanned · No access to your systems or data`
);
lines.push('');
lines.push('## Finding');
lines.push('');
lines.push(finding());
lines.push('');

if (models.length) {
  lines.push('## Exposure');
  lines.push('');
  lines.push('| Model | Provider | Retires | Days left | Status | Suggested replacement |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const m of models) {
    const status = m.severity === 'retired' ? '⛔ retired' : m.severity === 'critical' ? '🔴 critical' : m.severity === 'ok' ? '✅ ok' : '❔ unknown';
    lines.push(
      `| \`${m.id}\` | ${m.provider} | ${m.retiresOn ?? 'unknown'} | ${days(m.daysLeft)} | ${status} | ${
        m.replacement ?? '—'
      } |`
    );
  }
  lines.push('');
}

if (blocking.length) {
  lines.push('## Where they appear');
  lines.push('');
  for (const m of blocking) {
    lines.push(`**\`${m.id}\`** — ${m.count} reference${m.count === 1 ? '' : 's'} in ${m.files.length} file${m.files.length === 1 ? '' : 's'}`);
    lines.push('');
    for (const sample of m.samples.slice(0, 3)) lines.push(`- \`${sample}\``);
    lines.push('');
  }
  lines.push('## Why a model swap is not a config change');
  lines.push('');
  lines.push(
    '- A new generation changes output length, tool-call patterns and refusal thresholds. Behaviour drifts even when the prompt is identical.'
  );
  lines.push(
    '- Notice periods are short and shrinking: roughly 60 days from Anthropic, about six months from OpenAI, and 29 days for the Gemini 2.5 shutdown.'
  );
  lines.push(
    '- If you were relying on OpenAI Evals, it went read-only on 31 October 2026 and shut down on 30 November 2026, so the harness you would normally test against is gone.'
  );
  lines.push('');
}

lines.push('## Review readiness');
lines.push('');
lines.push('What an enterprise buyer asks for in the AI section of a security review:');
lines.push('');
lines.push('| Signal | Status | What it means |');
lines.push('| --- | --- | --- |');
for (const r of readiness) {
  lines.push(`| ${r.label} | ${r.found ? '✅ found' : '❌ not found'} | ${r.detail} |`);
}
lines.push('');

if (missing.length) {
  lines.push(`**${missing.length} of ${readiness.length} signals are missing.** These are the questions that stall a deal at procurement, because the honest answer is currently "we would have to check".`);
  lines.push('');
}

lines.push('## What I would put in place');
lines.push('');
lines.push('1. An inventory of every pinned model ID with an owner and a retirement date, kept in the repository.');
lines.push('2. A golden set of twenty cases drawn from real traffic, run on every pull request that touches a prompt or a model.');
lines.push('3. A CI gate that fails when a model enters its retirement window or quality regresses against a committed baseline.');
lines.push('4. A per-release record — commit, model, prompt hashes, scores, decision — that can be attached to a questionnaire.');
lines.push('');
lines.push('## Reference implementation');
lines.push('');
lines.push('An open-source GitHub Action that does all four: https://github.com/yuviii27/ai-release-gate');
lines.push('');
lines.push('---');
lines.push('');
const attribution = [preparedBy ? `Prepared by ${preparedBy}` : null, contact, today].filter(Boolean).join(' · ');
lines.push(attribution || `Generated ${today}`);
lines.push('');
lines.push('_Findings are derived from publicly available source. No proprietary code, data or infrastructure was accessed._');

const markdown = lines.join('\n') + '\n';

if (toStdout) {
  process.stdout.write(markdown);
} else {
  const file = join(outDir, `${slug(label)}-${today}.md`);
  await mkdir(outDir, { recursive: true });
  await writeFile(file, markdown);
  console.log(`Wrote ${file}`);
  console.log(
    `${models.length} model(s) found, ${blocking.length} inside the retirement window, ${missing.length} readiness gap(s).`
  );
}
