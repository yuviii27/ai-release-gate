const DAY_MS = 86_400_000;

export function daysBetween(from, to) {
  return Math.ceil((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

function lookup(id, models) {
  const exact = models.find((m) => m.id === id);
  if (exact) return exact;
  // Inventory often pins a dated snapshot of a catalogued family id.
  const prefixes = models
    .filter((m) => id.startsWith(m.id))
    .sort((a, b) => b.id.length - a.id.length);
  return prefixes[0] ?? null;
}

export function classifyModels(inventory, lifecycle, { now = new Date(), warnDays = 90 } = {}) {
  const models = lifecycle.models ?? [];
  return (inventory.models ?? []).map((entry) => {
    const known = lookup(entry.id, models);
    if (!known) {
      return {
        id: entry.id,
        provider: entry.provider ?? 'unknown',
        alias: entry.alias ?? null,
        retiresOn: null,
        daysLeft: null,
        severity: 'unknown',
        replacement: null,
      };
    }
    const daysLeft = daysBetween(now, known.retiresOn);
    const severity = daysLeft < 0 ? 'retired' : daysLeft <= warnDays ? 'critical' : 'ok';
    return {
      id: entry.id,
      provider: entry.provider ?? known.provider,
      alias: entry.alias ?? null,
      retiresOn: known.retiresOn,
      daysLeft,
      severity,
      replacement: known.replacement ?? null,
      noticeDays: known.noticeDays ?? null,
    };
  });
}

export function summarizeEol(rows) {
  const count = (s) => rows.filter((r) => r.severity === s).length;
  return {
    total: rows.length,
    retired: count('retired'),
    critical: count('critical'),
    unknown: count('unknown'),
    ok: count('ok'),
    blocking: count('retired') + count('critical') > 0,
  };
}
