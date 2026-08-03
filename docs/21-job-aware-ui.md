# 21 — Look-Dev Job Reattachment, Scaffolded Inputs, Next-Step Affordance

> **세 가지 시스템 패턴의 실제 해결 설계.**
>
> 2026-06-30 audit(`docs/designs/ui-audit/report.html`)에서 추출한 상위 3개 패턴의 **남은 빈 곳**만 다룹니다. 이미 해결된 부분(전역 jobs store, screenplay의 useExpand)은 §0에서 정확히 명시하고, 이 문서는 그 위에 무엇을 얹을지만 정의합니다.
>
> **작성일:** 2026-07-01
> **상태:** 설계 (구현 전)

---

## 0. 무엇이 이미 있고, 무엇이 비었는가 (2026-06-30 현재 사실관계)

audit이 짚은 세 패턴을 그대로 적용하기 전에, **이미 구현된 인프라**를 정확히 확인합니다. **그 위에 무엇이 비어있는지**가 진짜 설계 대상입니다.

### 0.1 전역 진행 상태 — 이미 80% 해결됨

`src/stores/jobs.ts` (이미 존재, docs/18 §6 참조)는 Rust `minimax://job` 카탈로그를 Zustand로 미러링합니다. **모듈-레벨 subscription 1회**가 모든 이벤트를 받으므로 라우트 이동과 무관하게 살아남습니다.

페이지-로컬 `useState(busy)`는 **useJobs selector + useEffect로 derive**됩니다:

| 라우트 | selector | 재부착 위치 | 한계 |
|---|---|---|---|
| `music.tsx:79-95` | `liveJob` (kind: music/lyrics, project match) | ✅ useEffect `[liveJob]` | — |
| `voices.tsx:86-103` | `liveSpeech` (lineId extra match) | ✅ useEffect `[liveSpeech]` | — |
| `render.tsx:62-76` | `renderJob` (kind: render) | ✅ useEffect + outputPath derive | — |
| `shots.tsx:129-164` | `useVideoJobCatalogSync` (직접 mutate/persist) | ✅ useEffect `[videoJobs]` | — |
| `screenplay.tsx:72-79` | `useExpand` (Zustand, 모듈-레벨) | ✅ phase/stages 자체가 live | `liveDraft`만 inFlightRef 기반 — **확장 중 1회 unmount 시 손실 가능** |
| **`lookdev.tsx:206, 492`** | ❌ **useJobs 미사용, 순수 `useState(false)`** | **❌ 없음** | **다른 라우트에서 생성 시작 → 돌아왔을 때 silent** |

**실제 남은 빈 곳:**
1. **`lookdev.tsx`** — 캐릭터 face/장소 cover 생성 시 `busy` state가 라우트 이동과 함께 손실, 카탈로그 재부착 없음.
2. **screenplay `liveDraft`** — `inFlightRef`가 페이지-로컬. 1차 finding (audit report §05)에서 "다시 돌아왔을 때 stuck 또는 리셋"이 가능한 부분. 다만 useExpand의 `outlineBuffer`/`actBuffers`는 모듈-레벨이므로 **buffer 자체는 살아남고**, 표시만 0이 될 수 있음 — 실제 사용자 영향은 작음.

**따라서 §1의 진짜 작업은 lookdev 마이그레이션 한 곳입니다.**

### 0.2 Scaffolding — 이미 부분 표준화됨

`src/lib/lookdev-brief.ts` (이미 존재):
- `AGE_BANDS`, `BUILD_TAGS`, `GENDER_PRESENTATIONS`, `HAIR_LENGTHS`, `HAIR_COLORS`, `EYE_COLORS`, `FEATURE_CHIPS` — 캐릭터 6 차원
- `WEATHER_TAGS`, `ATMOSPHERE_CHIPS`, `TOD_DESCRIPTOR` — 장소 차원
- `compileLocationBrief(state)`, `compileCharacterShotBrief(char)` — chip → prompt 절 컴파일러

`src/lib/music-prompt.ts` (이미 존재):
- `MoodChip` (12), `GenreChip` (7) — 음악 차원
- `compileMusicPrompt({...})` — chip + scene + tempo → prompt

**이 둘은 같은 패턴(chip + 컴파일된 prompt 절)을 구현하지만 코드가 분산되어 있습니다.** 룩데브의 `ScaffoldRow`(lookdev.tsx:164-170)도 그 자체는 룩데브 전용입니다.

**실제 남은 빈 곳:**
1. music/voices/style/screenplay의 자유 텍스트 입력은 scaffolding이 **없음**. 즉 룩데브의 패턴을 다른 페이지로 **확장**하는 것이 과제.
2. 룩데브의 ScaffoldRow 자체도 페이지 안에 인라인 — 다른 페이지에서 import할 수 있는 표준 컴포넌트 아님.

**따라서 §2의 작업은 (a) ScaffoldRow를 일반화한 `<ScaffoldField />` 추출, (b) 4개 페이지에 적용, (c) 공유 chip vocabulary 디렉토리 신설.**

### 0.3 다음 단계 CTA — 진짜 novel

audit이 짚은 대로, "성공 후 다음 단계" 가시화가 7개 라우트에 일관되게 부재합니다. **기존 인프라 없음**. 이건 진짜로 새로 만드는 영역입니다.

**따라서 §3이 가장 핵심 — pipeline stage 그래프 + `<NextStepFooter />` 표준 컴포넌트.**

---

## 1. PATTERN 1 — lookdev.tsx jobs 마이그레이션 (실제 빈 곳 한 곳)

### 1.1 변경 범위

`src/routes/lookdev.tsx`의 2개 `useState(busy)`를 jobs 카탈로그로 교체:

| 위치 | 현재 | 교체 |
|---|---|---|
| `CharacterCard` `:206` | `const [busy, setBusy] = useState(false);` | `const busyJob = useJobs((s) => findActiveJob(s, "image", project.id, { ref: "lookdev-character", characterId: character.id }));` |
| `LocationsSection` `:492` | `const [busy, setBusy] = useState(false);` | `const busyJob = useJobs((s) => findActiveJob(s, "image", project.id, { ref: "lookdev-location" }));` |

### 1.2 신규 selector: `findActiveJob`

기존 `selectActiveUnread`, `findJobByTaskId`, `findJobByRequestId` 패턴을 따릅니다.

```ts
// src/stores/jobs.ts에 추가

/**
 * Find a specific active job by kind, project, and arbitrary refs (e.g.
 * character id, line id). Returns the Job or null. Reattaches after route
 * remount: subscribing to this selector inside a component re-runs when
 * the catalog mutates, which restores the busy state.
 */
export function findActiveJob(
  state: JobsState,
  kind: JobKind,
  projectId: string,
  refs: Record<string, string> = {},
): Job | null {
  for (const id of state.order) {
    const j = state.byId[id];
    if (!j) continue;
    if (j.kind !== kind) continue;
    if (j.status !== "queued" && j.status !== "running") continue;
    if (j.refs.projectId !== projectId) continue;
    let match = true;
    for (const [k, v] of Object.entries(refs)) {
      if (j.refs.extra?.[k] !== v) { match = false; break; }
    }
    if (match) return j;
  }
  return null;
}
```

**중복 제거:** music/voices/render의 inline `for` selector는 `findActiveJob`로 통합 가능. 이 PR과 함께 정리:

| 라우트 | inline selector (lines) | 통합 |
|---|---|---|
| `music.tsx:79-92` | 14 lines | `useJobs((s) => findActiveJob(s, "music", id))` + `findActiveJob(s, "lyrics", id)` |
| `voices.tsx:86-100` | 15 lines | `useJobs((s) => findActiveJob(s, "speech", id, { lineId }))` |
| `render.tsx:62-70` | 9 lines | `useJobs((s) => findActiveJob(s, "render", id))` |

`useEffect(() => { setBusy(!!busyJob); }, [busyJob])` 도 단순화 가능 — `busy = !!busyJob`로 derive.

**이 PR은 (a) lookdev에 신규 selector 적용, (b) music/voices/render의 inline selector를 같은 selector로 통일 — 총 4개 라우트, ~50줄 감소.**

### 1.3 screenplay `liveDraft` (작은 보강)

screenplay.tsx의 `liveDraft` derive는 `outlineBuffer`/`actBuffers`(모듈-레벨 useExpand)가 살아남으므로 **buffer는 보존**되지만, 표시만 0이 되는 케이스. 해결책:

- `useExpand`에서 `outlineBuffer`/`actBuffers`를 직접 구독하는 selector를 페이지에서 읽기. 현재는 `phase === "outline" && outlineBuffer` 같은 조건으로 derive하지만, buffer가 모듈-레벨이라 navigate-back 시 그대로 존재함.
- 별도 보강 불필요할 가능성 큼 — **사용자 테스트로 확인 후 결정**.

### 1.4 변경 파일 요약 (PATTERN 1)

| 파일 | 변경 | 라인 |
|---|---|---|
| `src/stores/jobs.ts` | `findActiveJob` selector 추가 | +20 |
| `src/routes/lookdev.tsx` | CharacterCard, LocationsSection의 `useState(busy)` → `findActiveJob` | -10 / +10 |
| `src/routes/music.tsx` | inline 14-line selector → `findActiveJob` × 2 | -10 / +5 |
| `src/routes/voices.tsx` | inline 15-line selector → `findActiveJob` | -10 / +3 |
| `src/routes/render.tsx` | inline 9-line selector → `findActiveJob` | -7 / +2 |
| `src/stores/jobs.ts` (테스트) | `findActiveJob` 단위 테스트 | 신규 ~50 |

---

## 2. PATTERN 2 — `<ScaffoldField />` 표준화 + 4개 페이지 확장

### 2.1 목표

룩데브의 ScaffoldRow(6행 토글)를 일반화하여 **4개 페이지(music/voices/style/screenplay)에서 같은 UX**를 제공.

### 2.2 신규: `src/components/scaffold-field.tsx`

룩데브의 ScaffoldRow(lookdev.tsx:164-170)와 chip toggle 패턴을 일반화.

```tsx
// src/components/scaffold-field.tsx (신규)

export interface ScaffoldOption<T extends string = string> {
  value: T;
  /** i18n 키, ko/en 자동 적용 */
  labelKey: string;
  /** chip이 prompt에 추가하는 절 (예: "tense", "whispered", "intimate") */
  clause: string;
  /** 그룹 (예: location의 interior/exterior은 같은 group) */
  group?: string;
}

interface ScaffoldFieldProps<T extends string> {
  label: string;
  options: readonly ScaffoldOption<T>[];
  selected: readonly T[];
  /** 최대 선택 수 (예: 음악 mood는 3) — 초과 시 oldest swap */
  max?: number;
  /** 단일 vs 다중 (default true) */
  multi?: boolean;
  onChange: (next: T[]) => void;

  /** 컴파일된 절 (read-only 미리보기, 선택에 따라 동적 갱신) */
  preview?: string;

  /** display 모드:
   *  - "toggle": 기본 접힘, "빠른 설정" 버튼으로 펼침 (룩데브 캐릭터 카드)
   *  - "inline": 항상 펼침, 페이지 직접 통합 (룩데브 장소, 음악 mood)
   *  - "compact": 1-row wrap, 좁은 영역 (voices direction, scene direction)
   */
  mode?: "toggle" | "inline" | "compact";
  disabled?: boolean;
}

export function ScaffoldField<T extends string>({ ... }: ScaffoldFieldProps<T>) { ... }
```

**UI (3가지 mode):**

```
[toggle]  룩데브 캐릭터 카드
┌─ 이름 ──────────────┐
│  [빠른 설정]  ← 클릭  │
├────────────────────┤
│ 연령대              │
│ [10대][20대][30대·]  │
│ 체형                │
│ [마른][보통][통통·]  │
└────────────────────┘

[inline]  음악 mood
┌─ 무드 (3/3) ───────────────┐
│ [긴장감][몽환][친밀] [우울·]│
│ [웅장·][로맨틱·]            │
├─ 미리보기 ────────────────┤
│ tense, dreamy, intimate   │
└────────────────────────────┘

[compact]  voices/scene direction
[속삭임] [외침] [단조] [따뜻] [차가움·] [밝은·]
```

### 2.3 신규: `src/lib/scaffolds/` — 공유 chip vocabulary

룩데브와 music-prompt의 vocabulary를 일반화 + 신규 vocabulary 추가.

**기존 마이그레이션:**
- `lookdev-brief.ts`의 `AGE_BANDS`, `BUILD_TAGS`, `GENDER_PRESENTATIONS`, `HAIR_LENGTHS`, `HAIR_COLORS`, `EYE_COLORS`, `FEATURE_CHIPS` → `scaffolds/character.ts` (ScaffoldOption[] 형태로 re-export)
- `music-prompt.ts`의 `MOOD_CHIPS`, `GENRE_CHIPS` → `scaffolds/music-mood.ts`, `music-genre.ts`
- `lookdev-brief.ts`의 `WEATHER_TAGS`, `ATMOSPHERE_CHIPS` → `scaffolds/location.ts`

**신규:**
- `src/lib/scaffolds/voice-direction.ts` — 8개 (whisper, shout, monotone, warm, cold, breathy, energetic, calm)
- `src/lib/scaffolds/scene-direction.ts` — 6개 (static, dynamic, slow, fast, dramatic, intimate)
- `src/lib/scaffolds/style-mood.ts` — 8개 (lookdev의 FEATURE_CHIPS와 style mood 통합)

```
src/lib/scaffolds/
├── index.ts              # re-exports
├── character.ts          # AGE_BANDS, BUILD_TAGS, GENDER, HAIR, EYE, FEATURE
├── location.ts           # WEATHER, ATMOSPHERE, TOD, INTERIOR
├── music-mood.ts         # 12 moods (긴장감, 몽환, ... — from MOOD_CHIPS)
├── music-genre.ts        # 7 genres
├── voice-direction.ts    # 8 (NEW)
├── scene-direction.ts    # 6 (NEW)
└── style-mood.ts         # 8 (NEW — FEATURE_CHIPS + style mood)
```

**호환:** 기존 `insertPhrase`, `compileLocationBrief`, `compileCharacterShotBrief`, `compileMusicPrompt`는 그대로 두고, scaffolds/*는 **UI vocabulary만** 제공. 컴파일 로직은 각 도메인의 기존 함수가 담당.

### 2.4 적용 매트릭스

| 화면 | 현재 | 교체 | mode |
|---|---|---|---|
| `lookdev.tsx` 캐릭터 | ScaffoldRow × 6 (인라인) | `<ScaffoldField mode="toggle" />` × 6 | toggle |
| `lookdev.tsx` 장소 | 인라인 6행 + slider 2개 | `<ScaffoldField mode="inline" />` | inline |
| `music.tsx` mood | `<Badge>` chip + 수동 toggleChip | `<ScaffoldField max={3} mode="inline" />` | inline |
| `music.tsx` genre | `<Badge>` chip | `<ScaffoldField max={2} mode="inline" />` | inline |
| `voices.tsx` direction | (현재 없음, characterId만) | `<ScaffoldField mode="compact" source="voice-direction" />` (신규 필드) | compact |
| `style.tsx` mood | 자유 tag input | `<ScaffoldField mode="inline" source="style-mood" />` + 자유 추가 fallback | inline |
| `screenplay.tsx` scene.direction | (현재 빈 필드, 미사용) | `<ScaffoldField mode="compact" source="scene-direction" />` | compact |

### 2.5 변경 파일 요약 (PATTERN 2)

| 파일 | 변경 |
|---|---|
| `src/components/scaffold-field.tsx` | 신규: 표준 컴포넌트 (3 mode) |
| `src/lib/scaffolds/*` | 신규: 7개 vocabulary 파일 |
| `src/lib/lookdev-brief.ts` | scaffolds/character.ts, location.ts로 re-export (기존 함수 유지) |
| `src/lib/music-prompt.ts` | scaffolds/music-mood.ts, music-genre.ts로 re-export (기존 함수 유지) |
| `src/i18n/locales/ko.json`, `en.json` | `scaffold.*` 키 추가 (~60개) |
| `src/routes/lookdev.tsx` | ScaffoldRow → ScaffoldField |
| `src/routes/music.tsx` | chip → ScaffoldField |
| `src/routes/voices.tsx` | (compact) direction 필드 + ScaffoldField 추가 |
| `src/routes/style.tsx` | mood 자유 입력 → ScaffoldField inline |
| `src/routes/screenplay.tsx` | SceneCard의 direction → ScaffoldField compact |

---

## 3. PATTERN 3 — `<NextStepFooter />` + Pipeline Stage Graph (가장 novel)

### 3.1 문제

7개 라우트(shot/music/voices/screenplay/style/lookdev/render)의 성공 상태에서 "다음에 무엇을 해야 하는지"가 일관되게 부재합니다. `docs/05-movie-pipeline.md`에는 8단계 파이프라인이 정의되어 있고, `docs/18-background-jobs.md`에는 job kind가 정의되어 있는데, **UI는 이 둘을 연결하지 않습니다**.

### 3.2 신규: `src/lib/pipeline-stages.ts`

```ts
import type { Project } from "@/lib/project";

export type PipelineStageId =
  | "style"        // 비주얼 디렉션
  | "references"   // 캐릭터/장소
  | "screenplay"   // 각본
  | "shots"        // 비디오
  | "voices"       // 대사
  | "music"        // 음악
  | "timeline"     // 편집
  | "render";      // 렌더

export interface PipelineStage {
  id: PipelineStageId;
  path: string;
  titleKey: string;                 // "nav.style" 등
  icon: string;
  /** "이 단계 후 자연스럽게 가는 다음 단계들" — 보통 1-3개 */
  next: readonly PipelineStageId[];
  /** 이 단계가 완료된 것으로 간주되는 조건 */
  isComplete: (project: Project) => boolean;
}

export const PIPELINE: readonly PipelineStage[] = [
  { id: "style",      path: "/style",      titleKey: "nav.style",      icon: "Palette",
    next: ["references", "screenplay"] as const,
    isComplete: (p) => p.stylePresetId !== undefined || p.visualDirection.medium !== "cinematic" },
  { id: "references", path: "/references", titleKey: "nav.references", icon: "Images",
    next: ["screenplay"] as const,
    isComplete: (p) => p.lookDev.characters.length > 0 },
  { id: "screenplay", path: "/screenplay", titleKey: "nav.screenplay", icon: "ScrollText",
    next: ["shots", "voices", "music"] as const,
    isComplete: (p) => p.screenplay.acts.length > 0 && p.screenplay.acts.every(a => a.scenes.length > 0) },
  { id: "shots",      path: "/shots",      titleKey: "nav.shots",      icon: "Video",
    next: ["timeline"] as const,
    isComplete: (p) => p.screenplay.acts.flatMap(a => a.scenes).flatMap(s => s.shots).some(s => s.status === "ready") },
  { id: "voices",     path: "/voices",     titleKey: "nav.voices",     icon: "Mic",
    next: ["timeline"] as const,
    isComplete: (p) => p.screenplay.acts.flatMap(a => a.scenes).flatMap(s => s.dialogue).some(d => !!d.audioAssetId) },
  { id: "music",      path: "/music",      titleKey: "nav.music",      icon: "ListMusic",
    next: ["timeline"] as const,
    isComplete: (p) => p.assets.some(a => a.kind === "audio-music") },
  { id: "timeline",   path: "/timeline",   titleKey: "nav.timeline",   icon: "Film",
    next: ["render"] as const,
    isComplete: (p) => (p.timeline?.tracks?.length ?? 0) > 0 && p.timeline!.tracks.some(t => t.clips.length > 0) },
  { id: "render",     path: "/render",     titleKey: "nav.render",     icon: "MonitorPlay",
    next: [] as const,
    isComplete: () => false }, // terminal
];

/** 프로젝트의 pipeline 진행률 (0..1) */
export function pipelineProgress(project: Project): { done: number; total: number; ratio: number } {
  const total = PIPELINE.length;
  const done = PIPELINE.filter(s => s.isComplete(project)).length;
  return { done, total, ratio: done / total };
}

/** 현재 stage 이후의 미완료 stage들 */
export function nextUnfinishedStages(project: Project, current: PipelineStageId): PipelineStage[] {
  const stage = PIPELINE.find(s => s.id === current);
  if (!stage) return [];
  return stage.next
    .map(id => PIPELINE.find(s => s.id === id)!)
    .filter(s => !s.isComplete(project));
}
```

### 3.3 신규: `<NextStepFooter />`

```tsx
// src/components/next-step-footer.tsx (신규)

interface NextStepFooterProps {
  currentStage: PipelineStageId;
  project: Project;
  /** 표시 트리거:
   *  - "always": 항상 (음악 track list, voices)
   *  - "completed": 현재 stage가 isComplete일 때만 (screenplay READY, lookdev 캐릭터 추가 후)
   *  - "succeeded": 직전 작업 succeeded jobs 카탈로그 확인 시
   */
  trigger?: "always" | "completed" | "succeeded";
  maxCards?: number; // default 3
}

export function NextStepFooter({ currentStage, project, trigger = "completed", maxCards = 3 }: NextStepFooterProps) {
  const stage = PIPELINE.find(s => s.id === currentStage);
  if (!stage) return null;

  if (trigger === "completed" && !stage.isComplete(project)) return null;

  const unfinished = nextUnfinishedStages(project, currentStage).slice(0, maxCards);
  if (unfinished.length === 0) return null;

  return (
    <div className="mt-4 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">다음 단계</h3>
        <span className="text-xs text-muted-foreground">파이프라인의 {stage.id} 이후</span>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {unfinished.map(s => (
          <NextStepCard key={s.id} stage={s} project={project} />
        ))}
      </div>
    </div>
  );
}
```

**UI:**
```
┌─ 다음 단계 ──────────────────────────────────────┐
│ ┌──────────────────┐ ┌──────────────────┐       │
│ │ 🎬 샷 24개 생성  │ │ 🎤 대사 48개 합성│       │
│ │ 미완료 · 즉시 시작│ │ 미완료 · 즉시 시작│       │
│ │ [열기 ›]         │ │ [열기 ›]         │       │
│ └──────────────────┘ └──────────────────┘       │
└─────────────────────────────────────────────────┘
```

### 3.4 신규: `<HeaderPipelineIndicator />`

헤더 우측에 프로젝트의 pipeline 진행률 표시. `JobIndicator`(§1.2.4)와 별개 — 이건 "지금 작업 중"이 아니라 "지금까지 어디까지 왔는지".

```tsx
// src/components/header/header-pipeline-indicator.tsx (신규)

export function HeaderPipelineIndicator() {
  const current = useProjects((s) => s.current);
  if (!current) return null;
  const { done, total, ratio } = pipelineProgress(current);
  return (
    <div className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground"
         title={`파이프라인 ${done}/${total} 단계 완료`}>
      <Film className="h-3 w-3" />
      <span className="tabular-nums font-medium">{done}/{total}</span>
      <div className="h-1 w-8 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary" style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}
```

**AppShell 헤더 통합:** `[HeaderPipelineIndicator] [HeaderJobIndicator] [TokenBadge]` 순.

### 3.5 적용 매트릭스

| 화면 | 위치 | trigger | 다음 단계 derive |
|---|---|---|---|
| `screenplay.tsx` READY view | synopsis card 아래 | completed | shots, voices, music (3개) |
| `music.tsx` | TrackLibrary 아래 | always | timeline (1개) |
| `voices.tsx` | 페이지 하단 (전체) | always | timeline (1개) |
| `shots.tsx` | 페이지 하단 (전체) | always | timeline (1개) |
| `style.tsx` | save 후 | completed | references, screenplay (2개) |
| `lookdev.tsx` | 캐릭터 추가 카드 아래 | completed | screenplay (1개) |
| `render.tsx` | 결과 표시 후 | completed | (terminal — footer 생략) |

### 3.6 변경 파일 요약 (PATTERN 3)

| 파일 | 변경 |
|---|---|
| `src/lib/pipeline-stages.ts` | 신규: PIPELINE 상수 + isComplete predicates + helpers |
| `src/components/next-step-footer.tsx` | 신규: 다음 단계 푸터 |
| `src/components/header/header-pipeline-indicator.tsx` | 신규: 헤더 진행률 |
| `src/components/app-shell.tsx` | 헤더에 HeaderPipelineIndicator 추가 |
| `src/routes/screenplay.tsx` | READY view에 `<NextStepFooter />` |
| `src/routes/music.tsx` | TrackLibrary 아래 footer |
| `src/routes/voices.tsx` | 페이지 하단 footer |
| `src/routes/shots.tsx` | 페이지 하단 footer |
| `src/routes/style.tsx` | save 후 footer |
| `src/routes/lookdev.tsx` | 캐릭터/장소 추가 후 footer |
| `src/i18n/locales/ko.json`, `en.json` | `pipeline.stage.*`, `nextStep.*` 키 추가 |

---

## 4. 세 메커니즘의 통합

```
                  useJobs (전역 카탈로그)
                  useExpand (screenplay 전역)
                  useProjects (전역)
                          │
        ┌─────────────────┼─────────────────┐
        ▼                 ▼                 ▼
   PATTERN 1         PATTERN 2         PATTERN 3
   lookdev 마이그     ScaffoldField    NextStepFooter
   + music/voices/   4개 페이지로     7개 페이지
   render selector   확장
   통일
```

**상호작용:**
1. 사용자가 `lookdev`에서 캐릭터 face 생성 시작 → jobs 카탈로그에 upsert → `findActiveJob` selector 반환 → CharacterCard 버튼 disabled (진행률).
2. 생성 완료 → `JobStatus = succeeded` → `<NextStepFooter trigger="completed">` 자동 활성화 → "각본으로 ›" CTA 노출.
3. 사용자가 다음 단계 클릭 → 라우트 이동, jobs 카탈로그 상태 보존, HeaderJobIndicator는 다른 활성 작업 표시.

**변경 없는 것:**
- `useJobs` API 자체, `Job`/`JobStatus`/`JobKind` 타입 — 변경 없음
- `<NotificationBell />`, `<JobToast />` — 변경 없음 (역할 분리)
- `viewTargetFor()` — 변경 없음
- `useExpand` — 변경 없음

---

## 5. 구현 순서

의존성: 파이프라인 그래프(`pipeline-stages.ts`)는 다른 컴포넌트보다 먼저. 그리고 데이터 → 컴포넌트 → 페이지 순.

### Phase A — Foundation (데이터/모델)

1. `src/lib/pipeline-stages.ts` 작성 + isComplete predicates 8개 정의
2. `src/stores/jobs.ts` `findActiveJob` selector 추가
3. 단위 테스트: `isComplete` 8개, `findActiveJob` 4종

### Phase B — Core Components (재사용 가능한 부품)

4. `src/components/scaffold-field.tsx` 작성 (3 mode: toggle/inline/compact)
5. `src/components/next-step-footer.tsx` 작성
6. `src/components/header/header-pipeline-indicator.tsx` 작성
7. `src/lib/scaffolds/*` 7개 vocabulary 작성 + 기존 lookdev-brief/music-prompt re-export

### Phase C — Page-by-Page Migration (한 번에 한 라우트)

8. `lookdev.tsx` — (a) `useState(busy)` → `findActiveJob` (§1), (b) ScaffoldRow → ScaffoldField (§2), (c) NextStepFooter (§3) — **가장 큰 PR, 3개 동시**
9. `music.tsx` — (a) `findActiveJob` 통일, (b) ScaffoldField, (c) NextStepFooter
10. `voices.tsx` — (a) `findActiveJob` 통일, (b) direction ScaffoldField, (c) NextStepFooter
11. `render.tsx` — (a) `findActiveJob` 통일, (b) NextStepFooter (terminal — 생략 가능)
12. `style.tsx` — (a) mood ScaffoldField, (b) NextStepFooter
13. `screenplay.tsx` — (a) scene direction ScaffoldField, (b) NextStepFooter
14. `shots.tsx` — (a) NextStepFooter
15. AppShell에 HeaderPipelineIndicator 추가
16. i18n ko/en `scaffold.*`, `pipeline.stage.*`, `nextStep.*` 키 추가

### Phase D — Verification

17. `bun run typecheck`
18. `bun run build`
19. `cargo check --manifest-path src-tauri/Cargo.toml`
20. 단위 테스트 (pipeline-stages, scaffolds, jobs selectors)
21. E2E: lookdev 캐릭터 face 생성 시작 → 다른 라우트로 이동 → 돌아와서 busy 상태 유지 확인
22. i18n 누락 키 grep

---

## 6. 호환성 / 마이그레이션

### 6.1 Breaking changes (내부 state만)

- **4개 페이지의 `useState(busy)` 제거** (music/voices/render/lookdev) → `findActiveJob` selector. 외부 API 영향 없음.
- `lookdev-brief.ts`의 `ScaffoldRow` (페이지 내부 헬퍼)는 유지. 새 ScaffoldField와 공존, 점진적 마이그레이션 가능.

### 6.2 새 i18n 키

약 100개 추가:

```
scaffold.character.age, scaffold.character.build, ... (각 chip 라벨)
scaffold.location.weather.fog, scaffold.location.atmosphere.lonely, ...
scaffold.music.mood.tense, scaffold.music.mood.dreamy, ... (12 + 7)
scaffold.voiceDirection.whisper, ... (8)
scaffold.sceneDirection.static, ... (6)
scaffold.styleMood.romantic, ... (8)
pipeline.stage.style, pipeline.stage.references, ... (8)
nextStep.title, nextStep.subtitle, nextStep.openAction, nextStep.completed
```

### 6.3 기존 API 보존

- `useJobs((s) => ...)` selectors: 모두 호환
- `Job`, `JobStatus`, `JobKind` 타입: 변경 없음
- `<NotificationBell />`, `<JobToast />`, `<JobListItem />`: 변경 없음
- `useExpand` API: 변경 없음

---

## 7. 측정 가능한 성공 기준

| 항목 | 측정 |
|---|---|
| `useState(busy)` in page routes | 6개 → 0개 (전부 useJobs로) |
| Selector 코드 중복 | music/voices/render inline 38줄 → 0 |
| 자유 텍스트 only input | 4개 페이지 (music/voices/style/screenplay) → 0 |
| ScaffoldField 적용 | 5개 페이지 (lookdev/music/voices/style/screenplay) |
| NextStepFooter 적용 | 6개 라우트 (terminal render 제외) |
| 진행 상태 손실 | lookdev 캐릭터 face 생성 중 라우트 이동 → 돌아왔을 때 busy 유지 (이전: false로 리셋) |
| 다음 단계 가시성 | 신규 사용자가 성공 후 "다음에 무엇?" 3초 안에 footer에서 인지 |

---

## 8. 디자인 토큰

기존 OKLCH 토큰 그대로 사용 (변경 없음):
- primary: `oklch(0.55 0.22 285)` violet
- destructive: `oklch(0.58 0.24 27)` red
- success: `oklch(0.62 0.17 150)` green
- card / card-foreground / border / muted: 기존 shadcn primitives

세 컴포넌트 모두 기존 토큰 위에서 동작. **새 색/모양 도입 없음**.

---

## 9. 열린 질문 (구현 전 결정 필요)

1. **`isComplete` predicate 정의** — 각 stage의 정확한 정의가 도메인 의존적. screenplay는 "act 1+ 존재 AND scene 1+ 존재" vs "모든 shot 생성" 등 trade-off. **이게 §3의 모든 시각적 결과에 영향.**
2. **`<NextStepFooter />`의 `trigger` 정책** — voices는 48 line마다 footer는 노이즈. "always"는 페이지 하단 1회만, "succeeded"는 line마다. 디자인 검증 필요.
3. **`<ScaffoldField mode="compact">` 의 `preview` 표시** — compact 모드는 좁아서 preview를 어디에 둘지 (chip 아래 inline vs hover popover).
4. **HeaderPipelineIndicator vs HeaderJobIndicator 우선순위** — 둘 다 헤더에 들어갈 때, "지금 작업 중" vs "지금까지 진행" 중 어느 쪽이 더 왼쪽/강조?

---

## 10. 변경 문서

- `docs/21-job-aware-ui.md` (이 문서) — 통합 설계
- `docs/18-background-jobs.md` (기존, 참조) — Rust 카탈로그
- `docs/05-movie-pipeline.md` (기존, 참조) — 8단계 정의
- `docs/06-prompt-engineering.md` (기존, 참조) — chip/문구 컴파일
- `docs/designs/ui-audit/report.html` (기존) — audit 근거

---

**구현 시작 전 §9의 4개 결정 후 Phase A로 진입.**
