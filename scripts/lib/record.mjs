import { sha256 } from './fsx.mjs';

export function buildRecord({
  inventory,
  eol,
  evalResult,
  baselineComparison,
  promptHashes,
  decision,
  reasons,
  env = {},
  generatedAt = new Date().toISOString(),
}) {
  return {
    schemaVersion: 1,
    generatedAt,
    service: inventory.service ?? null,
    owner: inventory.owner ?? null,
    source: {
      repository: env.GITHUB_REPOSITORY ?? null,
      commit: env.GITHUB_SHA ?? null,
      ref: env.GITHUB_REF_NAME ?? null,
      runUrl: env.GITHUB_RUN_ID
        ? `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : null,
    },
    decision,
    reasons,
    models: eol.map(({ id, provider, alias, retiresOn, daysLeft, severity, replacement }) => ({
      id,
      provider,
      alias,
      retiresOn,
      daysLeft,
      severity,
      replacement,
    })),
    prompts: promptHashes,
    evaluation: evalResult
      ? {
          model: evalResult.model,
          score: evalResult.score,
          passed: evalResult.passed,
          total: evalResult.total,
          durationMs: evalResult.durationMs,
          cases: evalResult.cases.map(({ id, pass, weight, detail }) => ({ id, pass, weight, detail })),
        }
      : null,
    baseline: baselineComparison,
    attestation: {
      statement: 'Evaluation run and model lifecycle check performed by ai-release-gate at the commit above.',
      configHash: sha256(JSON.stringify(inventory)),
    },
  };
}
