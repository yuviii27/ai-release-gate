#!/usr/bin/env node
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, readText, writeJson, writeText, sha256, exists } from './lib/fsx.mjs';
import { classifyModels, summarizeEol } from './lib/eol.mjs';
import { loadGolden, makeProvider, runSuite } from './lib/eval.mjs';
import { compareBaseline, toBaseline } from './lib/baseline.mjs';
import { buildRecord } from './lib/record.mjs';
import { renderMarkdown, renderAnswerPack } from './lib/report.mjs';
import { upsertComment } from './lib/github.mjs';

const DEFAULT_LIFECYCLE = fileURLToPath(new URL('../data/model-lifecycle.json', import.meta.url));
const env = process.env;
const bool = (value, fallback) => (value === undefined || value === '' ? fallback : value === 'true');
const num = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));

const config = {
  inventory: env.GATE_INVENTORY ?? 'ai-inventory.json',
  lifecycle: env.GATE_LIFECYCLE ?? DEFAULT_LIFECYCLE,
  eolDays: num(env.GATE_EOL_DAYS, 90),
  eolStrict: bool(env.GATE_EOL_STRICT, true),
  minScore: num(env.GATE_MIN_SCORE, 0.85),
  maxDrop: num(env.GATE_MAX_DROP, 0.03),
  skipEval: bool(env.GATE_SKIP_EVAL, false),
  writeBaseline: bool(env.GATE_WRITE_BASELINE, false),
  outDir: env.GATE_OUT_DIR ?? '.',
  baselinePath: env.GATE_BASELINE ?? 'evals/baseline.json',
};

async function setOutput(key, value) {
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

async function pullRequestNumber() {
  if (env.GATE_PR_NUMBER) return Number(env.GATE_PR_NUMBER);
  if (!env.GITHUB_EVENT_PATH) return null;
  try {
    const event = JSON.parse(await readText(env.GITHUB_EVENT_PATH));
    return event.pull_request?.number ?? event.issue?.number ?? null;
  } catch {
    return null;
  }
}

async function collectPromptHashes(inventory) {
  const rows = [];
  for (const prompt of inventory.prompts ?? []) {
    const text = await readText(prompt.path);
    rows.push({ path: prompt.path, version: prompt.version ?? 'unversioned', sha256: sha256(text) });
  }
  return rows;
}

async function main() {
  const inventory = await readJson(config.inventory);
  const lifecycle = await readJson(config.lifecycle);

  const eol = classifyModels(inventory, lifecycle, { warnDays: config.eolDays });
  const eolSummary = summarizeEol(eol);
  const reasons = [];
  for (const row of eol) {
    if (row.severity === 'retired') {
      reasons.push(`\`${row.id}\` was retired on ${row.retiresOn}. Requests to it fail.`);
    } else if (row.severity === 'critical') {
      const days = `${row.daysLeft} day${row.daysLeft === 1 ? '' : 's'}`;
      const replacement = row.replacement ? ` Replacement: \`${row.replacement}\`.` : '';
      reasons.push(`\`${row.id}\` retires in ${days} (${row.retiresOn}).${replacement}`);
    } else if (row.severity === 'unknown') {
      reasons.push(`\`${row.id}\` has no known retirement date — add it to the lifecycle table.`);
    }
  }
  const eolBlocking = eolSummary.blocking || eolSummary.unknown > 0;

  let evalResult = null;
  let baselineComparison = { hasBaseline: false, delta: null, drop: null, regressions: [], failed: false };
  let evalSkippedReason = null;

  const providerName = env.AI_GATE_PROVIDER || 'openai';
  const canRunEval = !config.skipEval && (providerName === 'mock' || Boolean(env.AI_GATE_API_KEY));
  if (!config.skipEval && !canRunEval) evalSkippedReason = 'AI_GATE_API_KEY is not set';

  if (canRunEval) {
    const suitePath = inventory.evalSuite ?? 'evals/golden.jsonl';
    const cases = await loadGolden(suitePath);
    const cache = new Map();
    const promptFor = async (testCase) => {
      const path = testCase.prompt ?? inventory.prompts?.[0]?.path;
      if (!path) throw new Error('no prompt configured for evaluation');
      if (!cache.has(path)) cache.set(path, await readText(path));
      return { path, text: cache.get(path) };
    };
    const chat = makeProvider(env);
    const model = env.AI_GATE_MODEL || inventory.primaryModel || 'default';
    evalResult = await runSuite({ cases, chat, model, promptFor, concurrency: num(env.GATE_CONCURRENCY, 4) });

    const baseline = (await exists(config.baselinePath)) ? await readJson(config.baselinePath) : null;
    baselineComparison = compareBaseline(evalResult, baseline, { maxDrop: config.maxDrop });
    if (evalResult.score < config.minScore) {
      reasons.push(
        `Evaluation score ${(evalResult.score * 100).toFixed(1)}% is below the ${(config.minScore * 100).toFixed(1)}% floor.`
      );
    }
    if (baselineComparison.regressions.length) {
      reasons.push(
        `${baselineComparison.regressions.length} case(s) regressed against baseline: ${baselineComparison.regressions.join(', ')}.`
      );
    } else if (baselineComparison.hasBaseline && baselineComparison.drop > config.maxDrop) {
      reasons.push(
        `Score dropped ${(baselineComparison.drop * 100).toFixed(1)} points against baseline (max ${(config.maxDrop * 100).toFixed(1)}).`
      );
    }
  }

  const eolFailed = config.eolStrict && eolBlocking;
  const evalFailed = evalResult ? evalResult.score < config.minScore || baselineComparison.failed : false;
  const decision = eolFailed || evalFailed ? 'fail' : evalResult ? 'pass' : 'skipped';

  const promptHashes = await collectPromptHashes(inventory);
  const record = buildRecord({
    inventory,
    eol,
    evalResult,
    baselineComparison,
    promptHashes,
    decision,
    reasons,
    env,
  });

  const recordPath = join(config.outDir, inventory.auditRecords ?? 'ai-release-record.json');
  const reportPath = join(config.outDir, 'ai-release-report.md');
  const packPath = join(config.outDir, 'ai-assurance-answer-pack.md');
  await writeJson(recordPath, record);

  const markdown = renderMarkdown({
    ...record,
    eol,
    model: evalResult?.model ?? inventory.primaryModel ?? null,
    score: evalResult?.score ?? 0,
    evalResult,
    baseline: baselineComparison,
    recordPath,
    runUrl: record.source.runUrl,
  });
  await writeText(reportPath, markdown + '\n');
  await writeText(packPath, renderAnswerPack(inventory, record, config.inventory) + '\n');

  if (config.writeBaseline && evalResult) {
    await writeJson(config.baselinePath, toBaseline(evalResult));
  }

  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, markdown + '\n');
  await setOutput('decision', decision);
  await setOutput('score', evalResult ? evalResult.score.toFixed(4) : '');
  await setOutput('eol_blocking', String(eolBlocking));

  const pr = await pullRequestNumber();
  if (pr && bool(env.GATE_POST_COMMENT, true) && env.GITHUB_TOKEN && env.GITHUB_REPOSITORY) {
    try {
      const res = await upsertComment({
        token: env.GITHUB_TOKEN,
        repo: env.GITHUB_REPOSITORY,
        issueNumber: pr,
        body: markdown,
      });
      console.log(`PR comment ${res.updated ? 'updated' : 'created'}.`);
    } catch (err) {
      console.warn(`Could not post PR comment: ${err.message}`);
    }
  }

  console.log(`\nAI release gate: ${decision.toUpperCase()}`);
  console.log(`  service   ${inventory.service ?? 'unnamed'}`);
  console.log(`  model     ${evalResult?.model ?? inventory.primaryModel ?? 'n/a'}`);
  if (evalResult) {
    console.log(`  score     ${(evalResult.score * 100).toFixed(1)}% (${evalResult.passed}/${evalResult.total})`);
  } else {
    console.log(`  score     not run${evalSkippedReason ? ` — ${evalSkippedReason}` : ''}`);
  }
  for (const row of eol) {
    console.log(`  model     ${row.id.padEnd(28)} ${row.severity.padEnd(9)} ${row.retiresOn ?? 'unknown'}`);
  }
  if (reasons.length) {
    console.log('  reasons');
    for (const reason of reasons) console.log(`    - ${reason.replace(/`/g, '')}`);
  }
  console.log(`  record    ${recordPath}`);
  console.log(`  report    ${reportPath}`);
  console.log(`  pack      ${packPath}`);

  process.exit(decision === 'fail' ? 1 : 0);
}

main().catch((err) => {
  console.error(`ai-release-gate failed to run: ${err.message}`);
  process.exit(2);
});
