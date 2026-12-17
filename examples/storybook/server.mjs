import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/**
 * Lightweight local Storybook-protocol fixture (`http://localhost:6006`).
 *
 * Serves standard Storybook 8 `/index.json`, `/iframe.html?id=...&viewMode=story&args=...`,
 * and `window.__STORYBOOK_PREVIEW__.storyStoreValue.fromId(id)` with zero extra dependencies
 * so you can test Weft's Storybook integration immediately (`pnpm storybook:example`) or swap
 * in any real React/Vue/Svelte Storybook on the same port.
 */

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const STORIES = {
  'components-button--primary': {
    id: 'components-button--primary',
    title: 'Components/Button',
    name: 'Primary',
    argTypes: {
      label: { control: 'text', description: 'Button text' },
      variant: { control: 'select', options: ['primary', 'secondary', 'danger', 'ghost'] },
      size: { control: 'select', options: ['sm', 'md', 'lg'] },
      disabled: { control: 'boolean' },
      onClick: { action: 'clicked' },
    },
    initialArgs: { label: 'Deploy release', variant: 'primary', size: 'md', disabled: false },
  },
  'components-button--danger': {
    id: 'components-button--danger',
    title: 'Components/Button',
    name: 'Danger',
    argTypes: {
      label: { control: 'text', description: 'Button text' },
      variant: { control: 'select', options: ['primary', 'secondary', 'danger', 'ghost'] },
      size: { control: 'select', options: ['sm', 'md', 'lg'] },
      disabled: { control: 'boolean' },
      onClick: { action: 'clicked' },
    },
    initialArgs: { label: 'Delete workspace', variant: 'danger', size: 'md', disabled: false },
  },
  'components-badge--status': {
    id: 'components-badge--status',
    title: 'Components/Badge',
    name: 'Status',
    argTypes: {
      label: { control: 'text' },
      tone: { control: 'select', options: ['indigo', 'emerald', 'amber', 'rose'] },
      dot: { control: 'boolean' },
    },
    initialArgs: { label: 'Production · Live', tone: 'emerald', dot: true },
  },
  'components-alert--banner': {
    id: 'components-alert--banner',
    title: 'Components/Alert',
    name: 'Banner',
    argTypes: {
      title: { control: 'text' },
      body: { control: 'text' },
      tone: { control: 'select', options: ['info', 'warning', 'success'] },
    },
    initialArgs: {
      title: 'Design system connected',
      body: 'Edits to props re-capture 1:1 snapshots automatically.',
      tone: 'info',
    },
  },
  'components-profilecard--default': {
    id: 'components-profilecard--default',
    title: 'Components/ProfileCard',
    name: 'Default',
    argTypes: {
      name: { control: 'text' },
      role: { control: 'text' },
      badge: { control: 'text' },
      accent: { control: 'color' },
      online: { control: 'boolean' },
    },
    initialArgs: {
      name: 'Elena Vance',
      role: 'Staff Design Engineer',
      badge: 'Design Systems',
      accent: '#6366f1',
      online: true,
    },
  },
  'components-card--default': {
    id: 'components-card--default',
    title: 'Components/Card',
    name: 'Default',
    argTypes: {
      heading: { control: 'text', description: 'Card title' },
      subtitle: { control: 'text', description: 'Optional subtitle' },
      elevated: { control: 'boolean' },
    },
    initialArgs: {
      heading: 'Workspace summary',
      subtitle: 'Drop Weft layers into the body or footer slots.',
      elevated: true,
    },
  },
};

function parseArgs(raw) {
  const out = {};
  if (!raw) return out;
  for (const pair of raw.split(';').filter(Boolean)) {
    const idx = pair.indexOf(':');
    if (idx <= 0) continue;
    const key = decodeURIComponent(pair.slice(0, idx));
    const val = pair.slice(idx + 1);
    if (val === '!true') out[key] = true;
    else if (val === '!false') out[key] = false;
    else if (val === '!null') out[key] = null;
    else if (/^-?\d+(?:\.\d+)?$/.test(val)) out[key] = Number(val);
    else out[key] = decodeURIComponent(val.replace(/\+/g, ' '));
  }
  return out;
}

function renderStoryHtml(story, args) {
  if (story.title === 'Components/Button') {
    const palette = {
      primary: { bg: '#4f46e5', hover: '#4338ca', fg: '#ffffff', border: '1px solid rgba(255,255,255,0.14)', shadow: '0 4px 14px rgba(79,70,229,0.35)' },
      secondary: { bg: '#1e293b', hover: '#334155', fg: '#f8fafc', border: '1px solid #334155', shadow: '0 2px 8px rgba(0,0,0,0.22)' },
      danger: { bg: '#dc2626', hover: '#b91c1c', fg: '#ffffff', border: '1px solid rgba(255,255,255,0.14)', shadow: '0 4px 14px rgba(220,38,38,0.35)' },
      ghost: { bg: 'transparent', hover: 'rgba(148,163,184,0.14)', fg: '#0f172a', border: '1px solid #cbd5e1', shadow: 'none' },
    };
    const p = palette[args.variant] ?? palette.primary;
    const pad = args.size === 'sm' ? '7px 12px' : args.size === 'lg' ? '13px 24px' : '10px 18px';
    const fs = args.size === 'sm' ? '12px' : args.size === 'lg' ? '15px' : '14px';
    return `<button type="button" class="sb-btn" ${args.disabled ? 'disabled' : ''} style="
      font: 600 ${fs}/1.2 Inter, ui-sans-serif, system-ui, sans-serif;
      padding: ${pad};
      border-radius: 10px;
      background: ${p.bg};
      color: ${p.fg};
      border: ${p.border};
      box-shadow: ${p.shadow};
      cursor: ${args.disabled ? 'not-allowed' : 'pointer'};
      opacity: ${args.disabled ? '0.45' : '1'};
      transition: transform 120ms ease, filter 120ms ease;
      display: inline-flex; align-items: center; gap: 8px;
    " onclick="this.dataset.clicks=(Number(this.dataset.clicks||0)+1);this.textContent='${esc(args.label)} ('+this.dataset.clicks+')'">${esc(args.label)}</button>`;
  }

  if (story.title === 'Components/Badge') {
    const tones = {
      indigo: { bg: 'rgba(99,102,241,0.14)', fg: '#4338ca', dot: '#6366f1', border: 'rgba(99,102,241,0.28)' },
      emerald: { bg: 'rgba(16,185,129,0.14)', fg: '#047857', dot: '#10b981', border: 'rgba(16,185,129,0.3)' },
      amber: { bg: 'rgba(245,158,11,0.15)', fg: '#b45309', dot: '#f59e0b', border: 'rgba(245,158,11,0.32)' },
      rose: { bg: 'rgba(244,63,94,0.14)', fg: '#be123c', dot: '#f43f5e', border: 'rgba(244,63,94,0.3)' },
    };
    const t = tones[args.tone] ?? tones.emerald;
    return `<span style="
      display: inline-flex; align-items: center; gap: 7px;
      padding: 5px 11px; border-radius: 999px;
      background: ${t.bg}; color: ${t.fg}; border: 1px solid ${t.border};
      font: 600 12px/1.2 Inter, ui-sans-serif, system-ui, sans-serif;
    ">${args.dot ? `<span style="width:7px;height:7px;border-radius:50%;background:${t.dot};display:inline-block"></span>` : ''}${esc(args.label)}</span>`;
  }

  if (story.title === 'Components/Alert') {
    const tones = {
      info: { bg: '#eff6ff', border: '#93c5fd', title: '#1e3a8a', body: '#1d4ed8' },
      warning: { bg: '#fffbeb', border: '#fcd34d', title: '#78350f', body: '#b45309' },
      success: { bg: '#ecfdf5', border: '#6ee7b7', title: '#065f46', body: '#047857' },
    };
    const t = tones[args.tone] ?? tones.info;
    return `<div role="alert" style="
      width: 340px; padding: 14px 16px; border-radius: 12px;
      background: ${t.bg}; border: 1px solid ${t.border};
      font-family: Inter, ui-sans-serif, system-ui, sans-serif;
      box-sizing: border-box;
    ">
      <div style="font-size:13px;font-weight:700;color:${t.title};margin-bottom:4px">${esc(args.title)}</div>
      <div style="font-size:12px;line-height:1.45;color:${t.body}">${esc(args.body)}</div>
    </div>`;
  }

  if (story.title === 'Components/Card') {
    return `<article style="
      width: 360px; border-radius: 16px;
      background: #ffffff; border: 1px solid #e2e8f0;
      box-shadow: ${args.elevated ? '0 10px 28px rgba(15, 23, 42, 0.08)' : 'none'};
      font-family: Inter, ui-sans-serif, system-ui, sans-serif;
      display: flex; flex-direction: column; overflow: hidden; box-sizing: border-box;
    ">
      <header style="padding: 16px 18px 12px; border-bottom: 1px solid #f1f5f9;">
        <div style="font-size:15px;font-weight:700;color:#0f172a;line-height:1.25">${esc(args.heading)}</div>
        ${args.subtitle ? `<div style="font-size:12px;color:#64748b;margin-top:4px;line-height:1.4">${esc(args.subtitle)}</div>` : ''}
      </header>
      <div data-weft-slot="children" style="padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; min-height: 48px;">
        <p style="margin:0;font-size:13px;color:#475569;line-height:1.5">Default card body content. Add Weft child layers to replace this slot.</p>
      </div>
      <footer data-weft-slot="footer" style="padding: 12px 18px; background: #f8fafc; border-top: 1px solid #f1f5f9; display: flex; align-items: center; justify-content: flex-end; gap: 8px;">
        <span style="font-size:12px;color:#64748b">Default footer</span>
      </footer>
    </article>`;
  }

  // Components/ProfileCard
  const accent = typeof args.accent === 'string' ? args.accent : '#6366f1';
  const initials = String(args.name ?? 'EV')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
  return `<div style="
    width: 300px; padding: 18px; border-radius: 16px;
    background: #ffffff; border: 1px solid #e2e8f0;
    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.08);
    font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    display: flex; align-items: center; gap: 14px; box-sizing: border-box;
  ">
    <div style="position:relative;flex:none;width:48px;height:48px;border-radius:12px;background:${esc(accent)};color:#fff;display:grid;place-items:center;font-weight:700;font-size:16px;">
      ${esc(initials)}
      ${args.online ? '<span style="position:absolute;right:-3px;bottom:-3px;width:12px;height:12px;border-radius:50%;background:#22c55e;border:2px solid #fff"></span>' : ''}
    </div>
    <div style="min-width:0;flex:1">
      <div style="font-size:15px;font-weight:700;color:#0f172a;line-height:1.25">${esc(args.name)}</div>
      <div style="font-size:12px;color:#64748b;margin-top:2px">${esc(args.role)}</div>
      <span style="display:inline-block;margin-top:8px;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:600;background:${esc(accent)}1f;color:${esc(accent)}">${esc(args.badge)}</span>
    </div>
  </div>`;
}

export async function startExampleStorybook(port = Number(process.env.PORT ?? 6006)) {
  const srv = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    res.setHeader('access-control-allow-origin', '*');

    if (u.pathname === '/index.json') {
      const entries = Object.fromEntries(
        Object.values(STORIES).map((s) => [s.id, { id: s.id, title: s.title, name: s.name, type: 'story' }]),
      );
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ v: 5, entries }));
    }

    if (u.pathname === '/iframe.html') {
      const id = u.searchParams.get('id') ?? 'components-button--primary';
      const story = STORIES[id] ?? STORIES['components-button--primary'];
      const args = { ...story.initialArgs, ...parseArgs(u.searchParams.get('args')) };
      const body = renderStoryHtml(story, args);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return void res.end(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: transparent; }
  .sb-btn:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
  .sb-btn:active:not(:disabled) { transform: translateY(0); }
</style>
</head>
<body>
<div id="storybook-root">${body}</div>
<script>
window.__STORYBOOK_PREVIEW__ = {
  storyStoreValue: {
    fromId: function (storyId) {
      var map = ${JSON.stringify(STORIES)};
      return map[storyId] || null;
    }
  }
};
</script>
</body>
</html>`);
    }

    res.writeHead(200, { 'content-type': 'text/plain' }).end('Weft Example Storybook running. Connect http://localhost:' + port + ' in Weft Components tab.');
  });

  await new Promise((resolve) => srv.listen(port, '127.0.0.1', resolve));
  const actualPort = srv.address().port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise((resolve) => srv.close(() => resolve())),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const sb = await startExampleStorybook();
  console.log(`Weft Example Storybook listening at ${sb.url}`);
  console.log(`  index: ${sb.url}/index.json`);
}
