export function compareBaseline(current, baseline, { maxDrop = 0.03 } = {}) {
  if (!baseline) {
    return { hasBaseline: false, delta: null, drop: null, regressions: [], failed: false };
  }
  const previous = new Map((baseline.cases ?? []).map((c) => [c.id, c.pass]));
  const regressions = current.cases
    .filter((c) => previous.get(c.id) === true && c.pass === false)
    .map((c) => c.id);
  const delta = Number((current.score - baseline.score).toFixed(4));
  const drop = Number((baseline.score - current.score).toFixed(4));
  return {
    hasBaseline: true,
    baselineScore: baseline.score,
    baselineModel: baseline.model ?? null,
    delta,
    drop,
    regressions,
    failed: drop > maxDrop || regressions.length > 0,
  };
}

export function toBaseline(result, { generatedAt = new Date().toISOString() } = {}) {
  return {
    model: result.model,
    score: result.score,
    passed: result.passed,
    total: result.total,
    generatedAt,
    cases: result.cases.map((c) => ({ id: c.id, pass: c.pass, weight: c.weight })),
  };
}
