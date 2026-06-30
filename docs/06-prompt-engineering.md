# 06 — Prompt Engineering

> How Lumio uses `MiniMax-M3` (the 1M-context chat completion model) as the
> reasoning engine that turns a free-text scenario into a structured screenplay,
> engineers every per-shot video prompt, and drafts lyrics/voice-design inputs.
> Grounded in `src-tauri/src/minimax/text.rs` and the `minimax_generate_text`
> command wired through `src-tauri/src/commands.rs` and `src/lib/tauri.ts`.
> This doc explains Lumio's prompting strategy — for raw endpoint parameters,
> see [03 — MiniMax API Reference](03-minimax-api-reference.md#text-generation-minimax-m3).

## Why M3 is the reasoning engine

Three MiniMax modalities collaborate when making a film, but only one of them
deliberates over the director's intent:

| Modality            | Model            | What it does                       | Reasoning role                  |
| ------------------- | ---------------- | ---------------------------------- | ------------------------------- |
| Text / chat         | `MiniMax-M3`     | Scenario → screenplay, prompt ops  | **The reasoning engine.**       |
| Image               | `image-01`       | References, key frames             | Pixel synthesis, not deliberation. |
| Video               | `Hailuo-2.3`/`S2V-01` | Shots                          | Diffusion, not deliberation.    |
| Speech / music      | `speech-2.8-hd`, `music-2.6` | Dialogue / score        | Endpoints with curated defaults. |

M3 is the only model in the pipeline that *reads the screenplay like a script
supervisor would* — choosing shot types, attributing dialogue, picking the
right video mode per shot, and rewriting director direction into
camera-ready prompts. Everything that follows is a way of asking M3 to do that
job faithfully, then trusting the data model to enforce what M3 returned.

## Transport (grounded in `text.rs`)

The Rust command `minimax_generate_text` (see `src-tauri/src/commands.rs`) calls
`minimax::text::generate()` (`src-tauri/src/minimax/text.rs`). The contract:

```ts
// src/lib/tauri.ts
generateText({ model, messages, maxTokens?, temperature?, stream? }): Promise<string>
onTextDelta(cb): Promise<UnlistenFn>      // event: "minimax://text-delta"
```

- `model` is `"MiniMax-M3"` for every prompt-engineering call Lumio makes.
- `messages` is an ordered `ChatMessage[]` (`role`: `system`/`user`/`assistant`).
- Default sampling set by the Rust side: `max_tokens = 2048`, `temperature = 1.0`.
  Override per-call when the task is structured-output (lower temp) or creative
  drafting (higher temp, up to ~1.2).
- `stream: true` switches the command from "return full text" to "return a
  `requestId`, push incremental `TextDelta { requestId, delta, done }` events
  over `minimax://text-delta`" (see `src-tauri/src/minimax/types.rs`). Use
  streaming for the screenplay draft (long, user watches it appear) and for
  per-shot prompt engineering (failure-recoverable). Use non-streaming when
  you need the raw string back to parse JSON synchronously (see
  structured-output reliability below).
- `usage` is returned by M3 on every response; Lumio's billing layer sums it
  locally for the header badge fallback
  ([12 — Billing](12-billing-and-usage.md)).

```mermaid
flowchart LR
  UI[Screenplay view / shot panel] -- invoke --> CMD[minimax_generate_text]
  CMD --> MOD[minimax::text::generate]
  MOD -- non-stream --> RES[(return String)]
  MOD -- stream --> EVT[emit minimax://text-delta]
  EVT --> UI
  MOD -- usage --> BILL[(cumulative token ledger)]
  RES --> UI
```

## (1) Scenario → structured Screenplay JSON

The director types a scenario in `Project.scenario` (a free-text idea in any
language, see [04 — Data Model](04-data-model.md)). Phase 2 of
[05 — Movie Pipeline](05-movie-pipeline.md#phase-2--screenplay-expansion-minimax-m3)
expands it into `Screenplay { acts: Act[]; rawExpand?: string }`. The director
must end up with editable structured data — a JSON document that matches the
`Act` / `Scene` / `Shot` schema — **not** prose. M3 is good at prose and
terrible at producing parseable JSON unless the prompt is deliberately
constructed. Lumio does four things:

1. **System role sets the schema and the locale.** The system message names
   the exact field set, the locale for output, and forbids prose wrappers.
2. **One-shot JSON example in the system message.** M3 emulates the shape it
   sees; one compact example pays for itself in JSON validity.
3. **Locale is passed as a top-level input.** `"en"` produces English
   `heading` strings and English `dialogue.text`; `"ko"` produces Korean. The
   locale matches `Project.locale` and is the same value used downstream by TTS
   voice selection (see [09 — Speech](09-speech-and-dialogue.md)).
4. **User message is the scenario + scope hints** (`length`, `aspectRatio`,
   `genre mood`). Length is parameterized as a target shot count, not a token
   budget — directors think in shots.

### System prompt — scenario expansion

```text
You are the screenplay editor for Lumio, a generative film studio.

OUTPUT FORMAT (non-negotiable):
- Reply with a single JSON object. No prose, no fences, no commentary.
- Schema (TypeScript, see docs/04-data-model.md):
    {
      "acts": [
        {
          "id": "act-<n>", "title": string, "summary": string,
          "scenes": [
            {
              "id": "scene-<n>",
              "heading": string,             // "INT. COFFEE SHOP — DAY"
              "location": string,
              "timeOfDay": "day" | "night" | "dawn" | "dusk",
              "mood": string,                // 3–8 words
              "dialogue": [
                { "id": "d-<n>", "characterId": string,
                  "text": string, "direction"?: string }
              ],
              "shots": [
                {
                  "id": "shot-<n>", "index": <int>,
                  "shotType": "WIDE"|"EST"|"OTS"|"MS"|"MCU"|"CU"|"ECU"|"INSERT",
                  "description": string,       // director's intent (1–2 sentences)
                  "cameraCommands": string[],  // e.g. ["Push in","Static shot"]
                  "mode": "t2v"|"i2v"|"fl2v"|"s2v",
                  "duration": 6 | 10,
                  "resolution": "720P"|"768P"|"1080P"
                }
              ],
              "lookDevRefs": string[]
            }
          ]
        }
      ],
      "rawExpand": string                   // 1–3 sentence logline
    }

RULES:
- Reply in locale "<LOCALE>" (en | ko). All natural-language fields
  (heading, location, mood, summary, description, dialogue.text) MUST be
  in that locale. The JSON KEYS stay English regardless of locale.
- Write ~<N> shots in total, distributed across 2–4 acts.
- Each Scene needs ≥1 dialogue line; attribute by stable characterId.
- cameraCommands must be drawn from the Hailuo camera vocabulary:
    [Truck left] [Truck right] [Pan left] [Pan right] [Push in] [Pull out]
    [Pedestal up] [Pedestal down] [Tilt up] [Tilt down] [Zoom in] [Zoom out]
    [Shake] [Tracking shot] [Static shot]
  If a shot has no camera intent, use ["Static shot"].
- Set `mode` per shot:
    "t2v"  → pure motion, no reference yet
    "i2v"  → a key-frame image exists for this shot
    "fl2v" → both first and last frames are planned
    "s2v"  → a named character must stay on-model (use the Character's
              subjectRefAssetId when present)
- Dialogue.text must be speakable in one breath (≤ ~140 chars). Break
  long lines across multiple DialogueLine entries.

EXAMPLE (locale "en", one scene only):
{
  "acts": [{
    "id": "act-1", "title": "Act I", "summary": "A first meeting.",
    "scenes": [{
      "id": "scene-1",
      "heading": "INT. NEON DINER — NIGHT",
      "location": "Downtown diner, rain on the windows",
      "timeOfDay": "night", "mood": "tense, intimate",
      "dialogue": [
        { "id": "d-1", "characterId": "mara", "text": "You came back." }
      ],
      "shots": [{
        "id": "shot-1", "index": 1, "shotType": "OTS",
        "description": "Mara across the table, rain streaking the window behind her.",
        "cameraCommands": ["Push in"],
        "mode": "s2v", "duration": 6, "resolution": "1080P"
      }],
      "lookDevRefs": []
    }]
  }],
  "rawExpand": "Two estranged friends meet in a rain-soaked diner."
}
```

### User prompt — scenario expansion

```text
scenario: "<DIRECTOR'S FREETEXT>"
locale:    "<en|ko>"
length:    "<short|feature>"             // short ≈ 8–14 shots; feature ≈ 30–60
aspectRatio: "<16:9|9:16|2.39:1>"
mood:      "<e.g. neo-noir, hopeful, eerie>"
```

The Rust side calls `generateText({ model: "MiniMax-M3", messages: [...],
stream: true, temperature: 0.8, maxTokens: 4096 })`. Streaming lets the
screenplay view show the document filling in act-by-act. The webview stitches
deltas back into a string, then runs the JSON parser exactly once at the end
(see structured-output reliability tips).

### Locale awareness (en / ko)

Locale is the single switch that flips the language of every natural-language
field in the document *without* touching the JSON keys. The same M3 prompt with
`locale: "ko"` returns:

```jsonc
{
  "acts": [{
    "id": "act-1", "title": "제1막", "summary": "재회.",
    "scenes": [{
      "id": "scene-1",
      "heading": "실내. 네온 다이너 — 밤",
      "location": "시내 다이너, 창에 빗줄기",
      "timeOfDay": "night", "mood": "긴장감, 친밀",
      "dialogue": [
        { "id": "d-1", "characterId": "mara", "text": "돌아왔네." }
      ],
      ...
    }]
  }]
}
```

`Project.locale` is then forwarded verbatim to two downstream consumers:

* The TTS voice selector in
  [09 — Speech](09-speech-and-dialogue.md). Locale `ko` resolves to a
  `Korean_*` voice id (e.g. `Korean_DecisiveQueen`), locale `en` to an
  `English_*` voice id (e.g. `English_expressive_narrator`) — both names
  taken straight from the system-voice catalog in
  [03 — §Speech / Voices](03-minimax-api-reference.md#speech-tts).
* The speech synthesis `voice_setting.language_boost` (auto) when
  long-form narration runs through the async pipeline.

The screenplay view and the timeline both render in the user's UI language
(set by the app shell — see [13 — i18n](13-i18n.md)), but the screenplay's
*content* language is a separate axis. A Korean director working in an
English-localized UI still gets Korean content — `dialogue.text` reads as
Korean and the TTS engine selects a Korean voice. Treat screenplay locale
as **content data**, not UI data.

## (2) Per-shot video prompt engineering

Phase 4 of the pipeline runs M3 again — once per shot — to translate the
director's `Shot.description` plus their chosen camera intent into a
model-ready Hailuo prompt. The output overwrites (or fills) `Shot.prompt`; the
director then edits the prompt before the shot is queued, because Phase 4 is
the only phase that burns paid video credits and they should not be wasted on a
prompt that violates the model's 2000-char cap or fogs a `[Static shot]`.

### What M3 adds (and what the UI must not double-add)

| Shot field            | Source                          | M3's job                                      |
| --------------------- | ------------------------------- | --------------------------------------------- |
| `description`         | director-typed intent           | Refine for visual specificity, keep voice.    |
| `cameraCommands`      | director-picked from menu       | Wrap each as `[Command]`, join correctly.     |
| `prompt`              | (derived)                       | Compose description + `[command]`s + style.   |
| `mode`                | reasoned by M3 OR pinned by user| Decide mode from references + intent.         |
| `promptOptimizer`     | per-shot toggle in UI           | Default `true`; flip to `false` for precision.|

### Camera `[command]` syntax (Hailuo)

Hailuo interprets bracketed imperative verbs in the prompt as in-scene camera
instructions. Lumio engineers them precisely because they are the highest-leverage
tokens in a 2000-char prompt. From the [API reference](03-minimax-api-reference.md#video-generation):

- **Verbs** (case-insensitive, exact spelling): `Truck left`, `Truck right`,
  `Pan left`, `Pan right`, `Push in`, `Pull out`, `Pedestal up`, `Pedestal down`,
  `Tilt up`, `Tilt down`, `Zoom in`, `Zoom out`, `Shake`, `Tracking shot`,
  `Static shot`.
- **Combine inside one bracket** when chained simultaneously, e.g.
  `[Push in, Tilt up]`. Max ~3 commands per bracket.
- **Sequence with the word `then`** for in-scene order, e.g.
  `[Static shot] then [Push in] on her face`.
- **Default to `[Static shot]`** when no intent exists — leaving the bracket
  off yields model-default motion that often breaks a deliberate composition.
- **Direction pairs move the literal phrase**, not a synonym: `[Pan left]`
  and `[Pan right]` are separate verbs; do not collapse them to `[Pan]`. The
  same applies to `[Truck left/right]`, `[Pedestal up/down]`,
  `[Tilt up/down]`, `[Zoom in/out]`.

### Mode is a two-step decision

`Shot.mode` lives in the schema from the moment Phase 2 expands the screenplay,
and look-dev availability can pin it later. Lumio treats it as two passes:

* **Phase 2 (screenplay expansion)** — M3 fills `Shot.mode` with its *best
  hint*. At this point no references exist yet, so the hint favors **t2v**
  unless the screenplay unambiguously calls for a recurring named character
  or a transformation that explicitly needs bracketing frames. The M3
  system prompt in subsection 1 sets this rule.
* **Phase 4 (per-shot video)** — once look-dev has produced character face
  references and key frames, the shot panel re-resolves the mode against
  what is *actually available*:
    * If the shot names a character whose `Character.subjectRefAssetId`
      exists, the mode hard-pins to `s2v` (S2V-01 is the forced model for
      that mode per
      [03 — §Video Generation](03-minimax-api-reference.md#video-generation)).
    * Else if `Shot.keyFrameAssetId` *and* `Shot.lastFrameAssetId` both
      exist, the mode hard-pins to `fl2v`.
    * Else if `Shot.keyFrameAssetId` exists, the mode hard-pins to `i2v`.
    * Else keep `t2v` from Phase 2.

The director can override at any time on the shot panel. A change in
`Character.subjectRefAssetId` therefore re-casts every s2v shot that
references that character — exactly the iteration invariant called out in
the data-model doc (Invariants section).

### Video prompt template (M3 system role)

```text
You translate a director's shot intent into a Hailuo video prompt.

INPUT (per call):
- description:     the director's natural-language intent
- cameraCommands:  a list drawn from the vocabulary below (already chosen)
- mode:            "t2v" | "i2v" | "fl2v" | "s2v"
- hasKeyFrame:     bool — a key frame image will be uploaded
- hasSubjectRef:   bool — a character face reference will be uploaded
- style:           project-level visual style, compiled from `Project.visualDirection` via `compileStyleSuffix()` (`src/lib/style.ts`, ≤110 chars)
- durationSec:     6 | 10
- resolutionLabel: "720P" | "768P" | "1080P"

OUTPUT (reply with JSON only, no prose):
{
  "prompt": string,                   // ≤ 2000 chars; the final Hailuo prompt
  "rationale": string,                // 1 sentence, why this prompt
  "promptOptimizer": bool,            // see rules below
  "mode": "t2v"|"i2v"|"fl2v"|"s2v"
}

RULES:
- The prompt opens with a concrete subject + action in the present tense.
  Example: "A woman in a soaked trench coat pushes through a rain-slicked
  alley, neon signs flickering across her face."
- Append the camera block at the END of the prompt, comma-separated or
  "then"-sequenced if multiple:
      "[Static shot]"
      "[Push in] on her face"
      "[Static shot] then [Push in]"
- Use ONLY the camera vocabulary: Truck left/right, Pan left/right,
  Push in, Pull out, Pedestal up/down, Tilt up/down, Zoom in/out, Shake,
  Tracking shot, Static shot. Never invent verbs.
- For s2v shots, do NOT describe the character's appearance — the model
  reads it from the subject reference image. Refer to the character by
  their role ("the woman", "the detective"), not "Mara" or by appearance.
- For t2v shots with no character, ground the scene with concrete setting,
  lighting, and motion vectors.
- Style line (if provided) goes BEFORE the camera block, separated by a
  period: "..., cinematic 35mm, shallow depth of field."
- Set `promptOptimizer = false` when ANY of:
  • the prompt embeds a specific quotation, on-screen text, or number;
  • the camera has ≥3 moves that must be precise;
  • the director's description already names composition ("dolly-zoom
    on the glass", "locked-off tripod, no camera move");
  • a previous run with optimizer=true distorted the intent.
  Otherwise default `promptOptimizer = true`.
- `mode` is your recommendation but the director may override. Stick to it
  unless the inputs are inconsistent (e.g. hasSubjectRef=true, mode="t2v"
  → upgrade to "s2v").
```

### Video prompt user payload

```text
description: "Mara across the table, rain streaking the window behind her."
cameraCommands: ["Push in"]
mode: "s2v"
hasKeyFrame: false
hasSubjectRef: true
style: "neo-noir, anamorphic, shallow depth of field"
durationSec: 6
resolutionLabel: "1080P"
```

Expected M3 output (a real example, ground-truth):

```jsonc
{
  "prompt": "A woman sits across a small diner table, lit from the side by a flickering neon 'OPEN' sign. Raindrops trace slow paths down the window behind her, distorting the streetlights outside. She looks up without smiling. [Static shot] then [Push in] on her eyes, neo-noir, anamorphic, shallow depth of field.",
  "rationale": "Holds static for one beat to establish geography, then pushes to sell the emotional beat; appearance comes from subject reference so we don't describe it.",
  "promptOptimizer": false,
  "mode": "s2v"
}
```

Note the `promptOptimizer = false` decision: the prompt contains the quoted
`'OPEN'` text and a precise two-step camera move, both of which the optimizer
routinely rewrites away. Lumio's rule of thumb for the precision flag: anytime
the prompt contains literal text, a specific number, or a multi-step camera
sequence, ship `promptOptimizer=false`.

### The 2000-char cap, in practice

The Hailuo API rejects prompts over 2000 chars with `base_resp.status_code`
non-zero (see [error codes](03-minimax-api-reference.md#error-codes)). In
practice Lumio budgets:

- **Description-derived prose**: 1200 chars
- **Camera block**: 200 chars (3 brackets max)
- **Style suffix**: 100 chars
- **Safety headroom**: 500 chars for retries / small edits

M3 is told the budget in the system prompt and is asked to hard-truncate on
the description prose first, not on the camera block, because chopping a move
mid-bracket breaks the model's interpretation.

## (3) Choosing the video MODE from the shot

Mode is reasoned once, when the screenplay becomes a shot. The decision tree is
small enough to encode in M3's instructions and easy to override from the UI:

| Situation                                          | Mode  | What the prompt says               |
| -------------------------------------------------- | ----- | ---------------------------------- |
| Pure motion, no fixed subject, scene-establishing   | `t2v` | Describe subject + setting + light.|
| Animate a key frame (established angle, location)  | `i2v` | Subject description is implicit in the image; prompt describes motion + camera. |
| Define start AND end framing (transformation shot) | `fl2v` | Prompt describes what HAPPENS between the two frames; camera = `[Static shot]` typically. |
| A named character must stay on-model across shots  | `s2v` | Do NOT describe the character; describe their action and surroundings only. |

### Mode-selection prompt (system)

```text
You choose a video mode per shot. Modes correspond exactly to the
Shot.mode enum in docs/04-data-model.md.

DECISION TREE (apply in order):
1. The shot names a recurring named character AND Look-Dev has a
   subjectRefAssetId for that character → "s2v".
2. The director has provided both a first-frame image AND a last-frame
   image for the shot (or has flagged an end-frame intent) → "fl2v".
3. The director has provided a first-frame image only → "i2v".
4. Otherwise → "t2v".

OUTPUT (JSON only):
{
  "mode": "t2v"|"i2v"|"fl2v"|"s2v",
  "reason": string   // ≤ 80 chars, for the shot's "mode hint" tooltip
}

Do not change Shot.cameraCommands here; that is a separate decision.
```

This call is cheap (`temperature: 0.2`, `maxTokens: 256`) and is fired in batch
over all shots in a scene in a single `messages` turn per shot
(or in a multi-shot user message when latency matters less than JSON round-trips).

## (4) Lyrics + voice-design prompting hooks

M3 also drafts two structured text inputs that downstream endpoints consume
verbatim: lyrics for `music-2.6` and the text description for `POST
/voice_design`. The principles are the same — system prompt defines schema,
one example included, locale carried in.

### Lyrics drafting

System (excerpt):

```text
You write original song lyrics for a Lumio project's score.

OUTPUT FORMAT (JSON only, no prose):
{
  "title": string,
  "structure": [
    { "section": "Verse"|"Chorus"|"Bridge"|"Outro", "lines": string[] }
  ],
  "tags": string[]    // 4–8 mood tags for music-2.6 prompt
}

RULES:
- Reply in locale "<LOCALE>".
- Match the screenplay's themes (provided in the user message).
- Verse: 8–12 lines. Chorus: 4–6 lines, repeat-friendly. Bridge: ≤ 4 lines.
- Syllable-per-line target: 6–10. Avoid dense punctuation.
- Lines must be safe (no slurs, no real-person targeting — see error 1026).
```

User:

```text
themes:    "<2–4 sentences from the screenplay>"
locale:    "<en|ko>"
mood:      "<e.g. wistful, hopeful>"
genre:     "<e.g. indie folk, city pop>"
sectionTarget: ["Verse", "Chorus", "Verse", "Chorus", "Bridge", "Chorus"]
```

The returned `structure` is fed straight to `minimax_generate_lyrics`
(`POST /v1/lyrics_generation`) with `mode: "write_full_song"`, or the lyrics
array is passed to `music_generation` directly when fine-grained alignment is
desired. The `tags` array is concatenated into the music prompt as
`"mood: <tag1>, <tag2>, …"`. See [10 — Music](10-music-generation.md).

### Voice design (text → custom voice)

`POST /voice_design` takes a `prompt` describing the desired voice
("a warm, slightly husky female narrator in her 40s, slow cadence") and a
sample of `text` to speak. Lumio uses M3 to *generate* that prompt from a one-line
character brief:

System:

```text
You write a `voice_design` prompt for MiniMax speech-2.8-hd.

OUTPUT FORMAT (JSON only):
{
  "voicePrompt": string,       // ≤ 200 chars, descriptive
  "sampleLine": string,        // ≤ 140 chars, neutral sample text to read
  "tags": string[]             // 3–6 tags, drawn from {warm, husky, breathy,
                               // bright, calm, authoritative, childlike,
                               // elderly, whisper, narration, conversational,
                               // solemn, energetic, dramatic}
}
```

User:

```text
character: { name: "<name>", description: "<age, role, vibe>",
             locale: "<en|ko>" }
```

The output feeds `voice_design`; the resulting `voice_id` is saved into
`Character.voiceId`. See [09 — Speech](09-speech-and-dialogue.md).

## (5) Streaming UX

Lumio surfaces M3 streaming through two UI patterns, mapped to the two
prompt-engineering flows. When streaming is on, every emitted event carries
a uniform `TextDelta { requestId, delta, done }` payload
(`src-tauri/src/minimax/types.rs`) — `requestId` is a fresh uuid minted by
`text::generate` so the webview can demultiplex concurrent streams
(screenplay draft + per-shot prompt + lyrics draft can run in parallel):

| Flow                           | `stream` | UI pattern                          | Why                                    |
| ------------------------------ | -------- | ----------------------------------- | -------------------------------------- |
| Screenplay expansion           | `true`   | "Drafting…" composer pane           | Long output; user watches it appear.   |
| Per-shot prompt engineering     | `true`   | Inline prompt editor with debounce  | Per-shot, low latency.                 |
| Lyrics drafting                | `true`   | Lyrics panel, line-by-line          | Long, structured-as-it-arrives.        |
| Voice design mini-prompt       | `false`  | Settings dialog, fire-and-forget    | Short result, parse JSON synchronously.|
| Mode-selection classifier      | `false`  | Background, per-shot                | Tiny result, parses in one round-trip.|

### Event wire (Rust → webview)

```ts
// src/lib/tauri.ts
onTextDelta(({ requestId, delta, done }) => { ... });

// src-tauri/src/minimax/types.rs
struct TextDelta { request_id: String, delta: String, done: bool }
```

Rust pushes one event per non-empty SSE delta (see the loop in
`src-tauri/src/minimax/text.rs`). The webview buffers deltas per
`requestId` and treats `done: true` (or the absence of further events for ~2 s)
as the close of the stream. If `stream: true` was sent, `generateText` returns
**the request id**, not the body — the body lives only in the event stream.

### Cancellation

Tauri's event system cannot yank a single SSE mid-flight, so cancellation is
implemented by **ignoring** further deltas for a given `requestId`. The Rust
side keeps streaming until `[DONE]` (cheap; the server clamps the request).
Lumio cancels by:

1. The user navigates away or hits `Esc` → set a `cancelled: Set<requestId>`
   flag in the screenplay store.
2. The store drops incoming deltas matching a cancelled id.
3. The final assembled string is discarded.

If `text::generate` is upgraded later to support true cancellation (a
`tokio_util::sync::CancellationToken` plumbed through `generate`), this same
flag becomes the abort signal.

## (6) Structured-output reliability tips

The M3 chat-completion endpoint Lumio calls — `POST /v1/chat/completions`
per [03 — §Text Generation](03-minimax-api-reference.md#text-generation-minimax-m3) —
sends only `model`, `messages`, `max_tokens`, `temperature`, `stream` (see
`src-tauri/src/minimax/text.rs:64–70`). There is **no native JSON mode** and
no `response_format` / JSON-schema parameter to enforce structured output.
M3 is asked to emit screenplay JSON purely through **system-prompt
discipline** (schema block + one example + locale rule), and Lumio treats
the response defensively in the webview. The points below are the recovery
ladder in order from cheapest to most invasive.

1. **Capture the raw text alongside the parse.** Every screenplay-expansion
   response is stored as-is into `Screenplay.rawExpand`
   ([04 — Data Model](04-data-model.md), line 32: *"LLM draft before
   structuring"*). That field is the canonical pre-parse fallback: if JSON
   parsing fails on this attempt, the next attempt can be retried against a
   working draft rather than re-billing the user. It is also the inspector
   a director opens when something looks wrong.

2. **One JSON object, one parse.** Stitch the full delta stream (or the
   non-streaming return string), then run `JSON.parse` exactly once. If
   parse fails, retry once with a stricter reminder appended to the same
   `messages`: the failed assistant turn plus a `user` message saying
   *"Reply with JSON only, no commentary. Begin with `{`, end with `}`."*
   M3 typically recovers in one retry.

3. **Strip code-fence leakage before parsing.** Despite explicit
   "no fences" rules, M3 will occasionally wrap the body in ```json … ```
   fences. A forgiving pre-parse strips a leading ``` or ```json and a
   trailing ``` and only then attempts `JSON.parse`. A trailing prose line
   after the closing brace is permitted, truncated at the last `}`.

4. **Lower the temperature.** Use `temperature: 0.3–0.5` for JSON tasks.
   Per-shot prompt engineering, mode-selection, and voice-design
   descriptions should pin `0.3`. Screenplay expansion is a draft and can
   stay around `0.8`. The Rust side defaults to `1.0`
   ([minimax/text.rs:68](file/src-tauri/src/minimax/text.rs)) — override
   per call when calling `minimax_generate_text`.

5. **One full example in the system prompt > paragraph-of-rules.** The
   highest-yield token you can put in the system role is a single,
   compact, *complete* JSON example. M3 imitates shape; example pays for
   itself in validation pass rate. The screenplay-expansion prompt above
   embeds one scene (Act → Scene → Shot → Dialogue) as the model.

6. **Validate against the TS schema before commit.** The webview validates
   the parsed object against the `Act` / `Scene` / `Shot` /
   `DialogueLine` interfaces from [04 — Data Model](04-data-model.md).
   Shots that fail validation go to a "drafts needing review" section;
   the validated portion is rendered and the rest of the pipeline
   proceeds. Returning a 200 with a malformed screenplay is worse than a
   partial screenplay with a clear error.

7. **Token limits.** M3's 1M context is not a license to send the whole
   project every call. Lumio sends the **current scene** plus the
   project style suffix (compiled from `Project.visualDirection`, see
   [04-data-model.md](04-data-model.md) and `src/lib/style.ts`) when expanding
   further; never the back-catalog of
   clips. Per-shot calls carry the **current shot only** plus one scene
   of context. Phase 2 (whole-screenplay expansion) is the one place
   where a large system prompt is justified.

8. **Sensitive content.** Surface `MiniMaxError::Api { code: 1026, … }`
   (input sensitive) and `1027` (output sensitive, see
   [03 — error codes](03-minimax-api-reference.md#error-codes)) at the
   call site as *"The director's wording needs a small revision — try
   removing …"* with the offending phrase highlighted. Per
   doc-03-line-85 the camera vocabulary itself is safe to keep inside
   `[ … ]`.

### Reliability ladder (the recovery chain)

```mermaid
flowchart TD
  D[M3 returns text] --> R[Persist raw to Screenplay.rawExpand]
  R --> S[Strip fences + JSON.parse]
  S -->|OK| V[Validate against TS schema]
  S -->|Parse fails| R1["Retry 1: append 'JSON only, begin with {' as user"]
  R1 --> S
  V -->|Valid| OK[Commit to project state]
  V -->|Per-shot missing fields| R2["Retry 2: ask M3 to fill missing fields only"]
  R2 --> S
  V -->|Persistent failure after 3 retries| E[Surface a partial screenplay + error toast; rawExpand stays for inspection]
```

## Putting it together: the per-shot prompt-expansion flow

```mermaid
flowchart TB
  subgraph Director UI
    DESC[Shot.description]
    CC[Shot.cameraCommands<br/>from picker]
    MODE_TOGGLE[Shot.mode override<br/>optional]
  end

  subgraph M3 reasoning
    PE[Per-shot prompt engineering<br/>system + user]
    MC[Mode classifier<br/>if not pinned]
  end

  subgraph Hailuo
    R[POST /v1/video_generation<br/>prompt, first_frame?, subject_reference?,<br/>last_frame?, prompt_optimizer]
  end

  DESC --> PE
  CC --> PE
  MODE_TOGGLE -->|pinned| PE
  MODE_TOGGLE -->|absent| MC
  MC --> PE
  PE --> P[Shot.prompt]
  PE --> OP[Shot.promptOptimizer]
  PE --> MO[Shot.mode]
  P --> R
  OP --> R
  MO --> R
  R --> T[Task polling<br/>minimax://video-task]
```

The director stays in the loop between every box — `Shot.prompt` is editable
up until the moment Phase 4 (`minimax_generate_video`) is invoked.

## (3) Pipeline stages — the 4-stage expansion (doc 19)

The single-pass `expandScreenplay` (§1 above) is the fast-path fallback. The
default path is a fixed 4-stage fan-out that produces a richer result
(character cards + music brief) and avoids the 8192-token truncation that
breaks `feature`-length single-pass.

| Stage | Primitive | Input | Output | Stream | maxTokens |
|-------|-----------|-------|--------|--------|-----------|
| 0 | `expandOutline` | scenario, locale, length, mood | `Outline { premise, characters[], acts[] }` | yes | 4096 |
| 1 | `expandCharacter` × N | premise + roster entry | appearance, wardrobe, personality | no | 1024 |
| 2 | `expandAct` × M | premise + characters + act skeleton | flesh `Act` with shots/dialogue | yes | 4096–8192 |
| 3 | `expandMusicBrief` | premise + acts + mood | `MusicBrief { global, perAct[] }` | no | 2048 |

Each stage is a catalog-tracked job (`JobKind::Screenplay`) with cooperative
cancel. The canonical prompt text lives in `src/lib/screenplay.ts`
(`OUTLINE_SYSTEM_PROMPT`, `CHARACTER_SYSTEM_PROMPT`, `ACT_SYSTEM_PROMPT`,
`MUSIC_SYSTEM_PROMPT`). Stage outputs are persisted as partial files
(`outline.json`, `screenplay/acts/<id>.json`, `music_brief.json`) for
idempotent resume.

See [19 — Screenplay Pipeline](19-screenplay-pipeline.md) for the full
design: storage authority model, migration, resume semantics, and UI.

## Cross-references

- Raw endpoint params and field semantics: [03 — MiniMax API Reference](03-minimax-api-reference.md) (sections §Text Generation, §Video Generation).
- Screenplay / shot schema: [04 — Data Model](04-data-model.md) (sections §Screenplay, §Shot).
- Where the calls land in the pipeline: [05 — Movie Pipeline](05-movie-pipeline.md) (phases 2 and 4).
- Integration boundary / streaming event: [02 — Integration Boundary](02-integration-boundary.md).
- Downstream uses of M3 outputs: [08 — Video Generation](08-video-generation.md), [09 — Speech & Dialogue](09-speech-and-dialogue.md), [10 — Music Generation](10-music-generation.md).
