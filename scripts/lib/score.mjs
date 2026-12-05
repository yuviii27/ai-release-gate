function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function scoreCase(testCase, output) {
  const expect = testCase.expect ?? '';
  switch (testCase.scorer) {
    case 'exact':
      return {
        pass: normalize(output) === normalize(expect),
        detail: `expected exactly "${expect}"`,
      };
    case 'contains':
      return {
        pass: normalize(output).includes(normalize(expect)),
        detail: `expected to contain "${expect}"`,
      };
    case 'regex': {
      const re = new RegExp(expect, testCase.flags ?? 'i');
      return { pass: re.test(String(output ?? '')), detail: `expected to match /${expect}/` };
    }
    case 'json_keys': {
      const parsed = extractJson(String(output ?? ''));
      if (!parsed) return { pass: false, detail: 'output was not valid JSON' };
      const required = expect.split(',').map((k) => k.trim()).filter(Boolean);
      const missing = required.filter((k) => !(k in parsed));
      return {
        pass: missing.length === 0,
        detail: missing.length ? `missing keys: ${missing.join(', ')}` : 'all keys present',
      };
    }
    case 'max_chars':
      return {
        pass: String(output ?? '').length <= Number(expect),
        detail: `expected at most ${expect} characters`,
      };
    default:
      throw new Error(`unknown scorer "${testCase.scorer}" for case "${testCase.id}"`);
  }
}
