const MARKER = '<!-- ai-release-gate -->';

async function api(token, path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'ai-release-gate',
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json();
}

export async function upsertComment({ token, repo, issueNumber, body }) {
  let existing = null;
  for (let page = 1; page <= 3 && !existing; page++) {
    const comments = await api(token, `/repos/${repo}/issues/${issueNumber}/comments?per_page=100&page=${page}`);
    existing = comments.find((c) => c.body?.includes(MARKER)) ?? null;
    if (comments.length < 100) break;
  }
  if (existing) {
    await api(token, `/repos/${repo}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    });
    return { updated: true, id: existing.id };
  }
  const created = await api(token, `/repos/${repo}/issues/${issueNumber}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
  return { updated: false, id: created.id };
}
