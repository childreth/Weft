import type { SceneNode } from './schema';

/**
 * Native behavior without scripts: an invoker (a button with `popovertarget`,
 * or `commandfor` plus `command`) opens or closes a popover or a dialog by its
 * `id` attribute. Exported pages run these natively; the canvas emulates them
 * inside the artboard while it's in interact mode (the browser's top layer
 * would escape the canvas).
 */
export const COMMANDS = ['show-modal', 'close', 'request-close', 'toggle-popover', 'show-popover', 'hide-popover'] as const;
export type Command = (typeof COMMANDS)[number];
export const POPOVER_TARGET_ACTIONS = ['toggle', 'show', 'hide'] as const;

const DIALOG_COMMANDS: ReadonlySet<string> = new Set(['show-modal', 'close', 'request-close']);

/** What an invoker does: its target's id, and the action (a command, or a popovertarget action as toggle-/show-/hide-popover). */
export function invokerAction(attributes: Readonly<Record<string, string>>): { target: string; action: Command } | null {
  if (attributes.commandfor) {
    const command = attributes.command as Command;
    return (COMMANDS as readonly string[]).includes(command) ? { target: attributes.commandfor, action: command } : null;
  }
  if (attributes.popovertarget) {
    const how = attributes.popovertargetaction ?? 'toggle';
    if (!(POPOVER_TARGET_ACTIONS as readonly string[]).includes(how)) return null;
    return { target: attributes.popovertarget, action: `${how}-popover` as Command };
  }
  return null;
}

/**
 * Invokers in one artboard that can't work: the id they name is missing, the
 * command is unknown, or it doesn't fit the target (a popover command on a
 * non-popover, a dialog command on something other than a dialog).
 */
export function invokerIssues(nodes: Iterable<SceneNode>): string[] {
  const list = [...nodes];
  const byId = new Map(list.flatMap((n) => (n.attributes.id ? [[n.attributes.id, n] as const] : [])));
  const issues: string[] = [];
  for (const node of list) {
    const { commandfor, command, popovertarget, popovertargetaction } = node.attributes;
    if (commandfor === undefined && popovertarget === undefined) continue;
    const who = `"${node.name}" (${node.tag})`;
    if (node.tag !== 'button') issues.push(`${who}: only a button can be an invoker (popovertarget/commandfor)`);
    if (commandfor !== undefined && !(COMMANDS as readonly string[]).includes(command ?? '')) {
      issues.push(`${who}: command "${command ?? ''}" isn't one of ${COMMANDS.join(', ')}`);
      continue;
    }
    if (commandfor === undefined && popovertargetaction !== undefined && !(POPOVER_TARGET_ACTIONS as readonly string[]).includes(popovertargetaction)) {
      issues.push(`${who}: popovertargetaction "${popovertargetaction}" isn't one of ${POPOVER_TARGET_ACTIONS.join(', ')}`);
      continue;
    }
    const { target, action } = invokerAction(node.attributes)!;
    const el = byId.get(target);
    if (!el) {
      issues.push(`${who} points at id "${target}", but no layer in this artboard has attributes.id "${target}"`);
      continue;
    }
    if (DIALOG_COMMANDS.has(action) ? el.tag !== 'dialog' : el.attributes.popover === undefined) {
      issues.push(
        `${who}: "${action}" needs ${DIALOG_COMMANDS.has(action) ? 'a dialog' : 'a layer with the popover attribute'}, and "${el.name}" (${el.tag}) isn't one`,
      );
    }
  }
  return issues;
}

/**
 * The artboard a link's `#fragment` names: its id, or its name (any case,
 * spaces or dashes). Interact mode pans to it; flow tests open it.
 */
export function linkedArtboard(href: string, artboards: readonly { id: string; name: string }[]): string | null {
  if (!href.startsWith('#') || href.length < 2) return null;
  let key: string;
  try {
    key = decodeURIComponent(href.slice(1));
  } catch {
    return null;
  }
  const slug = (s: string) => s.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return artboards.find((a) => a.id === key)?.id ?? artboards.find((a) => slug(a.name) === slug(key))?.id ?? null;
}

/** Parsed declarative 3D pointer-hover tilt config from `data-tilt*` attributes. */
export interface TiltConfig {
  /** Max tilt angle in degrees (1–35, default 12). */
  maxDeg: number;
  /** Optional cursor-following specular glare peak opacity (0–1, 0 = off). */
  glare: number;
  /** Hover scale multiplier (0.8–1.25, default 1). */
  scale: number;
  /** CSS perspective distance (default "900px"). */
  perspective: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** Parses `data-tilt`, `data-tilt-glare`, `data-tilt-scale`, and `data-tilt-perspective` from a getter or attribute map. */
export function parseTilt(read: ((name: string) => string | null | undefined) | Readonly<Record<string, string | undefined>>): TiltConfig | null {
  const get = typeof read === 'function' ? read : (name: string) => read[name];
  const rawTilt = get('data-tilt');
  if (rawTilt === null || rawTilt === undefined || rawTilt.trim().toLowerCase() === 'false') return null;

  const tiltNum = parseFloat(rawTilt);
  const maxDeg = Number.isFinite(tiltNum) ? clamp(tiltNum, 1, 35) : 12;

  const rawGlare = get('data-tilt-glare');
  let glare = 0;
  if (rawGlare !== null && rawGlare !== undefined && rawGlare.trim().toLowerCase() !== 'false') {
    const gNum = parseFloat(rawGlare);
    glare = Number.isFinite(gNum) ? clamp(gNum, 0, 1) : 0.25;
  }

  const rawScale = get('data-tilt-scale');
  const sNum = rawScale != null ? parseFloat(rawScale) : NaN;
  const scale = Number.isFinite(sNum) ? clamp(sNum, 0.8, 1.25) : 1;

  const rawPersp = get('data-tilt-perspective')?.trim();
  let perspective = '900px';
  if (rawPersp) {
    if (/^\d+(?:\.\d+)?$/.test(rawPersp)) perspective = `${clamp(parseFloat(rawPersp), 200, 4000)}px`;
    else if (/^\d+(?:\.\d+)?(?:px|rem|em|vw|vh)$/.test(rawPersp)) perspective = rawPersp;
  }

  return { maxDeg, glare, scale, perspective };
}

/** Shared CSS driving `[data-tilt]` 3D pointer hover tilt and `[data-tilt-glare]` specular highlight. */
export const TILT_CSS = `
[data-tilt] {
  --weft-tilt-rx: 0deg;
  --weft-tilt-ry: 0deg;
  --weft-pointer-x: 50%;
  --weft-pointer-y: 50%;
  --weft-tilt-scale: 1;
  --weft-tilt-perspective: 900px;
  --weft-tilt-glare: 0;
  transform-style: preserve-3d;
  transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
[data-tilt-glare] { position: relative; }
[data-tilt-glare]::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  z-index: 999;
  opacity: 0;
  transition: opacity 220ms ease;
  background: radial-gradient(circle at var(--weft-pointer-x) var(--weft-pointer-y), rgba(255, 255, 255, var(--weft-tilt-glare)) 0%, rgba(255, 255, 255, 0) 65%);
}
[data-tilt][data-gf-tilting] {
  transform: perspective(var(--weft-tilt-perspective)) rotateX(var(--weft-tilt-rx)) rotateY(var(--weft-tilt-ry)) scale(var(--weft-tilt-scale)) !important;
  transition: transform 60ms linear !important;
}
[data-tilt-glare][data-gf-tilting]::after { opacity: 1; }
@media (prefers-reduced-motion: reduce) {
  [data-tilt][data-gf-tilting] { transform: none !important; }
}
`.trim();

/** Tiny inline script injected into exported HTML only when an artboard uses `[data-tilt]`. */
export const TILT_EXPORT_SCRIPT = `(function(){
var clamp=function(n,a,b){return Math.max(a,Math.min(b,n));};
var cfg=function(el){
  var t=el.getAttribute('data-tilt');if(t===null||t.trim().toLowerCase()==='false')return null;
  var tn=parseFloat(t),maxDeg=isFinite(tn)?clamp(tn,1,35):12;
  var g=el.getAttribute('data-tilt-glare'),glare=0;
  if(g!==null&&g.trim().toLowerCase()!=='false'){var gn=parseFloat(g);glare=isFinite(gn)?clamp(gn,0,1):0.25;}
  var sn=parseFloat(el.getAttribute('data-tilt-scale')||''),scale=isFinite(sn)?clamp(sn,0.8,1.25):1;
  var pr=(el.getAttribute('data-tilt-perspective')||'').trim(),persp='900px';
  if(/^\\d+(?:\\.\\d+)?$/.test(pr))persp=clamp(parseFloat(pr),200,4000)+'px';
  else if(/^\\d+(?:\\.\\d+)?(?:px|rem|em|vw|vh)$/.test(pr))persp=pr;
  return {maxDeg:maxDeg,glare:glare,scale:scale,persp:persp};
};
var reset=function(el){
  if(!el)return;
  el.removeAttribute('data-gf-tilting');
  el.style.setProperty('--weft-tilt-rx','0deg');
  el.style.setProperty('--weft-tilt-ry','0deg');
};
var active=null;
document.addEventListener('pointermove',function(e){
  var el=e.target&&e.target.closest?e.target.closest('[data-tilt]'):null;
  if(el!==active){reset(active);active=el;}
  if(!el)return;
  var c=cfg(el);if(!c)return;
  var r=el.getBoundingClientRect();if(r.width<1||r.height<1)return;
  var px=clamp((e.clientX-r.left)/r.width,0,1),py=clamp((e.clientY-r.top)/r.height,0,1);
  var rx=((0.5-py)*2*c.maxDeg).toFixed(2)+'deg',ry=((px-0.5)*2*c.maxDeg).toFixed(2)+'deg';
  el.style.setProperty('--weft-tilt-rx',rx);
  el.style.setProperty('--weft-tilt-ry',ry);
  el.style.setProperty('--weft-pointer-x',(px*100).toFixed(1)+'%');
  el.style.setProperty('--weft-pointer-y',(py*100).toFixed(1)+'%');
  el.style.setProperty('--weft-tilt-scale',String(c.scale));
  el.style.setProperty('--weft-tilt-perspective',c.persp);
  el.style.setProperty('--weft-tilt-glare',String(c.glare));
  el.setAttribute('data-gf-tilting','');
});
document.addEventListener('pointerleave',function(){reset(active);active=null;});
})();`;
