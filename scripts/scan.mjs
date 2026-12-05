#!/usr/bin/env node
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './lib/fsx.mjs';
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
const asJson = Boolean(flag('json', false));
const writePath = flag('write', null);
const failOnCritical = Boolean(flag('fail-on-critical', false));
const lifecyclePath = flag('lifecycle', DEFAULT_LIFECYCLE);
const exclude = String(flag('exclude', '')).split(',').filter(Boolean);

const lifecycle = await readJson(lifecyclePath).catch(() => ({ models: [] }));
const { filesScanned, models } = await scanRepo({ root, exclude, lifecycle });
const blocking = models.filter((m) => m.severity === 'retired' || m.severity === 'critical');

if (asJson) {
  console.log(JSON.stringify({ root, scannedFiles: filesScanned, models }, null, 2));
} else {
  console.log(`\nScanned ${filesScanned} files under ${root}\n`);
  if (!models.length) {
    console.log('No model identifiers found.');
  } else {
    const pad = Math.max(...models.map((m) => m.id.length), 5);
    console.log(`${'MODEL'.padEnd(pad)}  HITS  FILES  RETIRES      STATUS`);
    for (const m of models) {
      const status =
        m.severity === 'unknown'
          ? '❔ no retirement date on file'
          : m.severity === 'retired'
            ? `⛔ retired ${Math.abs(m.daysLeft)}d ago`
            : m.severity === 'critical'
              ? `🔴 ${m.daysLeft}d left`
              : `✅ ${m.daysLeft}d left`;
      console.log(
        `${m.id.padEnd(pad)}  ${String(m.count).padStart(4)}  ${String(m.files.length).padStart(5)}  ${(
          m.retiresOn ?? 'unknown'
        ).padEnd(11)}  ${status}`
      );
    }
    console.log('');
    if (blocking.length) {
      console.log(`${blocking.length} model(s) need action within 90 days.`);
      for (const m of blocking) if (m.replacement) console.log(`  ${m.id} → ${m.replacement}`);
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
    primaryModel: models[0]?.id ?? null,
    models: models.map((m) => ({
      id: m.id,
      provider: m.provider,
      alias: null,
      usedIn: m.files.slice(0, 10),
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
