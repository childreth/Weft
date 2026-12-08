---
name: weft
description: Design on the Weft canvas, where every artboard is real HTML + CSS. Read this before creating or restyling anything in Weft.
---

# Designing in Weft

Weft artboards are real web pages rendered by the browser. You build a tree of semantic HTML nodes styled with CSS (flexbox, grid, design tokens), and the user watches it appear live. What you make is what ships, so build it the way a good front-end developer would.

## What's in this guide

`read_skill()` with no path returns the whole guide: this overview, then the files below. Read all of it before your first create_nodes, and again when you start a new design. Pass a path to reread one file.

| File | What's in it |
| --- | --- |
| `layout.md` | Layout recipes: pages, grids, headings with spans, buttons, cards, responsive |
| `screens.md` | App screens: framing, the parts apps are made of, density and type for screens people use |
| `style.md` | Style and taste: the idea, color, type, composition, generic tells to avoid, words, accessibility, matching a reference |
| `verify.md` | The checklist to run after each section, and the critique to run when it's built |

## The rules that matter most

1. Lay out with flex or grid and `gap`. Every wrapper needs a job (a layout, a background or a semantic tag).
2. Take values from tokens (`list_tokens`). Use raw values only to match a reference, and then the same value every time.
3. Have taste by default, and drop it when told. With no design direction from the user, decide what the design is about first and avoid the generic tells in `style.md` (violet gradients, cream and terracotta, eyebrow labels, bento tiles, …). A tell can stay only when it carries the content (say which in one line), never for a mood. An explicit design system, brand, reference or request from the user overrides any of Weft's style defaults.
4. Screenshot after every section (`get_screenshot`) and fix what you see before moving on.
5. Check at least two widths: the artboard's own and the other end (390 for a desktop design, 1440 or 768 for a mobile one). Fix what breaks at the other width before you finish.

## The model in one minute

- Top-level nodes are **artboards**: `type: "frame"` with a canvas `frame` {x, y, width, heightMode}. Use `heightMode: "hug"` (the default) so the page grows with its content. Typical widths: 1440 desktop, 768 tablet, 390 mobile.
- Everything inside an artboard is positioned by CSS, never by coordinates.
- **frame** nodes are containers. Tags: {{CONTAINER_TAGS}}, or a `ds-*` custom element.
- **text** nodes hold `text`. Tags: {{TEXT_TAGS}}.
- **Mixed styles in one line** (a heading with one colored word): make the heading a frame with tag `h1` and give it `span` text children.
- `styles` are camelCase CSS properties with CSS string values. Standard CSS works, by kind:
{{STYLE_PROPS}}
  Not supported: {{UNSUPPORTED_STYLES}}. Anything else is rejected with the closest match.
- `backgroundImage` takes gradients only; `url()` is rejected. A picture is an `img` node.
- **Images:** `import_image` fetches an image URL into Weft's store and returns its `src` with a node to copy. Use it when the user gives you an image or a page to take one from, or when you have a real address from something you read. Never guess a URL: it fails, or returns a picture of something else. With no real image, don't fake a photo or logo with shapes: use a plain block with a short label ("Product photo") so the user can see what goes there. Write `alt` for what the image shows (`""` if it only decorates). Keep the `width` and `height` attributes, and to fill a fixed box set the box's size or `aspectRatio` in styles with `objectFit: cover`.
- **3D models & animated 3D particles (`<weft-3d>`):** live Three.js viewports (rendered in `get_screenshot`, interactive orbit/zoom in Interact mode, and live 60fps animation when `data-animate="true"`). Use `import_model` for a `.glb` URL (`src: "asset:<sha256>.glb"`), or pass a declarative JSON `data-scene` attribute with `parts` (`box`, `cylinder`, `cone`, `sphere`, `torus`, `lathe`, `ring`, `capsule`, `group`, `repeat`, `clipPlane`, `spin: {axis, speed}`, `explodeOffset`, `material` accepting tokens like `var(--color-primary)`), `autoRotate`, and/or `particles` (up to 16 animated glowing additive-blended streams: `{count, axis: "x"|"y"|"z", from, to, origin?: [x,y,z], innerRadius, outerRadius, endOuterRadius?, speed, swirl?, size?, color, endColor?, opacity?}`). Pure particle overlays over images can use `parts: []` + `particles` + `data-animate="true"` + `pointerEvents: "none"` inside a `position: relative` wrapper (use `get_screenshot` with `grid: true` to aim the spot). Always include `alt` and optional `camera-orbit` (`"34deg 72deg 6.4"`).
- **3D hover card tilt (`data-tilt`):** add `attributes: { "data-tilt": "12", "data-tilt-glare": "0.25", "data-tilt-scale": "1.03" }` to any card or artboard for interactive 3D pointer-position tilt and cursor-following specular glare (works in Interact mode and Export HTML, zero JS). `data-tilt` sets max degrees (1–35, default 12), `data-tilt-glare` sets glare opacity (0–1, optional), `data-tilt-scale` sets hover scale (optional), and `data-tilt-perspective` sets perspective (default `900px`). Inner layers can pop forward in 3D parallax with `transform: "translateZ(24px)"` (when the outer tilted frame doesn't clip with `overflow: hidden`).
- **Components:** a layer marked `component: true` is built once and reused through instances, which follow every change to it; `bind` on a text layer inside makes its text a prop each instance can set. Recipe in `layout.md`.
- **Storybook components:** when a Storybook server is connected (`storybook_components` with optional `url`, `query`, or `storyId`), place real design-system components directly via `create_nodes` / `update_nodes` using `storybook: { storyId, title?, args }` instead of redrawing them. Weft captures a 2× transparent PNG snapshot automatically for Edit mode and `get_screenshot`, and renders the live Storybook iframe in Interact mode.
- **Icons:** Material Symbols. `search_icons` finds names ("heart" finds `favorite`), `add_fonts` adds `Material Symbols Outlined` (or Rounded, Sharp) once, and an icon is a text `span` whose text is the name. Recipe in `layout.md`. Don't use emoji or Unicode symbols as icons.
- **Fonts:** any Google Font. `search_fonts` to find one, `add_fonts` to add it to the document, then point a font role at it with `set_tokens` (`{"font-family.heading": "{font-family.playfair-display}"}`, and `font-family.body`). Styles use the roles, `fontFamily: var(--font-family-heading)` or `var(--font-family-body)`, so a theme can swap the typefaces. Use a font's own token (`var(--font-family-playfair-display)`) only for a one-off. Fonts are cached locally, so they keep working offline.
- `styles` apply at every width. Responsive overrides go in `breakpoints`: {{BREAKPOINTS}}. Build the layout in `styles` and adapt it with `tablet` and `mobile`: each applies at its width and below, so both hold on a phone, where `mobile` wins. `desktop` applies only above tablet: use it for a rule that shouldn't reach smaller screens (a wide-screen sidebar, a decorative border), so nothing has to undo it there. Don't move the whole design into `desktop`.
- Values should come from design tokens (`var(--space-4)`, `var(--color-primary)`). Colors are the Material 3 color roles; a brand palette comes from `set_tokens` with `seed`. Call `list_tokens` once to see them.

## Workflow

1. **Orient.** `get_selection`, or `get_canvas` with `detail: "outline"` (ids, names and text only; full detail can be huge), and `list_tokens`. Read a subtree in full only when you're about to restyle it.
2. **Plan the structure, not the pixels.** Name the sections and their layout (grid of 3 cards, two-column hero, …) before writing nodes.
3. **Build one section per call.** Each `create_nodes` call is atomic: it applies entirely or not at all, and a rejection lists every problem with its path. Fix them all and resend.
4. **Look at it.** `get_screenshot` on the artboard after each section. Compare it with the reference if the user gave one, and fix what's off with `update_nodes`. Don't delete and rebuild.
5. **Check other widths.** `get_screenshot` with `width: 390` shows the mobile layout. Add `breakpoints` overrides where it breaks.
6. **Show the user.** `select_nodes` on what you made, then reply in a sentence or two.

## Rules

- Do only what was asked. Don't restyle or reorganize things the user didn't mention.
- Reuse what's there: duplicate an existing card, section or screen (`duplicate_node`) and edit the copy rather than rebuilding it. `duplicate_node` returns `ids`, a map from every original node id to its copy, so you don't need to read the copy again.
- Name layers for what they are ("Pricing card", "Hero copy"), not "Frame 12".
- The document is shared and live. If a node you expect is gone or changed, re-read it instead of recreating it, and never undo the user's edits.
- Pass your model name in `model` on your first call so the user sees who's editing.
