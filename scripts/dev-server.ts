import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BUILTIN_THEMES } from '@usagii/shared';
import {
  checkFeatureFile,
  checkPrimitiveFile,
  formatViolation,
  runUiTokenChecks,
} from './check-ui-tokens';

const REPO_ROOT = resolve(import.meta.dir, '..');
const PORT = Number(process.env.PORT ?? 3000);
const MAX_SNIPPET_BYTES = 65_536;

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderDashboardHtml(): string {
  const darkTheme = BUILTIN_THEMES['usagii-dark'];
  const violations = runUiTokenChecks(REPO_ROOT);
  const swatchHtml = Object.entries(darkTheme)
    .slice(0, 18)
    .map(
      ([token, value]) => `
      <div class="swatch">
        <span class="chip" style="background:${escapeHtml(value)}"></span>
        <div>
          <div class="token">${escapeHtml(token)}</div>
          <div class="val">${escapeHtml(value)}</div>
        </div>
      </div>`,
    )
    .join('');

  const statusText =
    violations.length === 0
      ? '0 violations — all scanned feature and primitive files comply.'
      : `${violations.length} violation(s) detected.`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Usagii — UI Token &amp; Primitive Governance</title>
  <style>
    :root {
      --bg-shell: ${darkTheme['--ura-bg-surface']};
      --bg-canvas: ${darkTheme['--ura-bg-canvas']};
      --bg-elevated: ${darkTheme['--ura-bg-elevated']};
      --border: ${darkTheme['--ura-border-subtle']};
      --fg: ${darkTheme['--ura-fg-primary']};
      --fg-muted: ${darkTheme['--ura-fg-muted']};
      --accent: ${darkTheme['--ura-accent-solid']};
      --accent-fg: ${darkTheme['--ura-accent-on-solid']};
      --ok-bg: ${darkTheme['--ura-status-success-bg']};
      --ok-fg: ${darkTheme['--ura-status-success-fg']};
      --err-bg: ${darkTheme['--ura-safety-error-bg']};
      --err-fg: ${darkTheme['--ura-safety-error-fg']};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: var(--bg-shell);
      color: var(--fg);
      padding: 24px;
    }
    .canvas {
      max-width: 1040px;
      margin: 0 auto;
      background: var(--bg-canvas);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 24px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    h1 { margin: 0; font-size: 20px; font-weight: 600; }
    .sub { color: var(--fg-muted); font-size: 13px; margin-top: 4px; }
    .nav { display: flex; gap: 8px; }
    .btn {
      appearance: none;
      border: 1px solid var(--border);
      border-radius: 9999px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      text-decoration: none;
      background: var(--bg-elevated);
      color: var(--fg);
    }
    .btn.primary {
      background: var(--accent);
      color: var(--accent-fg);
      border-color: transparent;
    }
    .banner {
      margin-top: 16px;
      padding: 12px 16px;
      border-radius: 12px;
      font-size: 13px;
      font-family: "JetBrains Mono", ui-monospace, monospace;
      background: ${violations.length === 0 ? 'var(--ok-bg)' : 'var(--err-bg)'};
      color: ${violations.length === 0 ? 'var(--ok-fg)' : 'var(--err-fg)'};
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
      gap: 10px;
      margin-top: 16px;
    }
    .swatch {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg-elevated);
    }
    .chip {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      border: 1px solid var(--border);
      flex-shrink: 0;
    }
    .token { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; }
    .val { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; color: var(--fg-muted); }
    .section { margin-top: 24px; }
    h2 { margin: 0 0 10px; font-size: 15px; font-weight: 600; }
    textarea {
      width: 100%;
      min-height: 110px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--bg-elevated);
      color: var(--fg);
      padding: 12px;
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
    }
    .controls { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
    select {
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--bg-elevated);
      color: var(--fg);
      padding: 7px 12px;
      font-size: 13px;
    }
    pre {
      margin-top: 12px;
      padding: 12px;
      border-radius: 12px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <main class="canvas">
    <header>
      <div>
        <h1>Usagii — UI Token &amp; Primitive Governance</h1>
        <div class="sub">Enforced via scripts/check-ui-tokens.ts, Biome noRestrictedImports, and bun run verify</div>
      </div>
      <div class="nav">
        <a class="btn" href="/kit">Component Kit Mock</a>
        <a class="btn primary" href="/api/check-ui-tokens">JSON Report</a>
      </div>
    </header>

    <div class="banner">${escapeHtml(statusText)}</div>

    <section class="section">
      <h2>Live Rule Checker</h2>
      <textarea id="snippet">&lt;div class="bg-[#11100e] p-[12px] transition-colors"&gt;
  &lt;button type="button"&gt;Raw button&lt;/button&gt;
&lt;/div&gt;</textarea>
      <div class="controls">
        <select id="kind">
          <option value="feature">Feature (.tsx under packages/ui/src/features/**)</option>
          <option value="primitive">Primitive (.tsx under packages/ui/src/primitives/**)</option>
        </select>
        <button class="btn primary" id="runBtn" type="button">Run Check</button>
      </div>
      <pre id="output">Click "Run Check" to test the snippet against check-ui-tokens.ts.</pre>
    </section>

    <section class="section">
      <h2>Warm Usagi Dark Tokens (--ura-*)</h2>
      <div class="grid">${swatchHtml}</div>
    </section>
  </main>

  <script>
    const runBtn = document.getElementById('runBtn');
    const snippet = document.getElementById('snippet');
    const kind = document.getElementById('kind');
    const output = document.getElementById('output');
    runBtn.addEventListener('click', async () => {
      output.textContent = 'Checking...';
      try {
        const res = await fetch('/api/check-snippet', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ kind: kind.value, content: snippet.value }),
        });
        const data = await res.json();
        output.textContent = data.ok
          ? 'PASS (exit 0) — zero violations.'
          : 'FAIL (exit 1)\\n' + data.lines.join('\\n');
      } catch (err) {
        output.textContent = 'Error: ' + String(err);
      }
    });
  </script>
</body>
</html>`;
}

export function startDevServer(port = PORT) {
  return Bun.serve({
    // Localhost only by default; set HOST=0.0.0.0 to expose the unauthenticated dashboard on the network.
    hostname: process.env.HOST ?? '127.0.0.1',
    port,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/health') {
        return Response.json({ status: 'ok' });
      }
      if (url.pathname === '/api/check-ui-tokens') {
        const violations = runUiTokenChecks(REPO_ROOT);
        return Response.json({
          ok: violations.length === 0,
          count: violations.length,
          violations,
        });
      }
      if (url.pathname === '/api/check-snippet' && req.method === 'POST') {
        const raw = await req.text();
        if (raw.length > MAX_SNIPPET_BYTES) {
          return Response.json({ ok: false, error: 'payload_too_large' }, { status: 413 });
        }
        let body: { kind?: string; content?: string };
        try {
          body = JSON.parse(raw) as { kind?: string; content?: string };
        } catch {
          return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
        }
        const content = typeof body.content === 'string' ? body.content : '';
        const violations =
          body.kind === 'primitive'
            ? checkPrimitiveFile('packages/ui/src/primitives/snippet.tsx', content)
            : checkFeatureFile('packages/ui/src/features/snippet.tsx', content);
        return Response.json({
          ok: violations.length === 0,
          count: violations.length,
          lines: violations.map(formatViolation),
          violations,
        });
      }
      if (url.pathname === '/kit') {
        const kitPath = join(REPO_ROOT, 'docs/design/mocks/ui-component-kit.html');
        if (!existsSync(kitPath)) {
          return new Response('UI kit mock is local-only (docs/design/mocks is not tracked)', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        const kitHtml = readFileSync(kitPath, 'utf8');
        return new Response(kitHtml, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(renderDashboardHtml(), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  });
}

if (import.meta.main) {
  const server = startDevServer();
  console.log(`Usagii governance dev server listening on http://localhost:${server.port}`);
}
