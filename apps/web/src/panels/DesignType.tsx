import { useId, useContext, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  canLimitLines,
  clearFamily,
  describePatch,
  familyProps,
  findFont,
  maxLinesOf,
  maxLinesPatch,
  maxLinesProps,
  readFamily,
  resolvedTokenValues,
  textWrapOf,
  textWrapPatch,
  writeFamily,
  type SceneNode,
  type StylePatch,
  type StyleProp,
  type TextPlace,
} from '@weft/core';
import { doc, history, run, scene } from '../editor/editor';
import { useDocFonts, useDocTokens } from '../editor/fonts';
import { CommitInput, Section } from './controls';
import {
  Choice,
  ColorField,
  Editable,
  Fields,
  Icon,
  IconButton,
  PLUS,
  PickerContext,
  Segmented,
  TOKEN,
  ValueField,
  cellsValue,
  named,
  propCSS,
  propValue,
  sizeContext,
  usePanel,
  type Value,
} from './designControls';
import { FontPicker, fontVar } from './FontPicker';
import { MIXED, commonValue, effectiveThemeOf } from './multiSelect';

/** The Design view's type controls: a text layer's own, or what a box passes on to the layers inside it. */

const TYPE_PROPS = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'fontStyle', 'textTransform', 'textWrap', 'color'] as const satisfies readonly StyleProp[];

/** The type properties a layer sets that this section shows. */
export function typeProps(node: SceneNode): StyleProp[] {
  const { styles } = node;
  return [
    ...TYPE_PROPS,
    ...familyProps('decoration'),
    ...(textWrapOf(styles) !== null ? (['whiteSpace'] as const) : []),
    ...(hasLine(styles, 'underline') ? (['textUnderlineOffset'] as const) : []),
    ...(node.type === 'text' ? (maxLinesProps(styles) as StyleProp[]) : []),
  ];
}

const lineOf = (styles: SceneNode['styles']) => readFamily('decoration', styles)?.line;
const hasLine = (styles: SceneNode['styles'], line: string) => !!lineOf(styles)?.split(' ').includes(line);

export function TypeSection() {
  const { nodes, apply, measured } = usePanel();
  const [opened, setOpened] = useState(false);
  const isText = nodes.every((n) => n.type === 'text');
  const set = (n: SceneNode) => typeProps(n).filter((p) => n.styles[p] !== undefined && p !== 'display');
  const has = nodes.some((n) => set(n).length > 0);
  if (!isText && !has && !opened) {
    return (
      <Section
        title="Type"
        testId="design-type"
        actions={<IconButton label="Set type for the layers inside" d={PLUS} title="Set the type the layers inside start from" onClick={() => setOpened(true)} />}
      >
        {null}
      </Section>
    );
  }
  const first = nodes[0]!;
  return (
    <Section
      title="Type"
      testId="design-type"
      actions={
        !isText && has ? (
          <IconButton
            label="Remove type"
            d="M4 8h8"
            title={describePatch(Object.fromEntries(set(first).map((p) => [p, null])))}
            onClick={() => { setOpened(false); apply((n) => Object.fromEntries(set(n).map((p) => [p, null]))); }}
          />
        ) : undefined
      }
    >
      {!isText && <p className="gf-dz-note">The layers inside use this unless they set their own.</p>}
      <Editable what="The font" props={['fontFamily']}>
        <Fields>
          <FontField />
        </Fields>
      </Editable>
      <Fields>
        <Editable what="The text size" props={['fontSize']}>
          <TypeField prop="fontSize" label="Font size" icon="M2 13 5.5 4 9 13 M3.2 10h4.6 M10 13l2.2-5.5L14.4 13 M10.8 11.2h2.8" />
        </Editable>
        <Editable what="The font weight" props={['fontWeight']}>
          <WeightChoice />
        </Editable>
      </Fields>
      <Fields>
        <Editable what="The line height" props={['lineHeight']}>
          <TypeField prop="lineHeight" label="Line height" icon="M3 2.5h10 M3 13.5h10 M5.2 11 8 5l2.8 6 M6.2 9h3.6" hint="A number up to 4 is a multiple of the text size; more is px." />
        </Editable>
        <Editable what="The letter spacing" props={['letterSpacing']}>
          <TypeField prop="letterSpacing" label="Letter spacing" icon="M2.5 3v10 M13.5 3v10 M5.2 11 8 5l2.8 6 M6.2 9h3.6" />
        </Editable>
      </Fields>
      {!isText && (
        <Editable what="The text color" props={['color']}>
          <Fields label="Text color">
            <ColorField label="Text color" prop="color" value={propValue(nodes, 'color')} inherited={measured?.color} css={propCSS(first, 'color')} onSet={(v) => apply(() => ({ color: v }))} onRemove={nodes.some((n) => n.styles.color !== undefined) ? () => apply(() => ({ color: null })) : undefined} />
          </Fields>
        </Editable>
      )}
      <Fields>
        <Editable what="Text alignment" props={['textAlign']}>
          <AlignChoice />
        </Editable>
        <Editable what="Case" props={['textTransform']}>
          <CaseChoice />
        </Editable>
      </Fields>
      <Decoration />
      <Lines />
    </Section>
  );
}

function TypeField({ prop, label, icon, hint }: { prop: StyleProp; label: string; icon: string; hint?: string }) {
  const { nodes, apply, measured } = usePanel();
  return (
    <ValueField
      label={label}
      prefix={<Icon d={icon} />}
      prop={prop}
      value={propValue(nodes, prop)}
      placeholder={measured?.[prop]}
      css={`${propCSS(nodes[0]!, prop)}${hint ? `\n${hint}` : ''}`}
      onSet={(v) => apply(() => ({ [prop]: v }))}
    />
  );
}

/** A token's value in a layer's own theme, with aliases followed; anything else as it is. */
function useResolve(): (node: SceneNode, value: string) => string {
  const tokens = useDocTokens();
  return useMemo(() => {
    const byTheme = new Map<string, Map<string, string>>();
    return (node, value) => {
      const name = TOKEN.exec(value)?.[1];
      if (!name) return value;
      const theme = effectiveThemeOf(node.id, scene.nodes) ?? '';
      let values = byTheme.get(theme);
      if (!values) {
        values = new Map([...resolvedTokenValues(tokens, theme || undefined)].map(([path, v]) => [path.replace(/\./g, '-'), v]));
        byTheme.set(theme, values);
      }
      return values.get(name) ?? value;
    };
  }, [tokens]);
}

const firstFamily = (stack: string) => stack.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
const familyName = (stack: string) => {
  const name = firstFamily(stack);
  return /^(system-ui|ui-sans-serif|-apple-system)$/.test(name) ? 'System sans' : /^ui-monospace$/.test(name) ? 'System mono' : name;
};
const FONT_ROLE_NAMES = [['heading', 'Headings'], ['body', 'Body'], ['sans', 'System sans'], ['mono', 'System mono']] as const;

function FontField() {
  const { nodes, apply, measured } = usePanel();
  const id = useId();
  const { open, setOpen, slot } = useContext(PickerContext);
  const resolve = useResolve();
  const value = propValue(nodes, 'fontFamily');
  const first = nodes[0]!;
  const set = (v: string | null) => apply(() => ({ fontFamily: v }));
  const token = typeof value === 'string' ? TOKEN.exec(value)?.[1]?.replace(/^font-family-/, '') : undefined;
  const role = FONT_ROLE_NAMES.find(([name]) => name === token)?.[1];
  const stack = typeof value === 'string' ? resolve(first, value) : (measured?.fontFamily ?? '');
  const family = stack && familyName(stack);
  const name = value === MIXED ? 'Mixed' : value === undefined ? family || 'Inherited' : (role ?? family);
  const detail = value === undefined && family ? 'Inherited' : role && role !== family ? family : '';
  const choices = useMemo(
    () => FONT_ROLE_NAMES.map(([slug, label]) => {
      const css = `var(--font-family-${slug})`;
      const use = familyName(resolve(first, css));
      return { label, value: css, detail: use === label ? 'system font' : use };
    }),
    [resolve, first],
  );
  const done = (v: string) => { set(v); setOpen(null); };
  return (
    <>
      <button
        type="button"
        className={`gf-dz-font${token ? ' is-token' : ''}${value === undefined ? ' is-unset' : ''}`}
        aria-label={`Font: ${name}`}
        aria-expanded={open === id}
        title={propCSS(first, 'fontFamily')}
        onClick={() => setOpen(open === id ? null : id)}
      >
        <span>{name}</span>
        {detail && <span>{detail}</span>}
      </button>
      {nodes.some((n) => n.styles.fontFamily !== undefined) && <IconButton label="Remove font" d="M4 8h8" title="Use the font of the layers around it" onClick={() => set(null)} />}
      {open === id && slot && createPortal(
        <FontPicker label="Search fonts" autoFocus choices={choices} onChoose={done} onPick={(f) => done(fontVar(f))} onClose={() => setOpen(null)} />,
        slot,
      )}
    </>
  );
}

/** What CSS calls the weights. */
const WEIGHT_NAMES: Record<string, string> = {
  100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold', 800: 'Extra bold', 900: 'Black',
};
const WEIGHT_TOKENS = ['regular', 'medium', 'semibold', 'bold'];
const weightNumber = (v: string) => ({ normal: '400', bold: '700' })[v] ?? v;

function WeightChoice() {
  const { nodes, apply, measured } = usePanel();
  const resolve = useResolve();
  const fonts = useDocFonts();
  const first = nodes[0]!;
  const familyOf = (n: SceneNode) => {
    const own = n.styles.fontFamily;
    return own !== undefined ? firstFamily(resolve(n, own)) : measured ? firstFamily(measured.fontFamily ?? '') : undefined;
  };
  const families = commonValue(nodes.map(familyOf));
  const font = typeof families === 'string' ? fonts.find((f) => f.family === families) : undefined;
  // A document font has only some weights; the browser fakes the others.
  const weights = (font && findFont(font.family)?.weights.map(String)) ?? Object.keys(WEIGHT_NAMES);
  const value = commonValue(nodes.map((n) => (n.styles.fontWeight !== undefined ? weightNumber(resolve(n, n.styles.fontWeight)) : measured?.fontWeight)));
  const css = (n: SceneNode, weight: string) => {
    const token = WEIGHT_TOKENS.find((t) => resolve(n, `var(--font-weight-${t})`) === weight);
    return token ? `var(--font-weight-${token})` : weight;
  };
  return (
    <Choice
      label="Font weight"
      value={value}
      options={weights.map((w) => [w, `${WEIGHT_NAMES[w] ?? ''} ${w}`.trim()] as const)}
      css={propCSS(first, 'fontWeight')}
      onPick={(w) => {
        history.beginGesture();
        try {
          // Load the weight if the document doesn't yet, so it isn't faked.
          if (font && !font.weights.includes(Number(w))) run(() => doc.addFonts([{ family: font.family, weights: [Number(w)] }]));
          apply((n) => ({ fontWeight: css(n, w) }));
        } finally {
          history.endGesture();
        }
      }}
    />
  );
}

const ALIGNS = [
  ['start', 'Start', 'M3 4h10 M3 8h6 M3 12h8'],
  ['center', 'Center', 'M3 4h10 M5 8h6 M4 12h8'],
  ['end', 'End', 'M3 4h10 M7 8h6 M5 12h8'],
  ['justify', 'Justify', 'M3 4h10 M3 8h10 M3 12h10'],
] as const;
type AlignId = (typeof ALIGNS)[number][0];

function AlignChoice() {
  const { nodes, apply, measured } = usePanel();
  const value = commonValue(nodes.map((n) => {
    const v = n.styles.textAlign ?? measured?.textAlign;
    // The same place, in text that runs left to right.
    return n.styles.direction === 'rtl' ? v : v === 'left' ? 'start' : v === 'right' ? 'end' : v;
  }));
  return (
    <Segmented
      label="Text align"
      value={value as AlignId | typeof MIXED | undefined}
      options={ALIGNS.map(([id, label, d]) => ({ id, label: `Text align ${label.toLowerCase()}`, icon: <Icon d={d} />, title: `text-align: ${id}\nOnly shows if the layer is wider than its text.` }))}
      onPick={(id) => apply(() => ({ textAlign: id }))}
    />
  );
}

const CASES = [['none', '–', 'As typed'], ['uppercase', 'AA', 'Uppercase'], ['lowercase', 'aa', 'Lowercase'], ['capitalize', 'Aa', 'Capitalize']] as const;

function CaseChoice() {
  const { nodes, apply, measured } = usePanel();
  const value = commonValue(nodes.map((n) => n.styles.textTransform ?? measured?.textTransform));
  return (
    <Segmented
      label="Text transform"
      value={value as (typeof CASES)[number][0] | typeof MIXED | undefined}
      options={CASES.map(([id, icon, label]) => ({ id, label, icon: <span aria-hidden="true">{icon}</span>, title: `text-transform: ${id}` }))}
      onPick={(id) => apply(() => ({ textTransform: id }))}
    />
  );
}

/** Tags the browser slants by itself. */
const ITALIC_TAGS: ReadonlySet<string> = new Set(['em', 'i', 'cite', 'address']);
const DECORATION_STYLES = named(['solid', 'double', 'dotted', 'dashed', 'wavy']);

function Decoration() {
  const { nodes, apply, measured } = usePanel();
  const first = nodes[0]!;
  const italic = nodes.every((n) => /^(italic|oblique)/.test(n.styles.fontStyle ?? measured?.fontStyle ?? ''));
  const italicPatch = (n: SceneNode, on: boolean): StylePatch => ({ fontStyle: on ? 'italic' : ITALIC_TAGS.has(n.tag) || n.styles.fontStyle === undefined ? 'normal' : null });
  // What the browser draws counts too: a link can be underlined with nothing set.
  const linesOf = (n: SceneNode) => (lineOf(n.styles) ?? measured?.textDecorationLine ?? 'none').split(' ').filter((l) => l !== 'none');
  const allHave = (line: string) => nodes.every((n) => linesOf(n).includes(line));
  const linePatch = (n: SceneNode, line: string, on: boolean): StylePatch => {
    const lines = on ? [...new Set([...linesOf(n), line])] : linesOf(n).filter((l) => l !== line);
    return {
      ...(lines.length || n.tag === 'a' ? writeFamily('decoration', n.styles, { line: lines.join(' ') || 'none' }) : clearFamily(n.styles, 'decoration')),
      ...(!lines.includes('underline') && n.styles.textUnderlineOffset !== undefined && { textUnderlineOffset: null }),
    };
  };
  const toggle = (line: string, label: string, d: string) => {
    const on = allHave(line);
    return <IconButton label={label} d={d} pressed={on} title={describePatch(linePatch(first, line, !on)) || label} onClick={() => apply((n) => linePatch(n, line, !on))} />;
  };
  const drawn = nodes.every((n) => linesOf(n).length > 0);
  const cell = (name: string): Value => cellsValue(nodes, 'decoration', [name]);
  const setCell = (name: string, v: string | null) =>
    apply((n) => writeFamily('decoration', n.styles, { ...(lineOf(n.styles) === undefined && { line: linesOf(n).join(' ') }), [name]: v }) ?? {});
  const css = describePatch(Object.fromEntries(familyProps('decoration').flatMap((p) => (first.styles[p] !== undefined ? [[p, first.styles[p]!]] : []))));
  return (
    <>
      <div className="gf-dz-toggles" role="group" aria-label="Text style options">
        <Editable what="Italic" props={['fontStyle']}>
          <IconButton label="Italic" d="M7 3h5 M4 13h5 M9.5 3l-3 10" pressed={italic} title={`${describePatch(italicPatch(first, !italic))}\nGoogle Fonts load upright here, so the browser slants them.`} onClick={() => apply((n) => italicPatch(n, !italic))} />
        </Editable>
        <Editable what="Text decoration" families={['decoration']}>
          {toggle('underline', 'Underline', 'M4.5 3v4.5a3.5 3.5 0 0 0 7 0V3 M4 13.5h8')}
          {toggle('line-through', 'Strikethrough', 'M3 8h10 M11 5c-.4-1.3-1.6-2-3-2-1.8 0-3 .9-3 2.3 0 1 .6 1.7 1.5 2.2 M5 11c.4 1.3 1.6 2 3 2 1.8 0 3-.9 3-2.3 0-.5-.1-.9-.3-1.2')}
        </Editable>
      </div>
      {drawn && (
        <Editable what="Text decoration" families={['decoration']} props={['textUnderlineOffset']}>
          <Fields label="Decoration">
            <ColorField label="Decoration color" prop="textDecorationColor" value={cell('color') === 'currentcolor' ? undefined : cell('color')} inherited={first.styles.color ?? measured?.color} unset="Text color" css={css} onSet={(v) => setCell('color', v)} />
            <Choice label="Decoration style" value={cell('style') ?? 'solid'} options={DECORATION_STYLES} css={css} onPick={(v) => setCell('style', v)} />
          </Fields>
          <Fields>
            <ValueField label="Decoration thickness" prefix={<span className="is-word">Thickness</span>} prop="textDecorationThickness" value={cell('thickness')} placeholder="auto" css={css} onSet={(v) => setCell('thickness', v ?? 'auto')} />
            {allHave('underline') && (
              <ValueField label="Underline offset" prefix={<span className="is-word">Offset</span>} prop="textUnderlineOffset" value={propValue(nodes, 'textUnderlineOffset')} placeholder="auto" css={propCSS(first, 'textUnderlineOffset')} onSet={(v) => apply(() => ({ textUnderlineOffset: v }))} />
            )}
          </Fields>
        </Editable>
      )}
    </>
  );
}

const WRAPS = named(['wrap', 'balance', 'pretty', 'nowrap']);
const WRAP_HELP = 'balance evens out the lines of a heading; pretty avoids a last line of one word.';

/** Wrapping, and how many lines show before an ellipsis. */
function Lines() {
  const { nodes, apply, measured } = usePanel();
  const first = nodes[0]!;
  const isText = nodes.every((n) => n.type === 'text');
  const wraps = nodes.map((n) => textWrapOf(n.styles));
  const limits = nodes.map((n) => maxLinesOf(n.styles));
  const limit = commonValue(limits);
  const placeOf = (n: SceneNode): TextPlace => {
    const { layout, display } = sizeContext(n);
    if (n.styles.position === 'absolute' || n.styles.position === 'fixed') return 'block';
    return layout !== 'block' ? 'item' : /^(inline|-webkit-inline)/.test(display) ? 'inline' : 'block';
  };
  // Something that isn't a number of lines changes nothing, so the field is reset by hand.
  const [resets, setResets] = useState(0);
  const setLimit = (v: string) => {
    const typed = v.trim();
    if (typed && !/^[1-9]\d{0,2}$/.test(typed)) return setResets((n) => n + 1);
    apply((n) => maxLinesPatch(n.styles, n.tag, typed ? Number(typed) : null, placeOf(n)));
  };
  return (
    <Fields>
      {wraps.includes(null) ? (
        // Keeps spaces or line breaks as typed, which a text-wrap menu can't say.
        <div className="gf-dz-field" title={propCSS(first, 'whiteSpace')}>
          <CommitInput label="White space" value={first.styles.whiteSpace ?? ''} mixed={propValue(nodes, 'whiteSpace') === MIXED} onCommit={(v) => apply(() => ({ whiteSpace: v.trim() || null }))} />
        </div>
      ) : (
        <Editable what="Text wrap" props={['textWrap', 'whiteSpace']}>
          <Choice
            label="Text wrap"
            value={commonValue(wraps.map((w) => w ?? measured?.textWrap)) as Value}
            options={WRAPS}
            css={`${describePatch(first.styles.whiteSpace !== undefined ? { whiteSpace: first.styles.whiteSpace } : { textWrap: first.styles.textWrap ?? '…' })}\n${WRAP_HELP}`}
            onPick={(v) => apply((n) => textWrapPatch(n.styles, n.tag, v, placeOf(n)))}
          />
        </Editable>
      )}
      {isText && nodes.every((n) => canLimitLines(n.styles)) && (
        <Editable what="Max lines" props={['display', 'WebkitLineClamp', 'WebkitBoxOrient', 'textOverflow', ...familyProps('overflow')]}>
          <div className="gf-dz-field" title={`${describePatch(maxLinesPatch(first.styles, first.tag, limits[0] ?? 2, placeOf(first)))}\nText past the last line is cut off with an ellipsis.`}>
            <span className="gf-dz-prefix is-word" aria-hidden="true">Max lines</span>
            <CommitInput key={resets} label="Max lines" value={typeof limit === 'number' ? String(limit) : ''} mixed={limit === MIXED} placeholder="None" onCommit={setLimit} />
          </div>
        </Editable>
      )}
    </Fields>
  );
}

