const MARKER = '<!-- ai-release-gate -->';

const ICON = { retired: '⛔', critical: '🔴', ok: '✅', unknown: '❔' };
const VERDICT = { pass: '✅ passed', fail: '❌ blocked', skipped: '⚠️ partial (eval skipped)' };

function fmtDays(days) {
  if (days === null || days === undefined) return 'unknown';
  if (days < 0) return `retired ${Math.abs(days)}d ago`;
  if (days === 0) return 'today';
  return `${days}d`;
}

function pct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

export function renderMarkdown(r) {
  const lines = [];
  lines.push(MARKER);
  lines.push(`## AI release gate — ${VERDICT[r.decision]}`);
  lines.push('');
  lines.push(
    `**Service** \`${r.service ?? 'unnamed'}\` · **Model** \`${r.model ?? 'n/a'}\` · **Score** ${
      r.evalResult ? pct(r.score) : 'not run'
    }${r.baseline?.hasBaseline ? ` (baseline ${pct(r.baseline.baselineScore)}, Δ ${r.baseline.delta >= 0 ? '+' : ''}${pct(r.baseline.delta)})` : ''}`
  );
  lines.push('');

  if (r.reasons.length) {
    lines.push('### Why this is blocked');
    for (const reason of r.reasons) lines.push(`- ${reason}`);
    lines.push('');
  }

  if (r.eol.length) {
    lines.push('### Model lifecycle');
    lines.push('| Model | Alias | Retires | Days left | Status |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const row of r.eol) {
      lines.push(
        `| \`${row.id}\` | ${row.alias ?? '—'} | ${row.retiresOn ?? 'unknown'} | ${fmtDays(row.daysLeft)} | ${
          ICON[row.severity]
        } ${row.severity} |`
      );
    }
    lines.push('');
  }

  if (r.evalResult) {
    lines.push(`### Evaluation — ${r.evalResult.passed}/${r.evalResult.total} cases`);
    lines.push('| Case | Result | Weight | Detail |');
    lines.push('| --- | --- | --- | --- |');
    for (const c of r.evalResult.cases) {
      lines.push(`| \`${c.id}\` | ${c.pass ? '✅' : '❌'} | ${c.weight} | ${c.detail} |`);
    }
    lines.push('');
    if (r.baseline?.regressions?.length) {
      lines.push(`**Regressions:** ${r.baseline.regressions.map((id) => `\`${id}\``).join(', ')}`);
      lines.push('');
    }
  } else {
    lines.push('_Evaluation skipped — set `AI_GATE_API_KEY` to enable the eval gate._');
    lines.push('');
  }

  lines.push(
    `<sub>Record: \`${r.recordPath}\` · generated ${r.generatedAt}${r.runUrl ? ` · [run](${r.runUrl})` : ''}</sub>`
  );
  return lines.join('\n');
}

export function renderAnswerPack(inventory, record, inventoryPath = 'ai-inventory.json') {
  const l = [];
  l.push(`# AI assurance answer pack — ${inventory.service ?? 'service'}`);
  l.push('');
  l.push(`Generated from \`${inventoryPath}\` on ${record.generatedAt}. Attach to vendor security reviews.`);
  l.push('');
  l.push('## 1. Which AI models does the product use?');
  l.push('');
  l.push('| Model ID | Provider | Alias | Retires | Replacement |');
  l.push('| --- | --- | --- | --- | --- |');
  for (const m of record.models) {
    l.push(`| \`${m.id}\` | ${m.provider} | ${m.alias ?? '—'} | ${m.retiresOn ?? 'unknown'} | ${m.replacement ?? '—'} |`);
  }
  l.push('');
  l.push('## 2. Change control');
  l.push('');
  l.push(
    `Prompt and model changes are gated in CI. Each release emits a record (\`${
      inventory.auditRecords ?? 'ai-release-record.json'
    }\`) containing the commit, model, prompt hashes, evaluation scores and decision.`
  );
  l.push('');
  l.push('| Prompt | Version | SHA-256 |');
  l.push('| --- | --- | --- |');
  for (const p of record.prompts) l.push(`| \`${p.path}\` | ${p.version} | \`${p.sha256.slice(0, 16)}…\` |`);
  l.push('');
  l.push('## 3. Evaluation');
  l.push('');
  if (record.evaluation) {
    l.push(
      `A ${record.evaluation.total}-case golden set runs on every pull request. Last recorded score: ${(
        record.evaluation.score * 100
      ).toFixed(1)}% (${record.evaluation.passed}/${record.evaluation.total}). A regression fails the build.`
    );
  } else {
    l.push('_No evaluation run recorded yet._');
  }
  l.push('');
  l.push('## 4. Data flows');
  l.push('');
  l.push('| Flow | Classification | Leaves region |');
  l.push('| --- | --- | --- |');
  for (const d of inventory.dataFlows ?? []) {
    l.push(`| ${d.name} | ${d.classification} | ${d.leavesRegion ? 'yes' : 'no'} |`);
  }
  l.push('');
  l.push('## 5. Identity attribution and audit');
  l.push('');
  l.push(`- Model calls are attributed to the requesting tenant: **${inventory.identityAttribution ?? 'NOT DOCUMENTED'}**.`);
  l.push(`- Per-release audit record: **${inventory.auditRecords ?? 'NOT DOCUMENTED'}**.`);
  l.push('');
  l.push('## 6. Subprocessors');
  l.push('');
  l.push((inventory.subprocessors ?? []).map((s) => `- ${s}`).join('\n') || '_None documented._');
  l.push('');
  l.push('## 7. Known gaps');
  l.push('');
  const gaps = [];
  if (!inventory.identityAttribution) gaps.push('Identity attribution at the model call is not documented.');
  if (!inventory.auditRecords) gaps.push('No per-release audit record is produced.');
  if (!record.evaluation) gaps.push('No evaluation evidence recorded.');
  l.push(gaps.length ? gaps.map((g) => `- ${g}`).join('\n') : '- None detected by the gate.');
  l.push('');
  return l.join('\n');
}
