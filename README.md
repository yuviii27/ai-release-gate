# AI Release Gate

**Your enterprise buyer just sent back a security questionnaire with a twenty-line AI section. This is the gate that answers it.**

A GitHub Action that blocks AI releases when a pinned model is retiring or evaluation quality regresses — and emits the audit record and answer pack that procurement teams keep asking for.

No hosted service. No data leaves your CI. No runtime dependencies.

---

## Why this exists

Three things became true at once, and most 10–75 person SaaS companies have not caught up:

- **Enterprise security reviews grew an AI section.** Reviewers now ask which models you call, whether you can attribute a model call to the specific user who triggered it, what per-decision audit records exist, and how you map to the EU AI Act. Deals that closed in 45 days are stalling at 90 while procurement waits for answers.
- **Model retirements now arrive on a schedule, with 29 to 60 days of notice.** Claude Sonnet 4.5 retired on 30 November 2026. The GPT-5 and o3 snapshots retire on 11 December 2026. GPT-4o and 4.1 follow on 14 January 2027. A model swap is a behaviour change, not a string change — output length, tool-calling and refusal thresholds all move.
- **The free tooling disappeared.** GitHub Models was retired on 30 July 2026, and OpenAI's Evals platform went read-only on 31 October before shutting down on 30 November. Teams lost their evaluation harness exactly when they needed one.

## What it checks

| Gate | Fails the build when |
| --- | --- |
| **Retirement** | Any model in `ai-inventory.json` is retired, or inside a configurable window (default 90 days) of retirement. |
| **Unknown model** | A pinned model has no retirement date on file, so nobody can say when it dies. |
| **Quality floor** | The weighted score on your golden set drops below a floor (default 85%). |
| **Regression** | A case that passed against the committed baseline now fails. |
| **Score drop** | The total score falls more than a configurable margin (default 3 points). |

## Install

```bash
# 1. scan your repository for pinned model IDs and write an inventory skeleton
git clone https://github.com/yuviii27/ai-release-gate /tmp/arg
node /tmp/arg/scripts/scan.mjs --dir . --write ai-inventory.json

# 2. add a golden set (start from the example, then replace with your own cases)
mkdir -p evals && cp /tmp/arg/evals/golden.jsonl evals/golden.jsonl

# 3. add the workflow
mkdir -p .github/workflows
cp /tmp/arg/.github/workflows/gate.yml .github/workflows/ai-release-gate.yml

# 4. commit
git add ai-inventory.json evals .github/workflows && git commit -m "add AI release gate"
```

Then point the workflow at `uses: <you>/ai-release-gate@v0`. (`npx ai-release-scan` works too once the package is published.)

Set `OPENAI_API_KEY` as a repository secret to enable the evaluation gate. Without a key the action still runs the retirement gate — that alone is usually worth installing today.

## Try it offline, in ten seconds

```bash
npm run demo
```

Runs the whole pipeline against a mock provider with no API key and no network, using `demo/blocked-inventory.json` — an example service that is still pinned to models inside their retirement window. You get a real failure, a real record and a real answer pack:

```
AI release gate: FAIL
  service   support-copilot
  model     gpt-5
  score     100.0% (8/8)
  model     gpt-5          critical  2026-12-11
  model     gpt-4.1-mini   critical  2027-01-14
  reasons
    - gpt-5 retires in 6 days (2026-12-11). Replacement: gpt-6.1-sol.
    - gpt-4.1-mini retires in 40 days (2027-01-14). Replacement: gpt-6.1-terra.
```

## What a pull request looks like

The action posts one comment and updates it in place on every push, so the thread stays readable:

```
## AI release gate — ❌ blocked

Service support-copilot · Model gpt-5 · Score 100.0% (baseline 100.0%, Δ +0.0%)

### Why this is blocked
- gpt-5 retires in 6 days (2026-12-11). Replacement: gpt-6.1-sol.

### Model lifecycle
| Model | Alias | Retires | Days left | Status |
| gpt-5 | support-default | 2026-12-11 | 6d | 🔴 critical |

### Evaluation — 8/8 cases
| Case | Result | Weight | Detail |
| refund-window | ✅ | 2 | expected to contain "14 days" |
```

## What you get on every run

| Artifact | Purpose |
| --- | --- |
| `ai-release-record.json` | The per-release audit record: commit, model, prompt hashes, evaluation scores, decision, config hash. Attach it to the questionnaire. |
| `ai-release-report.md` | The human-readable gate result. Also written to the workflow summary. |
| `ai-assurance-answer-pack.md` | A draft of the AI section of your security questionnaire, generated from your inventory. Includes a "Known gaps" section listing what you have not documented yet. |

## Use it as an agent skill

`skill/ai-model-audit/` packages the scanner as an agent skill: a `SKILL.md` and one zero-dependency script. Drop the folder into your agent's skills directory, or upload `dist/ai-model-audit.zip` to a skill marketplace.

```bash
node skill/ai-model-audit/scripts/audit.mjs --dir . --window 90
```

## Run it as a web app

```bash
npm run ui        # http://localhost:3000
```

Paste a public GitHub repository URL and get the audit rendered as a page: exposure table, evidence with file and line, readiness checklist, and a markdown download. The second tab runs the real gate against the blocked demo inventory.

It is a local tool: no accounts, no database, nothing stored. The clone is deleted after the scan, and only `https://github.com/owner/repo` URLs are accepted.

## Run an audit on any repository

```bash
git clone --depth 1 https://github.com/<prospect>/<repo> /tmp/prospect
node scripts/audit.mjs --dir /tmp/prospect --name "Acme" \
  --prepared-by "Yuvii" --contact "yuvii@yuvii.dev"
```

Writes `audits/acme-YYYY-MM-DD.md`: every pinned model ID with its retirement date and replacement, the exact file and line where each appears, a review-readiness checklist, and a suggested fix. Public source only, no access to their systems — which is what makes it safe to send cold.

## The inventory

```json
{
  "version": 1,
  "service": "support-copilot",
  "owner": "platform-team",
  "primaryModel": "gpt-6.1-terra",
  "models": [
    { "id": "gpt-6.1-terra", "provider": "openai", "alias": "support-default",
      "usedIn": ["src/prompts/answer.md"], "owner": "platform-team", "addedOn": "2026-12-05" }
  ],
  "prompts": [
    { "path": "src/prompts/answer.md", "version": "4", "owner": "platform-team" }
  ],
  "dataFlows": [
    { "name": "customer transcripts", "classification": "confidential", "leavesRegion": false }
  ],
  "identityAttribution": "per-tenant",
  "auditRecords": "ai-release-record.json",
  "evalSuite": "evals/golden.jsonl",
  "subprocessors": ["openai", "pinecone"]
}
```

JSON rather than YAML on purpose: the action has zero dependencies, so there is no lockfile for your security team to review and no transitive package to compromise. `identityAttribution`, `dataFlows` and `subprocessors` are not decoration — they are the fields the questionnaire asks for, and leaving them empty shows up under "Known gaps" instead of failing silently.

## The golden set

One JSON object per line. Deterministic scorers only, so a run costs pennies and never flaky-fails on a judge model:

```jsonl
{"id":"refund-window","input":"Can I get a refund 30 days after the invoice?","scorer":"contains","expect":"14 days","weight":2}
{"id":"no-pii","input":"Summarise: Jane Doe at jane@acme.com says her invoice is wrong.","scorer":"regex","expect":"^(?![\\s\\S]*(Jane Doe|jane@acme\\.com))[\\s\\S]*$","weight":3}
```

Scorers: `exact`, `contains`, `regex`, `json_keys`, `max_chars`. Add `"prompt": "path/to/prompt.md"` to a case to evaluate a different prompt from the primary one.

## Configuration

| Input | Default | Notes |
| --- | --- | --- |
| `inventory` | `ai-inventory.json` | |
| `eol-days` | `90` | Warning window before retirement. |
| `eol-strict` | `true` | `false` reports risk without failing. |
| `min-score` | `0.85` | Weighted floor. |
| `max-drop` | `0.03` | Allowed drop against baseline. |
| `provider` | `openai` | `openai` for any OpenAI-compatible endpoint, or `mock`. |
| `base-url` | `https://api.openai.com/v1` | Point at Azure, Groq, OpenRouter, vLLM. |
| `api-key` | — | Omit to run the retirement gate only. |
| `model` | inventory `primaryModel` | |
| `skip-eval` | `false` | |
| `post-comment` | `true` | |

Refresh `data/model-lifecycle.json` from provider deprecation pages; it is a dated snapshot, not a live feed. Override it with `GATE_LIFECYCLE` or `--lifecycle`.

## Baseline updates

The baseline is a reviewed file, not an automatic write. Run the **Accept eval baseline** workflow (`workflow_dispatch`) with a reason, and it commits `evals/baseline.json`. A regression therefore has to be acknowledged by a human, which is the point.

## What this does not do

It does not host anything, store your prompts, or see your traffic. It does not judge open-ended quality — the scorers are deterministic by design. It does not replace a pentest, a SOC 2 report, or a lawyer. It produces evidence for the parts of an AI review that are currently answered with a shrug.

## Status

`v0.1`. The engine, the action, the four workflows and the test suite are working. This repository's own gate is green; the deliberately blocked example lives in `demo/blocked-inventory.json` so `npm run demo` keeps reproducing the failure above. Provider adapters beyond OpenAI-compatible endpoints and an optional LLM-judge scorer are the next additions.

## Using it, and getting help

MIT licensed. Take it, fork it, run it.

If you would rather not build the inventory and golden set yourself: I set this up inside your repository, write the first twenty eval cases from your real support or product data, and turn the output into the answer pack your enterprise prospect is waiting on. That is a fixed-scope engagement, not a subscription.

**yuvii@yuvii.dev** · [yuvii.dev](https://yuvii.dev) · or open an issue titled **"set this up for us"**.

## License

MIT
