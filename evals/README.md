# Evals

Prompts for testing how well agents build in Weft, and a log of the results. Use them to compare models and to check whether a change to Weft (the skill, the tools, the error messages) actually helps.

```
evals/
  prompts/      Prompts to paste into an agent, one per eval
  references/   Reference images the prompts use (yours to add)
  results/      One file per run, from results/TEMPLATE.md
  replay/       Replay evals: one captured Assist request, sent to a model many times
  traces/       Turning Assist traces into a fine-tuning dataset
  generate/     Making traces: break layouts, have a teacher fix them, keep the checked fixes
```

## Running an eval

1. Start Weft (`pnpm dev`) and make sure the agent has the `weft` MCP tools: locally through `.mcp.json`, or remotely through the Remote panel and a tunnel (see the main README).
2. Paste the prompt from `prompts/` and attach its reference image.
3. When the agent finishes, copy `results/TEMPLATE.md` to `results/<date>-<eval>-<model>.md` and fill it in from the agent's report.
4. Get the token numbers from your client, not the agent: most models can't see their own usage.
   - Claude Code: `/cost` (or `/usage`) right after the run
   - API or console: the response's `usage`, or the console's usage page
   - claude.ai, Muse and other chat apps: usually not shown, so record tool calls and time instead
5. Score the result yourself with the rubric in the template. Agents grade themselves generously.
6. Add a row to the log below.

Each run gets its own artboard named `Eval — <model> — <date>`, so runs sit side by side on the canvas. `get_screenshot` on each one gives you images to compare.

## Evals

| Eval | What it tests |
|---|---|
| [build-from-reference](prompts/build-from-reference.md) | Rebuilding a page from a reference image: fidelity, responsiveness, semantics, and how efficiently the agent uses the tools |

## Replay evals

A build eval runs a whole task once and a person scores it. A replay eval asks a narrower question many times: given the exact request Assist sends at one step, how often does this model, in this runtime, come back with a tool call that can be read? It exists because a single Assist run can't tell a model that can't do the task from one that is unlucky, badly quantized, or let down by its runtime.

1. **Capture** the request. A scenario (`replay/fixtures/<name>.scenario.json`) names the document, the prompt, the selection and the tool calls a model made first. `capture.mts` runs a second Weft server on a copy of the document with a scripted stand-in for Ollama, plays those calls, and saves the request Assist sends next as `<name>.request.json`. No model runs; the real document and the dev server aren't touched.
2. **Replay** it. `replay.mts` sends that request N times to Ollama (`ollama`, exactly as Assist does) or to an OpenAI-compatible server such as Llama.app (`openai`), and writes one line per sample to `replay/runs/`: `call`, `lost` (the runtime dropped a call it couldn't parse), `loop` (reasoning repeating itself, by the check Assist uses), `text`, `timeout` or `error`, with the model's reasoning.
3. **Check** the calls. `check.mts` applies each call from a run to a copy of the document and says whether Weft accepted it. A readable call isn't yet a useful one.

```sh
cd apps/server
npx tsx ../../evals/replay/capture.mts ../../evals/replay/fixtures/convert-rows.scenario.json
npx tsx ../../evals/replay/replay.mts convert-rows ollama gemma4:26b-a4b-it-q8_0 5 12   # 5 samples, 12 minutes each at most
npx tsx ../../evals/replay/replay.mts convert-rows openai ggml-org/gemma-4-26B-A4B-it-GGUF:Q8_0 5 12
npx tsx ../../evals/replay/check.mts convert-rows ../../evals/replay/runs/<run>.jsonl
```

Change one thing at a time between runs (the model, its quantization, the runtime, or Weft itself by capturing again), and keep the sample count and time limit the same. Only one large model fits in memory at once: unload the other runtime's first. A fixture's document snapshot (`fixtures/<name>.local.ydoc`) is the whole document, so it isn't committed; `check.mts` needs it, `replay.mts` doesn't.

| Fixture | The step it captures |
|---|---|
| `convert-rows` | A list of eight look-alike rows, after two canvas reads: the model has to mark one a component, bind its text and convert the others in place (`update_nodes` with `instance`) |
| `convert-rows-8k` | The same step as Assist sent it while tool results were cut at 8,000 characters: the baseline for the change to the cut |

| Date | Fixture | Runtime, model | Samples | Readable call | Lost | Loop | Notes |
|---|---|---|---|---|---|---|---|
| 2026-11-12 | `convert-rows-8k` | Ollama, `gemma4:26b-mlx` (4-bit) | 5 | 1 | 3 | 1 | The one call converted three rows and was accepted. Lost calls closed strings with `\"` or `\]` and dropped braces; the loop went back and forth over the HP bar's width. [Write-up](results/2026-11-13-gemma-tool-calls.md) |
| 2026-11-12 | `convert-rows-8k` | Ollama, `gemma4:26b-a4b-it-q8_0` (8-bit) | 5 | 5 | 0 | 0 | Four of the five were the same list read again (it had seen a tenth of it); one conversion, accepted |
| 2026-11-12 | `convert-rows-8k` | Llama.app (llama.cpp), `gemma-4-26B-A4B-it` Q8_0 | 5 | 5 | 0 | 0 | Three conversions: one accepted, two refused for a `"type"` key echoed from `get_canvas`; two reads again |
| 2026-11-13 | `convert-rows` | Ollama, `gemma4:26b-a4b-it-q8_0` (8-bit) | 5 | 2 | 3 | 0 | With the larger cut nothing was read again: all five went for the conversion. Both readable calls accepted, one converting all seven rows; the lost ones were a brace short at the end (`}}]}` for `}}}]}`). Llama.app not rerun: its model had been removed |

## Log

| Date | Eval | Model / client | Weft version | Tool calls | Rejected | Tokens (in / out) | Score /30 | Notes |
|---|---|---|---|---|---|---|---|---|
| 2026-10-20 | build-from-reference (no reference reached the agent) | Claude Opus 5.5 | `4c380da` | 27 (23 Weft) | 1 | not recorded | 22 (reviewer), 23 (self) | [Health screens](results/2026-10-20-health-screens-opus.md): led to the duplicate id map, the outline mode, the dl/table tags and the skill changes |
| 2026-10-20 | none (free brief, eval prompt not used) | Grok | `6250395` | not reported | not reported | not recorded | 22 (reviewer) | [Bloom Health](results/2026-10-20-bloom-health-grok.md): strong look and font pairing; raw hex, no aria on charts, tabs without href |
| 2026-10-22 | build-from-reference (cg.local.png) | Claude Opus 5.5 / Claude Code | `ae8691e` | 24 (22 Weft) | 1 | not recorded | 25 (reviewer), 24 (self) | [CarGurus home](results/2026-10-22-cg-home-opus.md): close match at 1440; mobile nav lost; sentence case rewrote the reference copy; icons, logos and photos are placeholders; `listStyle` rejected |
| 2026-10-22 | build-from-reference (cg.local.png) | Grok (remote) | `ae8691e` | not reported | 1 | not available | 23 (reviewer), 24 (self) | [CarGurus home](results/2026-10-22-cg-home-grok.md): kept the reference copy verbatim; search is a label, not an input; mobile nav lost; exposed the sessionless reminder bug |
| 2026-11-09 | skill comparison, 4 free prompts before/after | Claude Opus 5.5 / Claude Code subagents | `57a2136` → `skill-app-screens` | ~20 each | 0–2 | not recorded | not scored | [App screens skill](results/2026-11-09-app-screens-skill.md): Material tint gone, more domain detail, variety back in round 2; found silently dropped argument keys |
| 2026-11-15 | wrap 4 cards in buttons, same prompt before/after | Qwen 3.8 27B (MLX) / Assist | `c2ca29a` → `adopt-layers` | 0 → 2 edits (+3 reads) | 0 | not recorded | not scored | [Wrapping cards](results/2026-11-15-wrap-cards-qwen.md): stopped at the 10-minute step limit with no calls (12 moves or a rebuild needed); with `adopt`, done in one wrap and one cleanup, first step 260 s |
| 2026-11-17 | name icon buttons through an attribute prop | Qwen 3.8 27B (MLX) / Assist | `51c22b5` + `trace-logging` | 1 edit (8 updates) | 0 | not recorded | not scored | [Labeling buttons](results/2026-11-17-label-buttons-qwen.md): component `aria-label` bound to `optionsLabel`, five instances named, two plain buttons labeled, no warnings left; 105 s; first recorded trace |
| 2026-11-17 | name icon buttons, prompt without the route | Qwen 3.8 27B (MLX) / Assist | `ab45d5b` | 1 edit (8 updates) | 0 | not recorded | not scored | [Labeling buttons](results/2026-11-17-label-buttons-qwen.md#second-run-without-the-hint): same call as with the hint (same prop name), 90 s; found the attribute prop from the server instructions; the warning never came into play |

## Traces (training data)

Evals measure a model; traces collect material to teach one. Start Weft with `WEFT_TRACES=1 pnpm dev` and each Assist turn is appended to `.weft-data/traces/<date>.jsonl`: what the model saw at its last step, the tools it was offered and how the turn ended. Undoing a turn adds a line that points at it. They hold your documents and never leave `.weft-data`.

`traces/export.mts` builds a dataset for [mlx-lm](https://github.com/ml-explore/mlx-lm)'s LoRA trainer from the turns worth learning from: answered, kept, and with every tool call accepted.

```sh
cd apps/server
npx tsx ../../evals/traces/export.mts                          # every model → .weft-data/traces/mlx/{train,valid}.jsonl
npx tsx ../../evals/traces/export.mts --model qwen3.8 --reasoning   # one teacher's turns, with its reasoning
npx tsx ../../evals/traces/export.mts --profile small               # as a model tuned for Weft is sent them (see below)
mlx_lm.lora --model <base model> --train --data ../../.weft-data/traces/mlx --mask-prompt
```

It prints how many turns it kept, by model, and why it left the others out. What came of training on them, and what went wrong along the way, is in [the case study](../docs/case-study-assist-fine-tuning.md). Some things to know before training on them:

- **One example per step.** `--mask-prompt` trains only an example's final message, so the export ends one example at each assistant message in the current turn (after the last `user` message, so multi-turn traces don't duplicate earlier turns): a turn of a call and a closing reply makes two, and the call is what gets trained. One example per turn (`--last-only`) taught only the closing sentence: a Qwen 3 4B trained that way wrote fluent summaries of edits it never made.
- **Train on what the model will be sent.** As sent to Qwen, an example is about 13,500 tokens: 6,200 of tool definitions (21 tools; it used one), 2,400 of server instructions, 3,700 of selection, and the turn itself. `--profile small` rebuilds it the way Assist prompts a tuned model (`weft-…`, `apps/server/src/profiles.ts`): a few lines of instructions (including text roles), the selection's layout, text and background styles, and the quick-fix tools with one-line descriptions (`undo_agent_change` is gated via `smallTools({ canUndo })` so it is only offered when the session has a prior edit). A model trained this way must be run with the same profile, and Assist does that by name. Turns that used a tool the profile doesn't offer are left out.
- **Leave long examples out instead of cutting them.** `mlx_lm.lora` cuts a sequence past `--max-seq-length` from the end, which is the reply it learns from, and training memory grows with the longest example: a 12,000-token one ran Qwen 3.5 4B out of GPU memory on a 48 GB Mac. `--max-tokens 6000` drops the longest (about a fifth of generated fixes); train with `--max-seq-length` a little above it.
- **Train on the template you'll run with.** mlx-lm renders examples with the base model's `chat_template.jinja`, and Ollama renders prompts with its own renderer; they must agree. `mlx-community/Qwen3-4B-Instruct-2507-4bit` ships the thinking Qwen 3 template, which wraps the last reply in an empty `<think>` block that Instruct-2507 never writes and Ollama never shows: remove it from a local copy of the model before training. Fuse with `--dequantize`: fusing into 4-bit rounded away half of what was learned (reply loss 1.0 with the adapter, 2.7 fused). Ollama's MLX import of these models needs `"mode": "affine"` in the config's quantization block and `RENDERER qwen3-vl-instruct` / `PARSER qwen3` in the Modelfile (the importer picks `qwen3-coder`, whose XML tool calls the parser can't read).
- **Keep the efficient turns.** `--max-reads 1` keeps only turns that read the document (`get_canvas`, `get_layout`) at most once. A 27B teacher can read twice and still finish; a 4B student trained on its turns learned to read again after reading, repeated the same `get_canvas` until it was refused, and never made the edit (2 of 12 "flex lost" fixes, where the teacher made 49 of 53). Doubling the data didn't move it (35 of 60 either way): the habit came with it. Trained on the 629 examples left with `--max-reads 1`, it fixed 40, with 5 `get_canvas` calls in 60 runs instead of 51. `--max-reads-per-tool 1` is looser (one `get_canvas` and one `get_layout`) and keeps more "too wide" turns (97 against 59), but in Round 2 it backfired: `get_canvas` calls doubled (7 → 16) and "flex lost" fell from 12 to 6 of 12. Stay with `--max-reads 1`.
- **Trainers that take raw text (Unsloth Studio).** Studio guesses columns: given `prompt` / `completion` message lists, it pasted each list into one user or assistant message as JSON and dropped `tools`, and its preview called that a detected mapping. `traces/render-text.py <tokenizer dir> <export dir> <out dir>` renders each example with the student's (patched) template, tools included, into one `text` column, which Studio reads as raw and uses as is. Check its defaults against the run you're matching: learning rate 2e-4, batch 2 × 4, rank 32 / alpha 32, context 2048 and weight decay 0.001; mlx-lm's `scale` is alpha ÷ rank (scale 20 at rank 8 is alpha 160). It has no constant schedule (linear or cosine) or layer limit, and raw text trains on the prompt as well as the reply. With those set to match (and a 16-bit GGUF export, Modelfile `RENDERER qwen3-vl-instruct` / `PARSER qwen3`), the same 629 examples scored 45 / 60 against mlx-lm's 40. Each student needs files rendered with its own template: Qwen 3.5 writes XML tool calls (Modelfile `RENDERER qwen3.5` / `PARSER qwen3.5`) and is served with an empty `<think>` block, so its template is used unpatched. Its Studio export stacks some tensors in a layout Ollama 0.40.17 can't load (0.40.18 can; `traces/unfuse-qwen35.py` splits them for older runtimes). It scored 50 / 60 in Round 1, and **53 / 60** (56 / 60 on rerun) plus **27 / 30** on Round 2's text, hairline-grid and undo tasks with 901 gated-undo examples and 1,250 steps (1.55 epochs).
- **Score on frozen documents.** The generator draws breakages from the documents in `--data`, so editing one changes the test set: 21 of 60 breakages changed between two runs a day apart. Copy the documents to a folder of their own (symlink `assets` and `fonts`) and pass it as `--data` with the same `--seed` for every model you compare.
- **Kept isn't the same as good.** A turn you didn't undo may still be wrong in a way you didn't notice. Read a sample before training, and keep the replay fixtures and their documents out: they're for measuring, and a model trained on its test learns nothing you can measure.
- **Teachers:** a turn from a cloud model is still that provider's output; check its terms before training on it. Open-weight models (Qwen, Gemma) are the simpler teachers.

## Generating fixes (more training data)

Real use gives few clean turns. `generate/generate.mts` makes more of them: it copies a real document, breaks one layout in it on purpose, has a teacher model fix it through Assist, and keeps only the fixes that work.

```sh
cd apps/server
npx tsx ../../evals/generate/generate.mts --model qwen3.8:27b-mlx --runs 50        # → .weft-data/traces/generated
npx tsx ../../evals/traces/export.mts --dir ../../.weft-data/traces/generated --profile small
```

- **The breaks** (`generate/breakages.mts`): `BREAKAGES` holds the original 7 layout cases (stacked row, no gap, no padding, too wide, lost flex, one column, and `none`), kept unchanged so `--seed 777` always draws the same 60 eval cases. `EXTRA_BREAKAGES` adds `hairline-grid`, `text-role`, `text-color`, `text-style`, and multi-turn `undo`, selectable via `--only` or `--all`. Each comes with prompts a person might type, and the broken layer (or, for the ones about how items sit together, its children) is selected. A break that doesn't show on the measured page (a breakpoint overrides it) is skipped, and so is a layer that doesn't have what the break takes away (a grid already in one column, children already touching): there the prompt would ask for the broken state and the check would pass it.
- **The check** reads the measured page (`get_layout`, headless), not the stored styles, so any fix that looks right passes: the children sit the way they did, with space between them again, inside their container, in as many columns. A fix also fails if it deleted a layer, touched one outside the broken layer and its parent, or had a call refused. A failed fix is undone, which writes the undo line the export drops; the run log (`<out>/runs/`) says why each was dropped, and the script ends with kept/ran per breakage and why attempts were skipped.
- **Keep it apart from real traces.** Generated turns go to their own folder: train on them, and keep your real traces for validation. A model that does well only on generated breaks has learned the breaks, not the task.
- **The teacher gets the full prompt** by default (`--profile full`): better instructions, better fixes, and the export rebuilds the small prompt. It's also offered every tool, so turns that used one the small profile lacks are left out of a `--profile small` export. If that's most of them, try `--profile small`.
- **Models sign their calls.** Qwen often adds `"model": "Claude Opus 5.5"` to a call's arguments, though no schema Assist sends has it. The export drops `doc` and `model` from every call, so a student doesn't learn to.
- **Scoring a student.** The layout test is `--seed 777 --runs 60` over the frozen documents; Round 2's tasks are scored on their own with another seed, so the layout numbers stay comparable:

  ```sh
  npx tsx ../../evals/generate/generate.mts --model weft-fix-… --profile small --runs 60 --seed 777 --data ../../.weft-data/testset-docs
  npx tsx ../../evals/generate/generate.mts --model weft-fix-… --profile small --runs 30 --seed 778 --data ../../.weft-data/testset-docs \
    --only hairline-grid,text-role,text-color,text-style,undo
  ```
- `--seed` repeats a set of runs; `--only no-gap,one-column` picks breakages; `--docs` picks documents (default: every one in `.weft-data`). Nothing touches the originals: the copies live in a temp folder served by a second Weft server.


## Trained models

Only the current student stays in Ollama: **`weft-fix-qwen35-r2b`** (Round 2b, 53 / 60 on seed 777, 56 on rerun; 27 / 30 on seed 778). It's published as [`thepickledegg/weft-fix-qwen35-r2b`](https://ollama.com/thepickledegg/weft-fix-qwen35-r2b); after pulling it, `ollama cp` it to a `weft-` name so Assist uses the small profile. The earlier students were moved off the internal drive to save space (8.4 GB each) and are on the external drive at `/Volumes/Reese External (old)/Model-Backup/`, each as a GGUF plus a Modelfile:

| Folder | Model | Score (seed 777) |
|---|---|---|
| `weft-fix-qwen35-fused/` | Round 1, Qwen 3.5 4B (the case study's 50 / 60 baseline) | 50 / 60 (49 rerun) |
| `weft-fix-qwen35-r2/` | Round 2a, `--max-reads-per-tool 1`, 0.99 epochs (superseded) | 44 / 60 |
| `weft-fix-qwen35-r2b-unsloth-export/` | Unsloth Studio's GGUF export of r2b (same file as the Ollama model) plus its vision projector | 53 / 60 |

To score one again, recreate it from its folder (Ollama 0.40.18 or later reads Studio's Qwen 3.5 export as is):

```sh
cd "/Volumes/Reese External (old)/Model-Backup/weft-fix-qwen35-fused" && ollama create weft-fix-qwen35-fused -f Modelfile
```

`ollama rm` it again when done. Studio keeps its own checkpoints and exports in `~/.unsloth/studio/` (about 22 GB, including the Qwen3 4B run that scored 45 / 60).
