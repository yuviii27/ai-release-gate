---
name: ai-model-audit
description: Scan a repository for pinned AI model IDs and report which are retired or approaching retirement, with file and line evidence. Use when asked to audit AI model exposure, check for deprecated or retiring models, prepare for an enterprise security review, or answer "which models do we run and when do they die".
---

# AI model audit

Find every AI model ID pinned in a codebase and report which ones are already retired or will retire soon. Read-only, offline, no API keys, no dependencies.

## When to use

- A user asks which AI models their repo uses, or when those models retire.
- A team is preparing for an enterprise security review that asks about model versions.
- A provider announced a deprecation and the user needs to know if they are affected.

## How to run

```bash
node scripts/audit.mjs --dir <path-to-repo>
```

Options:

| Flag | Meaning | Default |
| --- | --- | --- |
| `--dir <path>` | repository to scan | current directory |
| `--window <days>` | how far ahead counts as "critical" | 90 |
| `--exclude a,b` | skip paths containing these strings | none |
| `--json` | machine-readable output | markdown |

Scanning a large repository takes a few seconds. The script never writes to disk and never makes a network request.

## How to present the result

1. Lead with the **Finding** line, not the table. "3 of 12 pinned models retire within 90 days" is the answer; the table is the evidence.
2. Name the **earliest** model and its date.
3. If the user is preparing for a security review, add: retired model IDs are not redirected, so a request to them fails at runtime.
4. Offer the next step: replace the model, or add a check that fails the build before the retirement date arrives.

## What it cannot tell you

- Models called through a gateway, an alias, or a config service will not be found.
- An ID found in a test fixture or a documentation file is not a production pin. Check the file before reporting it as one.
- Retirement dates are a snapshot of published provider pages. They change without notice; re-run monthly.
- It reports model exposure only. It says nothing about evaluation quality, data handling or compliance.

## Reading the output

| Status | Meaning |
| --- | --- |
| ⛔ retired | the date has passed; calls to this ID fail |
| 🔴 critical | inside the warning window; migrate now |
| ✅ ok | outside the window |
| ❔ unknown | no published date on file; verify with the provider |

## Example

```
node scripts/audit.mjs --dir . --window 60
```

```
# AI model exposure — support-copilot

Scanned 412 files · 6 model IDs · 2026-12-05 · read-only, nothing leaves this machine

## Finding

**2 of 6 pinned models are inside their retirement window.** The earliest, `gpt-5`,
retires on 2026-12-11, 6 days from today.
```
