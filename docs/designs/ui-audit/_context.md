# UI/UX Audit — Shared Context

**App:** Lumio (Tauri desktop, React 19 + Tailwind v4 + shadcn/ui, OKLCH)
**Date:** 2026-06-30
**Scope:** 모든 라우트 (12 screens) + 4 보조 컴포넌트
**Mockup mode:** compare (현재 annotated ↔ 제안)

---

## 1. 디자인 토큰 (Phase 2)

`src/index.css`에서 추출. Tailwind v4 `@theme inline`이 alias. **모든 mockup은 이 토큰만 사용 — hex/rgb 금지.**

### Light theme (default `:root`)
```
--background:      oklch(0.99  0.004 285)   /* near-white */
--foreground:      oklch(0.18  0.02  285)
--card:            oklch(1     0      0)    /* pure white */
--card-foreground: oklch(0.18  0.02  285)
--popover:         oklch(1     0      0)
--popover-foreground: oklch(0.18 0.02  285)
--primary:         oklch(0.55  0.22  285)   /* violet deep */
--primary-foreground: oklch(0.99 0.01  285)
--secondary:       oklch(0.96  0.012 285)
--secondary-foreground: oklch(0.25 0.04 285)
--muted:           oklch(0.96  0.01  285)
--muted-foreground: oklch(0.52  0.025 285)
--accent:          oklch(0.94  0.03  295)
--accent-foreground: oklch(0.25 0.05 285)
--destructive:     oklch(0.58  0.24  27)    /* red */
--destructive-foreground: oklch(0.99 0.01 27)
--success:         oklch(0.62  0.17  150)   /* green */
--warning:         oklch(0.75  0.16  70)    /* amber */
--border:          oklch(0.9   0.012 285)
--input:           oklch(0.9   0.012 285)
--ring:            oklch(0.55  0.22  285)   /* = primary */
--sidebar:         oklch(0.975 0.006 285)
--sidebar-foreground: oklch(0.2  0.02  285)
--sidebar-accent:  oklch(0.93  0.03  295)
--overlay:         oklch(0.1   0.005 285)
--chart-1: violet(285), --chart-2: cyan(200), --chart-3: green(150), --chart-4: amber(30)
--radius:          0.75rem  /* sm = -4, md = -2, lg = 0, xl = +4 */
```

### Dark theme (`.dark`)
```
--background:      oklch(0.155 0.014 285)
--foreground:      oklch(0.96  0.008 285)
--card:            oklch(0.19  0.017 285)
--primary:         oklch(0.7   0.19  285)   /* violet bright */
--ring:            oklch(0.7   0.19  285)
--border:          oklch(0.28  0.018 285)
--sidebar:         oklch(0.17  0.015 285)
--sidebar-accent:  oklch(0.26  0.028 290)
--destructive:     oklch(0.65  0.22  25)
--success:         oklch(0.7   0.16  150)
--warning:         oklch(0.8   0.15  70)
```

### Typography & spacing
- Font stack: `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", "Apple SD Gothic Neo", "Pretendard", Arial, sans-serif`
- Headings: `text-2xl font-semibold` (Dashboard H1), `text-xl font-semibold` (route H1 with icon badge), `text-lg font-semibold` (Act), `text-sm font-semibold` (Card titles)
- Spacing: 카드 패딩 6 (mt-6, p-6), 그리드 gap 2.5–3
- Sidebar width: 14rem (w-56), header height 14 (h-14)

---

## 2. 화면 인벤토리 (Phase 1)

| # | 화면 | 라우트 | 주요 컴포넌트 | 라인 |
|---|---|---|---|---|
| 01 | Dashboard | `/` | 2 variants (project open / no project), ShotPipelineCard, ContentCard, MediaCard, VisualDirectionCard | 505 |
| 02 | Projects | `/projects` | grid of project cards + new dialog | 114 |
| 03 | Style | `/style` | preset chips, medium grid, slider tones, scheme+lighting, cinematography, mood, era, live preview | 459 |
| 04 | Look Dev | `/references` | CharactersSection (cards with scaffolding), LocationsSection (badges+sliders), SceneEnvironmentSection (env seed) | 765 |
| 05 | Screenplay | `/screenplay` | EMPTY/DRAFT/EXPANDING/READY/PARTIAL 5 view states, ActSection, SceneCard, ShotCard | 597 |
| 06 | Shots | `/shots` | ShotVideoCard (header + key/last frame + prompt + progress) | 604 |
| 07 | Voices | `/voices` | LineRow per dialogue (text + scene + audio + synth) | 173 |
| 08 | Music | `/music` | scene picker, mood/genre chips, tempo, prompt, instrumental+lyrics, cover, track list | 503 |
| 09 | Timeline | `/timeline` | header+zoom, multi-track editor, clip inspector | 504 |
| 10 | Render | `/render` | options grid (resolution/fps/codec/bitrate), twoPass, result video | 240 |
| 11 | History | `/history` | savepoint list with restore | 176 |
| 12 | Settings | `/settings` | API key, host, locale, generation presets, usage ledger | 240 |
| — | NotificationBell (popover) | header | tabs(active/history), JobListItem, cancel/retry/dismiss | 294 |
| — | JobToast | app-shell | bottom-right one-shot toasts | 165 |
| — | TokenBadge | header | dropdown with plan/services/window/ledger | 167 |
| — | NoProject (empty state) | per-route | shared card with new/manage CTA | 60 |

---

## 3. CSS 카탈로그 (모든 fragment가 재사용)

report.css는 `#screen-*` id로 스코핑 — bare `<style>` 금지. 인라인 또는 `#screen-*` 셀렉터만 OK.

```css
/* report chrome — 한 번만 정의, head에 위치 */
:root {
  --bg: oklch(0.99 0.004 285);
  --fg: oklch(0.18 0.02 285);
  --muted: oklch(0.52 0.025 285);
  --primary: oklch(0.55 0.22 285);
  --destructive: oklch(0.58 0.24 27);
  --warning: oklch(0.75 0.16 70);
  --success: oklch(0.62 0.17 150);
  --border: oklch(0.9 0.012 285);
  --card: oklch(1 0 0);
  --radius: 12px;
  --accent-soft: oklch(0.94 0.03 295);
}
body { font-family: ui-sans-serif, system-ui, "Pretendard", sans-serif; background: var(--bg); color: var(--fg); margin: 0; }
.wrap { max-width: 1280px; margin: 0 auto; padding: 48px 24px 96px; }
.eyebrow { font-size: 11px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }
h1.report { font-size: 36px; font-weight: 700; letter-spacing: -0.02em; margin: 8px 0 0; }
h2.section { font-size: 20px; font-weight: 700; margin: 48px 0 16px; letter-spacing: -0.01em; }
h3.screen-title { font-size: 16px; font-weight: 600; margin: 0; }
.mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; }

/* index */
.toc { position: sticky; top: 0; background: var(--bg); border-bottom: 1px solid var(--border); padding: 12px 0; z-index: 5; }
.toc-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px 12px; }
.toc a { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--fg); text-decoration: none; padding: 4px 6px; border-radius: 6px; }
.toc a:hover { background: var(--accent-soft); }
.toc .num { color: var(--muted); font-variant-numeric: tabular-nums; min-width: 20px; }
.toc .counts { margin-left: auto; display: inline-flex; gap: 3px; }
.toc .pill { font-size: 10px; padding: 1px 5px; border-radius: 999px; font-variant-numeric: tabular-nums; font-weight: 600; }
.pill-h { background: oklch(0.58 0.24 27 / 0.12); color: oklch(0.4 0.2 27); }
.pill-m { background: oklch(0.75 0.16 70 / 0.15); color: oklch(0.45 0.15 70); }
.pill-l { background: oklch(0.7 0.02 285 / 0.12); color: oklch(0.4 0.02 285); }

/* screen section */
section.screen { margin: 56px 0 0; }
.screen-head { display: flex; align-items: flex-start; gap: 16px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
.screen-head .num { font-size: 12px; font-weight: 700; color: var(--primary); font-family: ui-monospace, monospace; min-width: 28px; }
.screen-head h3 { font-size: 18px; font-weight: 700; margin: 0; }
.screen-head .route { font-family: ui-monospace, monospace; font-size: 12px; color: var(--muted); }
.rubric { display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px; margin-top: 12px; }
.rubric .cell { padding: 6px 4px; border-radius: 6px; text-align: center; font-size: 10px; font-weight: 600; }
.rubric .cell .score { display: block; font-size: 14px; font-weight: 700; }
.rubric .cell.l5 { background: oklch(0.62 0.17 150 / 0.18); color: oklch(0.32 0.13 150); }
.rubric .cell.l4 { background: oklch(0.85 0.08 150); color: oklch(0.3 0.1 150); }
.rubric .cell.l3 { background: oklch(0.92 0.06 85); color: oklch(0.3 0.1 85); }
.rubric .cell.l2 { background: oklch(0.88 0.1 60); color: oklch(0.3 0.15 60); }
.rubric .cell.l1 { background: oklch(0.85 0.15 27); color: oklch(0.35 0.2 27); }
.rubric .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.06em; opacity: 0.85; }

/* compare grid */
.compare { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 16px; }
.panel { border: 1px solid var(--border); border-radius: 14px; overflow: hidden; background: var(--card); }
.panel-head { padding: 8px 14px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.panel-head.current { background: oklch(0.96 0.012 285); color: var(--fg); border-bottom: 1px solid var(--border); }
.panel-head.proposed { background: var(--primary); color: oklch(0.99 0.01 285); }
.panel-body { padding: 0; position: relative; }
.panel-body.frame { background: oklch(0.975 0.006 285); padding: 12px; }
.panel-body.proposed { background: oklch(0.98 0.008 285); padding: 12px; }

/* mockup frame (Lumio app shell recreation) */
.appframe { display: grid; grid-template-columns: 168px 1fr; background: var(--bg); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; min-height: 480px; }
.appside { background: oklch(0.975 0.006 285); padding: 10px 6px; border-right: 1px solid var(--border); font-size: 11px; }
.appside .logo { display: flex; align-items: center; gap: 6px; padding: 4px 6px; margin-bottom: 8px; }
.appside .logo .dot { width: 16px; height: 16px; border-radius: 4px; background: var(--primary); }
.appside .group-label { font-size: 9px; text-transform: uppercase; color: var(--muted); padding: 6px 6px 3px; letter-spacing: 0.1em; }
.appside .item { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 5px; color: var(--muted); }
.appside .item.active { background: var(--accent-soft); color: var(--fg); font-weight: 600; }
.appside .item .step { margin-left: auto; font-size: 9px; width: 14px; height: 14px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
.step-done { background: oklch(0.62 0.17 150 / 0.18); color: oklch(0.32 0.13 150); }
.step-active { background: oklch(0.55 0.22 285 / 0.18); color: var(--primary); }
.step-pending { border: 1px solid var(--border); color: var(--muted); }
.appmain { display: flex; flex-direction: column; min-width: 0; }
.appheader { height: 36px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; padding: 0 10px; font-size: 11px; }
.appheader .left, .appheader .right { display: flex; align-items: center; gap: 8px; }
.appheader .right .ico { width: 18px; height: 18px; border-radius: 4px; background: oklch(0.96 0.01 285); }
.appcontent { padding: 14px; flex: 1; min-width: 0; }

/* mockup common pieces */
.mockh1 { font-size: 16px; font-weight: 700; margin: 0; }
.mockh2 { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 12px 0 6px; }
.mockcard { border: 1px solid var(--border); border-radius: 10px; background: var(--card); padding: 10px 12px; }
.mockcard .mtitle { font-size: 11px; font-weight: 600; display: flex; align-items: center; gap: 5px; }
.mockcard .mdesc { font-size: 10px; color: var(--muted); margin-top: 2px; }
.mockbtn { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; padding: 3px 7px; border-radius: 5px; background: var(--primary); color: oklch(0.99 0.01 285); border: 1px solid transparent; font-weight: 500; }
.mockbtn.outline { background: transparent; color: var(--fg); border: 1px solid var(--border); }
.mockbtn.ghost { background: transparent; color: var(--muted); border: 1px solid transparent; }
.mockbtn.destructive { background: var(--destructive); color: oklch(0.99 0.01 27); }
.mockbadge { display: inline-flex; align-items: center; font-size: 9px; padding: 1px 5px; border-radius: 999px; background: oklch(0.96 0.012 285); color: var(--fg); border: 1px solid var(--border); }
.mockbadge.success { background: oklch(0.62 0.17 150 / 0.18); color: oklch(0.32 0.13 150); border-color: oklch(0.62 0.17 150 / 0.3); }
.mockbadge.warn { background: oklch(0.75 0.16 70 / 0.18); color: oklch(0.32 0.13 70); border-color: oklch(0.75 0.16 70 / 0.3); }
.mockbadge.danger { background: oklch(0.58 0.24 27 / 0.15); color: oklch(0.35 0.2 27); border-color: oklch(0.58 0.24 27 / 0.3); }
.mockbadge.primary { background: var(--primary); color: oklch(0.99 0.01 285); border-color: transparent; }
.mockgrid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.mockgrid3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; }
.mockgrid4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.mockinput { width: 100%; box-sizing: border-box; border: 1px solid var(--border); background: var(--card); border-radius: 6px; padding: 5px 8px; font-size: 10px; color: var(--fg); }
.mockchip { display: inline-flex; align-items: center; font-size: 9px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); background: var(--card); }
.mockchip.active { border-color: var(--primary); color: var(--fg); background: oklch(0.55 0.22 285 / 0.08); }
.mockdiv { height: 1px; background: var(--border); margin: 8px 0; }
.mockrow { display: flex; align-items: center; gap: 6px; font-size: 10px; }
.mockrow.between { justify-content: space-between; }
.mockskeleton { background: linear-gradient(90deg, oklch(0.96 0.01 285) 0%, oklch(0.93 0.012 285) 50%, oklch(0.96 0.01 285) 100%); border-radius: 4px; height: 8px; }

/* pins */
.pin { position: absolute; display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--destructive); color: oklch(0.99 0.01 27); font-size: 10px; font-weight: 700; line-height: 1; box-shadow: 0 0 0 2px var(--card); z-index: 3; }
.pin.m { background: var(--warning); color: oklch(0.18 0.05 70); }
.pin.l { background: oklch(0.4 0.02 285); color: var(--card); }
.pin::after { content: attr(data-n); }
.pin-row { position: absolute; background: transparent; pointer-events: auto; }
.panel-body.frame, .panel-body.proposed { position: relative; }

/* findings */
.findings { margin-top: 18px; border: 1px solid var(--border); border-radius: 12px; padding: 12px 16px; background: var(--card); }
.findings h4 { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: var(--muted); margin: 0 0 8px; }
ul.flist { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 6px; }
ul.flist li { display: flex; gap: 8px; align-items: flex-start; font-size: 12px; line-height: 1.55; }
ul.flist li .b { font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.04em; flex-shrink: 0; }
ul.flist li.high .b { background: var(--destructive); color: oklch(0.99 0.01 27); }
ul.flist li.med .b { background: var(--warning); color: oklch(0.18 0.05 70); }
ul.flist li.low .b { background: oklch(0.4 0.02 285); color: var(--card); }
ul.flist li .body { flex: 1; }
ul.flist li .cite { display: block; font-family: ui-monospace, monospace; font-size: 10px; color: var(--muted); margin-top: 2px; }

/* changes */
.changes { margin-top: 12px; padding: 10px 14px; border-radius: 10px; background: oklch(0.62 0.17 150 / 0.1); border: 1px solid oklch(0.62 0.17 150 / 0.25); font-size: 12px; line-height: 1.5; color: var(--fg); }
.changes strong { color: oklch(0.32 0.13 150); }

/* summary block */
#screen-summary .pgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
#screen-summary .patt { border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; background: var(--card); }
#screen-summary .patt h3 { font-size: 14px; margin: 0 0 6px; }
#screen-summary .patt .ev { font-size: 11px; color: var(--muted); margin-top: 4px; }

/* dark mode toggle — NOT used in this report, but tokens map cleanly */
```

---

## 4. 평가 루브릭 (8차원, 1-5점)

각 화면당 8차원 모두 1-5점. 인용은 `path:line` 형식.

1. **Information architecture & hierarchy** — 주요 목적이 3초 안에 보임? 시각 가중치 = 중요도? 영역별 초점?
2. **Layout & spatial composition** — 그리드 정합, 정렬, 밀도 vs 여백, 반응형, 공간 낭비
3. **Functional placement & discoverability** — 액션이 사용자가 보는 곳에? primary는 prominent, destructive는 가드? 숨겨진 것? **또한: visible claim == wired behavior?**
4. **Navigation & wayfinding** — 현재 위치 명확(active state, breadcrumb)? 링크 예측 가능? back/escape 명시?
5. **Consistency** — shell + 형제 화면과 일치(간격, 형태, 용어, 아이콘)? rogue pattern?
6. **Interaction & affordances** — hover/active/focus/disabled? loading/empty/error? 클릭 가능 시그널? 마이크로 인터랙션?
7. **Accessibility** — 대비, focus visibility, 키보드 도달, 시맨틱 랜드마크, 텍스트 스케일링, 타겟 ≥44px, ARIA
8. **Typography & visual quality** — 폰트, 사이징 리듬, 행 길이, 색상(지배+강조), 아이콘 마감

**점수 가이드**: 문제 없으면 4-5, 실제 문제 있으면 인용과 함께 1-3.

---

## 5. Severity 정의

- **high** — 작업 차단/저하 (예: "재실행 불가", "navigate 후 진행 상태 손실", "primary 액션이 보이지 않음")
- **med** — 마찰/혼란 (예: "용어 불일치", "버튼 라벨이 행동을 가리키지 않음", "시각적 우선순위 혼동")
- **low** — 마감 (예: "padding rhythm", "icon stroke weight")

**Pin count == Finding count (always).**

---

## 6. 산출물 계약

- 각 fragment는 `<section class="screen" id="screen-XX">` 단일 루트
- 그 안에 `.screen-head` (num/title/route/rubric) → `.compare` (current + proposed) → `.findings` (`<ul class="flist">`) → `.changes` 순서
- 인라인 스타일 또는 `#screen-XX-…` 스코프. **bare `<style>` 금지**
- 모든 텍스트 한국어 (path/route/identifier 원문 유지)
- i18n key 누락 의심 키는 finding으로 "i18n 누락 가능성" 으로 부제

---

## 7. 화면 번호 ↔ 라우트 매핑

01 dashboard, 02 projects, 03 style, 04 lookdev, 05 screenplay, 06 shots, 07 voices, 08 music, 09 timeline, 10 render, 11 history, 12 settings, 13 notification-bell (header popover), 14 job-toast (app-shell overlay), 15 token-badge (header dropdown)

**self-check**: 작성 후 fragment validation (Phase 5 Layer A): section count, pin count == finding count, bare `<style>` 없음.
