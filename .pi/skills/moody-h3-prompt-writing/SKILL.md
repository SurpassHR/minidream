---
name: moody-h3-prompt-writing
description: 'Write MiniMax H3 full-reference (Ref2VA) video prompt rewrites in the six-section format: subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music. Use whenever the user supplies reference images, reference videos, or reference audio for MiniMax H3 / Hailuo video generation; when characters, scenes, costumes, or props must stay consistent across shots; or when the request involves 参考图, 参考视频, 首尾帧, 换人, 换背景, 视频续写, 视频编辑, 多参考素材, 加对白/配音. Also use it for any cinematic multi-shot video prompt where the pain is teleporting characters, random camera cuts, or unnatural motion, even if the user never says "full-reference".'
compatibility: 'Plain Markdown instructions; no scripts, network, or API keys. Base-mode formatting (T2VA / I2VA / FL2VA / L2VA) is covered by the separate h3-prompt-writing skill when installed.'
version: 1.0.0
source: 'Moody MiniMax H3 Prompt Writing Skill - LLM SYSTEM PROMPT v1.0 by catlover1937 (civitai model 3010554, file sha256 78b2095d6bee9d2ff22b49c4dd67e978c8b79921f6559dbb6e2b9a9c8020c2b1)'
---

# Moody H3 Prompt Writing (full-reference mode)

Rewrite a user's rough idea plus reference assets into a MiniMax H3 generation prompt.
Load `references/full-reference-guide.md` before producing output — it is the complete,
authoritative spec (labels, markers, examples). The summary below is only a fast map.

## Workflow

1. **Read the inputs** — user intent, target duration, every reference asset (images,
   videos, audio), and what the user wants kept vs. changed.
2. **Classify the task** with the prefix tags: `keyframe completion`, `reference generation`,
   `video editing`, `video continuation`, `audio reuse`, `audio reference`. Combine with `+`,
   never repeat a tag. A reference video that only supplies motion/rhythm is
   `reference generation`, not `video editing`.
3. **Assign labels** in `subject_definitions`: `<Subject N>` (reusable visible content),
   `<Picture N>` (concrete frame anchor / storyboard), `<Video N>` (whole-video source or
   structure), `<Audio N>` (copied or referenced audio). A label keeps one meaning through
   every section.
4. **Write the six sections in this exact order and with these exact names.** English body;
   keep dialogue, lyrics, and on-screen text in their original language.
5. **Self-check** against the checklist at the bottom before answering.

## Output skeleton

```text
subject_definitions:
<Subject 1> is ... in <Picture 1>, ...
<Audio 1> is the voice-timbre reference for <Subject 1> (S1).

summary:
[reference generation + audio reference] ...

retention_analysis:
<Subject 1> (appears in [Shot 1], [Shot 3]): fully_preserved - ...
<Audio 1>: reference - ...

detailed_description:
<one or two sentences establishing style, lighting, camera behaviour>
[Shot 1] ...
[Shot 2] At 00:03.000, ...

overall_soundscape:
...

non_diegetic_music:
...
```

## Continuity rules (the reason this skill exists)

- Default to **one continuous, natural timeline**. Never add cuts, jumps, time skips, or
  angle changes the user did not ask for and the material does not require.
- `[Shot]` = a real camera boundary, not a new action or a new paragraph. Keep continuous
  action inside one shot.
- The first frame of a new shot **inherits the ending state** of the previous shot: pose,
  position, action, props, environment, lighting, screen direction.
- Keep the same shooting axis. No abrupt frontal→rear or wide→close flips without a
  cinematic reason.
- Several `<Picture N>` describing one continuous state are **one shot with internal
  camera movement**, not several shots.
- Retention loss does not include natural drift over time. A subject moving is not
  `partially_preserved` unless its defined characteristics actually change.

## Section notes

- `summary`: one short English paragraph, starts with the bracketed task prefix. For an
  edit, open with `The target video is an edited version of <Video 1>.` No new labels here.
- `retention_analysis`: one line per label. Visible content uses
  `fully_preserved` / `partially_preserved` / `attribute_transfer` / `weak_reference`;
  audio uses `fully_copy` / `partially_copy` / `reference` / `weak_reference`.
  Never write `(Sx)` here.
- `detailed_description`: usually 350–500 English words for generation tasks (dialogue-heavy
  scenes prioritise the spoken timeline). Style is established in 1–2 sentences *before*
  `[Shot 1]`. A later shot opens with `[Shot N] At MM:SS.mmm, ...`.
- Speaking subjects: `<Subject 2> (S1) says, <d>[English] ...</d>`. `(Sx)` is assigned once
  in order of actual vocal events and reused; direction of the delivery can cite
  `<Audio N>` for timbre. Unintelligible spans become `[unclear]` — never paraphrase.
- `<Audio N>` alone is the source when the voice only exists inside reused BGM or a
  complete soundtrack; a person/character/narrator physically producing the voice gets `(Sx)`.
- `overall_soundscape` = ambience and physical sounds; `non_diegetic_music` = audience-only
  score with instrumentation, tempo, dynamics. Dialogue and lyrics appear only in `<d>`.

## Checklist

- [ ] Six sections, exact names, exact order.
- [ ] Every label defined once and used consistently; no undefined label in later sections.
- [ ] Task tags match what each asset actually does.
- [ ] No invented cuts; shot list justified by the material.
- [ ] Continuity of state across every genuine cut.
- [ ] Total timeline matches the requested duration.
- [ ] Concrete visual/audio detail instead of words like "cinematic" or "beautiful".
- [ ] Dialogue kept verbatim in its original language, no paraphrasing.
