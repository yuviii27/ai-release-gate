#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './lib/fsx.mjs';
import { buildAuditReport } from './lib/audit.mjs';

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

const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const lifecycle = await readJson(lifecyclePath).catch(() => ({ models: [] }));
const report = await buildAuditReport({ root, lifecycle, name, preparedBy, contact, exclude });

if (toStdout) {
  process.stdout.write(report.markdown);
} else {
  const file = join(outDir, `${slug(report.name)}-${report.today}.md`);
  await mkdir(outDir, { recursive: true });
  await writeFile(file, report.markdown);
  console.log(`Wrote ${file}`);
  console.log(
    `${report.summary.modelsFound} model(s) found, ${report.summary.blocking} inside the retirement window, ${report.summary.gaps} readiness gap(s).`
  );
}
