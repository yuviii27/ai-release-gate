#!/usr/bin/env node
import { createServer } from 'node:http';
import { readFile, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readJson } from './lib/fsx.mjs';
import { buildAuditReport } from './lib/audit.mjs';

const exec = promisify(execFile);
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGE = await readFile(new URL('./ui/index.html', import.meta.url), 'utf8');
const LIFECYCLE = await readJson(join(ROOT, 'data/model-lifecycle.json'));

const REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
let busy = false;

async function cloneRepo(url) {
  const match = REPO_RE.exec(url);
  if (!match) throw new Error('Only public https://github.com/owner/repo URLs are allowed');
  const dir = await mkdtemp(join(tmpdir(), 'arg-audit-'));
  try {
    await exec('git', ['clone', '--depth', '1', '--single-branch', '--quiet', url, dir], {
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return dir;
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw new Error(`Could not clone ${match[1]}/${match[2]} — it may be private or too large`);
  }
}

async function runGateDemo() {
  const out = await mkdtemp(join(tmpdir(), 'arg-gate-'));
  try {
    const { stdout } = await exec('node', ['scripts/gate.mjs'], {
      cwd: ROOT,
      env: { ...process.env, AI_GATE_PROVIDER: 'mock', GATE_INVENTORY: 'demo/blocked-inventory.json', GATE_OUT_DIR: out },
      timeout: 60_000,
    }).catch((err) => ({ stdout: `${err.stdout ?? ''}${err.stderr ?? ''}`, code: err.code }));
    const record = JSON.parse(await readFile(join(out, 'ai-release-record.json'), 'utf8'));
    return { stdout, record };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return send(res, 200, PAGE, 'text/html; charset=utf-8');
  }

  if (req.method === 'GET' && url.pathname === '/api/gate') {
    try {
      return send(res, 200, await runGateDemo());
    } catch (err) {
      return send(res, 500, { error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/audit') {
    const repo = (url.searchParams.get('repo') ?? '').trim();
    const name = (url.searchParams.get('name') ?? '').trim() || null;
    if (!repo) return send(res, 400, { error: 'repo parameter is required' });
    if (busy) return send(res, 429, { error: 'An audit is already running. Try again in a few seconds.' });

    busy = true;
    let dir = null;
    try {
      dir = await cloneRepo(repo);
      const report = await buildAuditReport({ root: dir, lifecycle: LIFECYCLE, name });
      return send(res, 200, {
        name: report.name,
        today: report.today,
        filesScanned: report.filesScanned,
        summary: report.summary,
        finding: report.finding,
        models: report.models,
        blocking: report.blocking,
        readiness: report.readiness,
        markdown: report.markdown,
      });
    } catch (err) {
      return send(res, 400, { error: err.message });
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
      busy = false;
    }
  }

  return send(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`AI release gate UI on http://${HOST}:${PORT}`);
  console.log('Audits clone public repositories into a temporary directory and delete it afterwards.');
});
