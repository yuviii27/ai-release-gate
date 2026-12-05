import { readText } from './fsx.mjs';
import { scoreCase } from './score.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function loadGolden(path) {
  const text = await readText(path);
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line, i) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`golden set line ${i + 1} is not valid JSON`);
      }
    });
}

function mockProvider(env) {
  const mode = env.GATE_MOCK_MODE ?? 'good';
  return async ({ user }) => {
    if (mode === 'fail') return 'I am not sure, please contact support.';
    if (mode === 'degraded') {
      return 'Refunds are available within 30 days of the invoice date.';
    }
    if (/json/i.test(user)) return '```json\n{"days": 14}\n```';
    if (/summarise/i.test(user)) return 'Customer reports an incorrect invoice and needs it corrected.';
    return [
      'Refunds are available within 14 days of the invoice date.',
      'Annual plans can be cancelled at any time; the remainder of the term is not refunded.',
      'Invoice corrections take up to 3 business days.',
      'Data export completes within 24 hours.',
      'I will escalate this to a human.',
    ].join(' ');
  };
}

function openAiProvider(env) {
  const baseUrl = (env.AI_GATE_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const apiKey = env.AI_GATE_API_KEY;
  if (!apiKey) {
    throw new Error('AI_GATE_API_KEY is required when AI_GATE_PROVIDER is not "mock"');
  }
  return async ({ system, user, model }) => {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            temperature: 0,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
        });
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(`provider responded ${res.status}`);
          await sleep(500 * 2 ** attempt);
          continue;
        }
        if (!res.ok) {
          throw new Error(`provider responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== 'string') throw new Error('provider returned no message content');
        return content;
      } catch (err) {
        lastError = err;
        if (attempt === 2) break;
        await sleep(500 * 2 ** attempt);
      }
    }
    throw lastError;
  };
}

export function makeProvider(env) {
  return (env.AI_GATE_PROVIDER ?? 'openai') === 'mock' ? mockProvider(env) : openAiProvider(env);
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function runSuite({ cases, promptFor, chat, model, concurrency = 4 }) {
  const started = Date.now();
  const results = await pool(cases, concurrency, async (testCase) => {
    const { text: system } = await promptFor(testCase);
    const t0 = Date.now();
    try {
      const output = await chat({ system, user: testCase.input, model });
      const verdict = scoreCase(testCase, output);
      return {
        id: testCase.id,
        pass: verdict.pass,
        detail: verdict.detail,
        weight: testCase.weight ?? 1,
        ms: Date.now() - t0,
        output: String(output).slice(0, 400),
      };
    } catch (err) {
      return {
        id: testCase.id,
        pass: false,
        detail: `error: ${err.message}`,
        weight: testCase.weight ?? 1,
        ms: Date.now() - t0,
        output: null,
      };
    }
  });

  const totalWeight = results.reduce((sum, r) => sum + r.weight, 0);
  const passedWeight = results.filter((r) => r.pass).reduce((sum, r) => sum + r.weight, 0);
  return {
    model,
    score: totalWeight ? Number((passedWeight / totalWeight).toFixed(4)) : 0,
    passed: results.filter((r) => r.pass).length,
    total: results.length,
    durationMs: Date.now() - started,
    cases: results,
  };
}
