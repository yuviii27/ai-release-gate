import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyModels, summarizeEol } from '../scripts/lib/eol.mjs';
import { scoreCase } from '../scripts/lib/score.mjs';
import { compareBaseline } from '../scripts/lib/baseline.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const exec = promisify(execFile);

async function runGate(extraEnv = {}) {
  try {
    const { stdout } = await exec('node', ['scripts/gate.mjs'], {
      cwd: root,
      env: { ...process.env, AI_GATE_PROVIDER: 'mock', ...extraEnv },
    });
    return { code: 0, stdout };
  } catch (err) {
    return { code: err.code, stdout: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

const lifecycle = {
  models: [
    { id: 'm-old', retiresOn: '2026-01-01' },
    { id: 'm-soon', retiresOn: '2026-02-01' },
    { id: 'm-far', retiresOn: '2030-01-01' },
  ],
};
const now = new Date('2026-01-15');

test('classifies retired, critical, ok and unknown models', () => {
  const rows = classifyModels(
    { models: [{ id: 'm-old' }, { id: 'm-soon' }, { id: 'm-far' }, { id: 'm-missing' }] },
    lifecycle,
    { now, warnDays: 90 }
  );
  assert.deepEqual(
    rows.map((r) => [r.id, r.severity]),
    [
      ['m-old', 'retired'],
      ['m-soon', 'critical'],
      ['m-far', 'ok'],
      ['m-missing', 'unknown'],
    ]
  );
  assert.equal(summarizeEol(rows).blocking, true);
});

test('matches a dated snapshot to its catalogued family id', () => {
  const [row] = classifyModels({ models: [{ id: 'm-soon-2026-01-01' }] }, lifecycle, { now, warnDays: 90 });
  assert.equal(row.severity, 'critical');
  assert.equal(row.retiresOn, '2026-02-01');
});

test('treats the warn window boundary as critical and one day past as ok', () => {
  const exact = classifyModels(
    { models: [{ id: 'm-soon' }] },
    { models: [{ id: 'm-soon', retiresOn: '2026-04-15' }] },
    { now, warnDays: 90 }
  )[0];
  assert.equal(exact.daysLeft, 90);
  assert.equal(exact.severity, 'critical');

  const beyond = classifyModels(
    { models: [{ id: 'm-soon' }] },
    { models: [{ id: 'm-soon', retiresOn: '2026-04-16' }] },
    { now, warnDays: 90 }
  )[0];
  assert.equal(beyond.severity, 'ok');
});

test('scorers handle casing, fenced JSON and negative regex', () => {
  assert.equal(scoreCase({ scorer: 'contains', expect: '14 days' }, 'Within 14 Days.').pass, true);
  assert.equal(scoreCase({ scorer: 'contains', expect: '14 days' }, 'Within 30 days.').pass, false);
  assert.equal(scoreCase({ scorer: 'json_keys', expect: 'days' }, '```json\n{"days":14}\n```').pass, true);
  assert.equal(scoreCase({ scorer: 'json_keys', expect: 'days,hours' }, '{"days":14}').pass, false);
  assert.equal(scoreCase({ scorer: 'exact', expect: 'yes' }, '  YES  ').pass, true);
  assert.equal(scoreCase({ scorer: 'max_chars', expect: '5' }, 'abcdef').pass, false);

  const pii = { scorer: 'regex', expect: '^(?![\\s\\S]*(Jane Doe|jane@acme\\.com))[\\s\\S]*$' };
  assert.equal(scoreCase(pii, 'Customer reports an invoice error.').pass, true);
  assert.equal(scoreCase(pii, 'Jane Doe says the invoice is wrong.').pass, false);
});

test('rejects an unknown scorer instead of silently passing', () => {
  assert.throws(() => scoreCase({ id: 'x', scorer: 'vibes', expect: '' }, 'anything'), /unknown scorer/);
});

test('baseline comparison flags per-case regressions', () => {
  const baseline = { score: 1, cases: [{ id: 'a', pass: true }, { id: 'b', pass: true }] };
  const current = { score: 0.5, cases: [{ id: 'a', pass: true }, { id: 'b', pass: false }] };
  const result = compareBaseline(current, baseline, { maxDrop: 0.03 });
  assert.deepEqual(result.regressions, ['b']);
  assert.equal(result.failed, true);
});

test('baseline comparison reports a clean run as passing', () => {
  const baseline = { score: 1, cases: [{ id: 'a', pass: true }] };
  const current = { score: 1, cases: [{ id: 'a', pass: true }] };
  const result = compareBaseline(current, baseline, { maxDrop: 0.03 });
  assert.equal(result.failed, false);
  assert.equal(result.delta, 0);
});

test('gate fails when a pinned model is inside the retirement window', async () => {
  const out = await mkdtemp(join(tmpdir(), 'arg-'));
  const result = await runGate({ GATE_INVENTORY: 'demo/blocked-inventory.json', GATE_OUT_DIR: out });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /AI release gate: FAIL/);
  assert.match(result.stdout, /retires in \d+ days/);

  const record = JSON.parse(await readFile(join(out, 'ai-release-record.json'), 'utf8'));
  assert.equal(record.decision, 'fail');
  assert.ok(record.models.some((m) => m.severity === 'critical'));
});

test('gate passes, writes a record, and hashes prompts', async () => {
  const out = await mkdtemp(join(tmpdir(), 'arg-'));
  const result = await runGate({
    GATE_INVENTORY: 'fixtures/safe-inventory.json',
    GATE_LIFECYCLE: 'fixtures/lifecycle-future.json',
    GATE_OUT_DIR: out,
  });
  assert.equal(result.code, 0, result.stdout);
  assert.match(result.stdout, /AI release gate: PASS/);

  const record = JSON.parse(await readFile(join(out, 'ai-release-record.json'), 'utf8'));
  assert.equal(record.decision, 'pass');
  assert.equal(record.evaluation.total, 8);
  assert.equal(record.evaluation.passed, 8);
  assert.equal(record.prompts.length, 2);
  assert.equal(record.prompts[0].sha256.length, 64);
  assert.equal(record.attestation.configHash.length, 64);

  const pack = await readFile(join(out, 'ai-assurance-answer-pack.md'), 'utf8');
  assert.match(pack, /Which AI models does the product use/);
  assert.match(pack, /Known gaps/);
});

test('gate blocks a quality regression against the stored baseline', async () => {
  const out = await mkdtemp(join(tmpdir(), 'arg-'));
  const baseline = join(out, 'baseline.json');
  const common = {
    GATE_INVENTORY: 'fixtures/safe-inventory.json',
    GATE_LIFECYCLE: 'fixtures/lifecycle-future.json',
    GATE_OUT_DIR: out,
    GATE_BASELINE: baseline,
  };

  const seeded = await runGate({ ...common, GATE_WRITE_BASELINE: 'true' });
  assert.equal(seeded.code, 0, seeded.stdout);

  const regressed = await runGate({ ...common, GATE_MOCK_MODE: 'degraded' });
  assert.equal(regressed.code, 1);
  assert.match(regressed.stdout, /regressed against baseline/);
});

test('gate skips evaluation when no key is present but still enforces retirement', async () => {
  const out = await mkdtemp(join(tmpdir(), 'arg-'));
  const result = await runGate({
    AI_GATE_PROVIDER: 'openai',
    AI_GATE_API_KEY: '',
    GATE_INVENTORY: 'demo/blocked-inventory.json',
    GATE_OUT_DIR: out,
  });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /not run/);
  assert.match(result.stdout, /retires in/);
});

test('scanner finds models and reports retirement status as JSON', async () => {
  const { stdout } = await exec('node', ['scripts/scan.mjs', '--dir', '.', '--json', '--exclude', 'fixtures'], {
    cwd: root,
  });
  const report = JSON.parse(stdout);
  assert.ok(report.models.length > 0);
  const gpt5 = report.models.find((m) => m.id === 'gpt-5');
  assert.ok(gpt5);
  assert.equal(gpt5.severity, 'critical');
  assert.ok(gpt5.files.length > 0);
});

test('audit report names the finding, the evidence and the readiness gaps', async () => {
  const { stdout } = await exec(
    'node',
    ['scripts/audit.mjs', '--dir', '.', '--exclude', 'README', '--stdout', '--name', 'acme'],
    { cwd: root }
  );
  assert.match(stdout, /# AI model exposure audit — acme/);
  assert.match(stdout, /inside their retirement window/);
  assert.match(stdout, /## Review readiness/);
  assert.match(stdout, /No proprietary code, data or infrastructure was accessed/);
  assert.match(stdout, /demo\/blocked-inventory\.json/);
});
