import { useMemo, useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Loader2, Pencil, RotateCcw, ScrollText, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useProjects } from "@/stores/projects";
import { useExpand, type ExpandState } from "@/stores/expand";
import { mergeCharacters, regenerateAct, regenerateScene, regenerateShot } from "@/lib/screenplay";
import { compileMoodHint } from "@/lib/style";
import type { Act, Scene, Shot, ShotStatus, DialogueLine, Locale, Project } from "@/lib/project";
const STATUS_VARIANT: Record<ShotStatus, "outline" | "secondary" | "success" | "warning" | "destructive"> = {
  draft: "outline", queued: "secondary", generating: "warning", ready: "success", failed: "destructive",
};

const SHOT_MODES = ["t2v", "i2v", "fl2v", "s2v"] as const;
const DURATIONS = ["6", "10"];
const RESOLUTIONS = ["720P", "768P", "1080P"];
const TIME_OF_DAYS = ["day", "night", "dawn", "dusk"] as const;

type MutFn = (u: (p: Project) => Project) => void;
type Length = "short" | "feature";

function updAct(mutate: MutFn, actId: string, patch: Partial<Act>) {
  mutate((p) => ({ ...p, screenplay: { ...p.screenplay, acts: p.screenplay.acts.map((a) => a.id === actId ? { ...a, ...patch } : a) } }));
}
function updScene(mutate: MutFn, actId: string, sceneId: string, patch: Partial<Scene>) {
  mutate((p) => ({ ...p, screenplay: { ...p.screenplay, acts: p.screenplay.acts.map((a) => a.id === actId ? { ...a, scenes: a.scenes.map((s) => s.id === sceneId ? { ...s, ...patch } : s) } : a) } }));
}
function updShot(mutate: MutFn, actId: string, sceneId: string, shotId: string, patch: Partial<Shot>) {
  mutate((p) => ({ ...p, screenplay: { ...p.screenplay, acts: p.screenplay.acts.map((a) => a.id === actId ? { ...a, scenes: a.scenes.map((s) => s.id === sceneId ? { ...s, shots: s.shots.map((sh) => sh.id === shotId ? { ...sh, ...patch } : sh) } : s) } : a) } }));
}
function updDialogue(mutate: MutFn, actId: string, sceneId: string, lineId: string, patch: Partial<DialogueLine>) {
  mutate((p) => ({ ...p, screenplay: { ...p.screenplay, acts: p.screenplay.acts.map((a) => a.id === actId ? { ...a, scenes: a.scenes.map((s) => s.id === sceneId ? { ...s, dialogue: s.dialogue.map((d) => d.id === lineId ? { ...d, ...patch } : d) } : s) } : a) } }));
}

type ViewState = "EMPTY" | "DRAFT" | "EXPANDING" | "READY" | "PARTIAL";

/**
 * Artifact-first derivation. `useExpand.phase` lives only in memory and
 * resets each session — the only thing that survives a reload is the
 * persisted screenplay tree. So:
 *   - READY is gated on `acts.length > 0` (persisted artifact).
 *   - EXPANDING uses phase (session-only, fine to lose).
 *   - PARTIAL is session-only and best-effort.
 */
function deriveView(
  hasActs: boolean,
  hasSynopsis: boolean,
  phase: ExpandState["phase"],
  stages: ExpandState["stages"],
): ViewState {
  if (phase === "outline" || phase === "characters" || phase === "acts" || phase === "music") return "EXPANDING";
  const failedCount =
    (stages.outline.status === "failed" ? 1 : 0) +
    Object.values(stages.characters).filter((s) => s.status === "failed").length +
    Object.values(stages.acts).filter((s) => s.status === "failed").length +
    (stages.music.status === "failed" ? 1 : 0);
  if (phase === "done" && failedCount > 0) return "PARTIAL";
  if (hasActs) return "READY";
  if (hasSynopsis) return "DRAFT";
  return "EMPTY";
}

export function ScreenplayPage() {
  const current = useProjects((s) => s.current);
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const phase = useExpand((s) => s.phase);
  const expandError = useExpand((s) => s.error);
  const outlineBuffer = useExpand((s) => s.outlineBuffer);
  const actBuffers = useExpand((s) => s.actBuffers);
  const stages = useExpand((s) => s.stages);
  const startExpand = useExpand((s) => s.start);
  const cancelExpand = useExpand((s) => s.cancel);
  const resetExpand = useExpand((s) => s.reset);

  const [length, setLength] = useState<Length>("short");
  const [synopsisOpen, setSynopsisOpen] = useState(false);
  const [synopsisEdit, setSynopsisEdit] = useState(false);

  if (!current) return <NoProject titleKey="screenplay.noProjectTitle" descriptionKey="screenplay.noProjectDescription" />;

  const screenplay = current.screenplay;
  const hasActs = screenplay.acts.length > 0;
  const hasSynopsis = current.scenario.trim().length > 0;
  const view = deriveView(hasActs, hasSynopsis, phase, stages);

  // Live draft during expansion: outline buffer (Stage 0) or first running
  // act buffer (Stage 2). Cleared when the stage settles.
  const liveDraft = phase === "outline" && outlineBuffer
    ? outlineBuffer
    : phase === "acts" && Object.values(actBuffers).find((b) => b.length > 0)
      ? Object.values(actBuffers).find((b) => b.length > 0)
      : null;

  function commitSynopsis(text: string) {
    mutate((p) => ({ ...p, scenario: text }));
    persist();
  }

  function handleGenerate() {
    startExpand({
      scenario: current!.scenario,
      locale: current!.locale,
      aspectRatio: current!.aspectRatio,
      length,
      mood: compileMoodHint(current!.visualDirection),
    });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader current={current} />

      {expandError && view !== "EXPANDING" && (
        <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{expandError}</p>
      )}

      {view === "EMPTY" && (
        <EmptyView
          value={current.scenario}
          onChange={commitSynopsis}
          onGenerate={handleGenerate}
          length={length}
          onLengthChange={setLength}
        />
      )}

      {view === "DRAFT" && (
        <DraftView
          value={current.scenario}
          onChange={commitSynopsis}
          length={length}
          onLengthChange={setLength}
          onGenerate={handleGenerate}
        />
      )}

      {view === "EXPANDING" && (
        <ExpandingView
          liveDraft={liveDraft}
          phase={phase}
          stages={stages}
          onCancel={cancelExpand}
          value={current.scenario}
          synopsisOpen={synopsisOpen}
          onToggleSynopsis={() => setSynopsisOpen((v) => !v)}
        />
      )}

      {view === "READY" && (
        <ReadyView
          screenplay={screenplay}
          projectId={current.id}
          locale={current.locale}
          mutate={mutate}
          persist={persist}
          value={current.scenario}
          synopsisEdit={synopsisEdit}
          onCommitSynopsis={(text) => { commitSynopsis(text); setSynopsisEdit(false); }}
          onStartEditSynopsis={() => setSynopsisEdit(true)}
          onCancelEditSynopsis={() => setSynopsisEdit(false)}
          onRegenerate={handleGenerate}
        />
      )}

      {view === "PARTIAL" && (
        <PartialView
          failedCount={
            (stages.outline.status === "failed" ? 1 : 0) +
            Object.values(stages.characters).filter((s) => s.status === "failed").length +
            Object.values(stages.acts).filter((s) => s.status === "failed").length +
            (stages.music.status === "failed" ? 1 : 0)
          }
          acts={screenplay.acts}
          projectId={current.id}
          locale={current.locale}
          mutate={mutate}
          persist={persist}
          value={current.scenario}
          onResume={handleGenerate}
          onStartOver={() => { resetExpand(); mutate((p) => ({ ...p, screenplay: { acts: [] } })); persist(); }}
        />
      )}
    </div>
  );
}

function PageHeader({ current }: { current: Project }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
        <ScrollText className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-xl font-semibold">{current.name}</h1>
        <p className="text-sm text-muted-foreground">{t("screenplay.subtitle")}</p>
      </div>
    </div>
  );
}

function LengthSelect({ value, onChange, disabled }: { value: Length; onChange: (v: Length) => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Length)} disabled={disabled}>
      <SelectTrigger className="h-9 w-28 text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="short">{t("expand.length.short")}</SelectItem>
        <SelectItem value="feature">{t("expand.length.feature")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

/**
 * EMPTY: no synopsis, no screenplay. Big hero with the only primary CTA.
 */
function EmptyView({
  value, onChange, onGenerate, length, onLengthChange,
}: {
  value: string;
  onChange: (v: string) => void;
  onGenerate: () => void;
  length: Length;
  onLengthChange: (v: Length) => void;
}) {
  const { t } = useTranslation();
  const ready = value.trim().length > 0;
  return (
    <Card className="mt-6 border-2 border-dashed border-primary/40">
      <CardHeader className="space-y-2 pb-3">
        <CardTitle className="text-2xl">{t("screenplay.heroTitle")}</CardTitle>
        <CardDescription>{t("screenplay.heroDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Textarea
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => onChange(value)}
          placeholder={t("screenplay.synopsisPlaceholder")}
          rows={10}
          className="min-h-[200px] resize-y text-base leading-relaxed"
        />
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>{t("expand.length.short")} / {t("expand.length.feature")}</span>
            <LengthSelect value={length} onChange={onLengthChange} />
          </div>
          <Button
            onClick={onGenerate}
            disabled={!ready}
            size="lg"
          >
            <Sparkles className="h-4 w-4" />
            {t("screenplay.expand")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * DRAFT: synopsis present, no screenplay. Same form as EMPTY but synopsis
 * is shown as a card (since the user already wrote it) with the same CTA.
 */
function DraftView({
  value, onChange, length, onLengthChange, onGenerate,
}: {
  value: string;
  onChange: (v: string) => void;
  length: Length;
  onLengthChange: (v: Length) => void;
  onGenerate: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>{t("screenplay.synopsisTitle")}</CardTitle>
        <CardDescription>{t("screenplay.synopsisDescription")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => onChange(value)}
          placeholder={t("screenplay.synopsisPlaceholder")}
          rows={10}
          className="min-h-[200px] resize-y"
        />
      </CardContent>
      <CardContent className="flex items-center justify-between gap-3 border-t pt-4">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <LengthSelect value={length} onChange={onLengthChange} />
        </div>
        <Button onClick={onGenerate} size="lg">
          <Sparkles className="h-4 w-4" />
          {t("screenplay.expand")}
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * EXPANDING: pipeline in flight. Progress card is the main area; the
 * synopsis is collapsed but expandable for reference.
 */
function ExpandingView({
  liveDraft, phase, stages, onCancel, value, synopsisOpen, onToggleSynopsis,
}: {
  liveDraft: string | null | undefined;
  phase: ExpandState["phase"];
  stages: ExpandState["stages"];
  onCancel: () => void;
  value: string;
  synopsisOpen: boolean;
  onToggleSynopsis: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <ExpandProgressCard phase={phase} stages={stages} onCancel={onCancel} />
      {liveDraft && (
        <Card className="mt-4 border-dashed border-primary/40">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("screenplay.liveDraft")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 font-mono text-xs">{liveDraft}</pre>
          </CardContent>
        </Card>
      )}
      <Card className="mt-4">
        <button
          type="button"
          className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-medium text-muted-foreground hover:text-foreground"
          onClick={onToggleSynopsis}
        >
          <span>{t("screenplay.synopsisTitle")}</span>
          {synopsisOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        {synopsisOpen && (
          <CardContent className="border-t pt-3">
            <p className="whitespace-pre-wrap text-sm">{value}</p>
          </CardContent>
        )}
      </Card>
    </>
  );
}

/**
 * READY: structured tree in the main area. Synopsis is a collapsed
 * summary card; editing it returns the project to EMPTY (with a confirm).
 */
function ReadyView({
  screenplay, projectId, locale, mutate, persist, value,
  synopsisEdit, onCommitSynopsis, onStartEditSynopsis, onCancelEditSynopsis, onRegenerate,
}: {
  screenplay: Project["screenplay"];
  projectId: string;
  locale: string;
  mutate: MutFn;
  persist: () => Promise<void>;
  value: string;
  synopsisEdit: boolean;
  onCommitSynopsis: (v: string) => void;
  onStartEditSynopsis: () => void;
  onCancelEditSynopsis: () => void;
  onRegenerate: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Card className="mt-6">
        <div className="flex items-center justify-between px-4 py-3">
          <button type="button" onClick={() => setOpen((v) => !v)} className="flex flex-1 items-center gap-2 text-left text-sm font-medium text-muted-foreground hover:text-foreground">
            {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            <span>{t("screenplay.synopsisTitle")}</span>
            {!open && <span className="ml-2 line-clamp-1 text-xs text-muted-foreground">{value}</span>}
          </button>
          <Button variant="outline" size="sm" onClick={onStartEditSynopsis} disabled={synopsisEdit}>
            <Pencil className="h-3 w-3" />
          </Button>
          <Button variant="outline" size="sm" onClick={onRegenerate} className="ml-2">
            <RotateCcw className="h-3 w-3" />
            {t("screenplay.regenerate")}
          </Button>
        </div>
        {(open || synopsisEdit) && (
          <CardContent className="border-t pt-3">
            {synopsisEdit ? (
              <div className="flex flex-col gap-2">
                <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={6} autoFocus />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => { setDraft(value); onCancelEditSynopsis(); }}>{t("common.cancel")}</Button>
                  <Button size="sm" disabled={draft.trim() === value.trim()} onClick={() => onCommitSynopsis(draft)}>{t("common.save")}</Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("screenplay.synopsisLocked")}</p>
              </div>
            ) : (
              <p className="whitespace-pre-wrap text-sm">{value}</p>
            )}
          </CardContent>
        )}
      </Card>
      <div className="mt-6 flex flex-col gap-4">
        {screenplay.acts.map((act) => (
          <ActSection key={act.id} act={act} projectId={projectId} locale={locale} mutate={mutate} persist={persist} />
        ))}
      </div>
    </>
  );
}

/**
 * PARTIAL: pipeline ended but at least one stage failed. Show what came
 * through + offer resume / start over.
 */
function PartialView({
  failedCount, acts, projectId, locale, mutate, persist, value, onResume, onStartOver,
}: {
  failedCount: number;
  acts: Act[];
  projectId: string;
  locale: string;
  mutate: MutFn;
  persist: () => Promise<void>;
  value: string;
  onResume: () => void;
  onStartOver: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Card className="mt-6 border-destructive/40 bg-destructive/5">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm text-destructive">{t("screenplay.partial.title")}</CardTitle>
          <CardDescription>
            {t("screenplay.partial.description")} {t("screenplay.partial.failedStages", { count: failedCount })}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={onResume}>
            <Sparkles className="h-3 w-3" />
            {t("screenplay.resume")}
          </Button>
          <Button variant="ghost" size="sm" onClick={onStartOver} className="text-muted-foreground">
            <RotateCcw className="h-3 w-3" />
            {t("screenplay.startOver")}
          </Button>
        </CardContent>
      </Card>
      <Card className="mt-4">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">{t("screenplay.synopsisTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="whitespace-pre-wrap text-sm">{value}</p>
        </CardContent>
      </Card>
      {acts.length > 0 && (
        <div className="mt-6 flex flex-col gap-4">
          {acts.map((act) => (
            <ActSection key={act.id} act={act} projectId={projectId} locale={locale} mutate={mutate} persist={persist} />
          ))}
        </div>
      )}
    </>
  );
}

function ExpandProgressCard({
  phase, stages, onCancel,
}: {
  phase: ExpandState["phase"];
  stages: ExpandState["stages"];
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const charTotal = Object.keys(stages.characters).length;
  const charDone = Object.values(stages.characters).filter((s) => s.status === "succeeded").length;
  const actTotal = Object.keys(stages.acts).length;
  const actDone = Object.values(stages.acts).filter((s) => s.status === "succeeded").length;
  const rows = useMemo(
    () => [
      { key: "outline", label: t("expand.stage.outline"), status: stages.outline.status },
      { key: "characters", label: `${t("expand.stage.characters")} ${charDone}/${charTotal}`, status: charTotal > 0 ? (charDone === charTotal ? "succeeded" : (phase === "characters" ? "running" : "queued")) : "idle" },
      { key: "acts", label: `${t("expand.stage.acts")} ${actDone}/${actTotal}`, status: actTotal > 0 ? (actDone === actTotal ? "succeeded" : (phase === "acts" ? "running" : "queued")) : "idle" },
      { key: "music", label: t("expand.stage.music"), status: stages.music.status },
    ],
    [t, stages, phase, charTotal, charDone, actTotal, actDone],
  );
  return (
    <Card className="mt-6 border-primary/30">
      <CardContent className="flex items-center gap-4 py-3">
        <div className="flex flex-1 items-center gap-3">
          {rows.map((r, i) => (
            <div key={r.key} className="flex items-center gap-2">
              {i > 0 && <span className="text-muted-foreground">→</span>}
              {r.status === "running" && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
              {r.status === "succeeded" && <span className="text-primary">✓</span>}
              {r.status === "failed" && <span className="text-destructive">✗</span>}
              {(r.status === "idle" || r.status === "queued") && <span className="text-muted-foreground">○</span>}
              <span className={`text-xs ${r.status === "running" ? "font-medium text-foreground" : "text-muted-foreground"}`}>{r.label}</span>
            </div>
          ))}
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel} className="text-xs text-muted-foreground">{t("expand.cancel")}</Button>
      </CardContent>
    </Card>
  );
}

function ActSection({ act, projectId, locale, mutate, persist }: { act: Act; projectId: string; locale: string; mutate: MutFn; persist: () => Promise<void> }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(act.title);
  const [summary, setSummary] = useState(act.summary);
  const [regenerating, setRegenerating] = useState(false);
  function save() { if (title.trim()) updAct(mutate, act.id, { title: title.trim(), summary: summary.trim() }); persist(); setEditing(false); }
  async function handleRegenerate() {
    setRegenerating(true);
    try { const r = await regenerateAct(projectId, act.id, act, locale as Locale); mutate((p) => ({ ...p, screenplay: { ...p.screenplay, acts: p.screenplay.acts.map((a) => a.id === act.id ? r.act : a) }, lookDev: { ...p.lookDev, characters: mergeCharacters(p.lookDev.characters, r.characters) } })); await persist(); } catch (err) { console.error("regenerateAct failed", err); } finally { setRegenerating(false); }
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline gap-2">
        {editing ? (<div className="flex flex-1 items-center gap-2"><Input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} className="h-7 text-lg font-semibold" autoFocus /><Input value={summary} onChange={(e) => setSummary(e.target.value)} onBlur={save} placeholder="Summary" className="h-7 flex-1 text-sm text-muted-foreground" /></div>) : (<><h2 className="text-lg font-semibold">{act.title}</h2>{act.summary && <span className="text-sm text-muted-foreground">{act.summary}</span>}<Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setEditing(true)}><Pencil className="h-3 w-3" /></Button><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={handleRegenerate} disabled={regenerating}>{regenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}</Button></>)}
      </div>
      {act.scenes.map((scene) => (<SceneCard key={scene.id} actId={act.id} scene={scene} projectId={projectId} locale={locale} mutate={mutate} persist={persist} />))}
      {act.scenes.length === 0 && <p className="text-sm text-muted-foreground">{t("screenplay.empty")}</p>}
    </div>
  );
}

function SceneCard({ actId, scene, projectId, locale, mutate, persist }: { actId: string; scene: Scene; projectId: string; locale: string; mutate: MutFn; persist: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [heading, setHeading] = useState(scene.heading);
  const [location, setLocation] = useState(scene.location);
  const [timeOfDay, setTimeOfDay] = useState(scene.timeOfDay);
  const [mood, setMood] = useState(scene.mood);
  const [regenerating, setRegenerating] = useState(false);
  function save() { updScene(mutate, actId, scene.id, { heading: heading.trim(), location: location.trim(), timeOfDay, mood: mood.trim() }); persist(); setEditing(false); }
  async function handleRegenerate() { setRegenerating(true); try { const s = await regenerateScene(projectId, scene, locale as Locale); updScene(mutate, actId, scene.id, s); await persist(); } catch (err) { console.error("regenerateScene failed", err); } finally { setRegenerating(false); } }
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          {editing ? (<div className="flex flex-1 flex-col gap-2"><Input value={heading} onChange={(e) => setHeading(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} className="h-7 text-sm font-semibold uppercase tracking-wide text-muted-foreground" autoFocus /><div className="flex gap-2"><Input value={location} onChange={(e) => setLocation(e.target.value)} onBlur={save} placeholder="Location" className="h-7 text-xs" /><Select value={timeOfDay} onValueChange={(v) => { setTimeOfDay(v as Scene["timeOfDay"]); updScene(mutate, actId, scene.id, { timeOfDay: v as Scene["timeOfDay"] }); persist(); }}><SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger><SelectContent>{TIME_OF_DAYS.map((d) => (<SelectItem key={d} value={d}>{d}</SelectItem>))}</SelectContent></Select><Input value={mood} onChange={(e) => setMood(e.target.value)} onBlur={save} placeholder="Mood" className="h-7 text-xs" /></div></div>) : (<><span className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{scene.heading}</span>{scene.location && <span className="ml-2 text-xs text-muted-foreground">{scene.location} · {scene.timeOfDay}</span>}</>)}
          <div className="ml-2 flex shrink-0 items-center gap-1"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setEditing((v) => !v)}><Pencil className="h-3 w-3" /></Button><Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground" onClick={handleRegenerate} disabled={regenerating}>{regenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}</Button></div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {scene.dialogue.length > 0 && (<div className="flex flex-col gap-1 rounded-md bg-muted/40 p-3">{scene.dialogue.map((d) => (<DialogueRow key={d.id} actId={actId} sceneId={scene.id} line={d} mutate={mutate} persist={persist} />))}</div>)}
        <div className="grid gap-2 sm:grid-cols-2">{scene.shots.map((shot) => (<ShotCard key={shot.id} actId={actId} sceneId={scene.id} shot={shot} projectId={projectId} locale={locale} mutate={mutate} persist={persist} />))}</div>
      </CardContent>
    </Card>
  );
}

function DialogueRow({ actId, sceneId, line, mutate, persist }: { actId: string; sceneId: string; line: DialogueLine; mutate: MutFn; persist: () => Promise<void> }) {
  const [editing, setEditing] = useState(false); const [text, setText] = useState(line.text);
  function save() { if (text.trim()) updDialogue(mutate, actId, sceneId, line.id, { text: text.trim() }); persist(); setEditing(false); }
  return (<p className="text-sm"><span className="font-medium text-primary">{line.characterId}</span>{line.direction && <span className="text-muted-foreground"> ({line.direction})</span>}{editing ? <Input value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} className="ml-1 inline h-6 w-auto min-w-[200px] text-xs" autoFocus /> : <><span className="text-foreground">: {line.text}</span><Button variant="ghost" size="sm" className="ml-1 h-5 w-5 p-0 align-middle" onClick={() => setEditing(true)}><Pencil className="h-2.5 w-2.5" /></Button></>}</p>);
}

function ShotCard({ actId, sceneId, shot, projectId, locale, mutate, persist }: { actId: string; sceneId: string; shot: Shot; projectId: string; locale: string; mutate: MutFn; persist: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState(shot.description);
  const [shotType, setShotType] = useState(shot.shotType);
  const [mode, setMode] = useState(shot.mode);
  const [duration, setDuration] = useState(String(shot.duration));
  const [resolution, setResolution] = useState<string>(shot.resolution);
  const [regenerating, setRegenerating] = useState(false);
  function save() { updShot(mutate, actId, sceneId, shot.id, { description: description.trim(), shotType: shotType.trim(), mode, duration: (parseInt(duration, 10) || 6) as 6 | 10, resolution: resolution as Shot["resolution"] }); persist(); setEditing(false); }
  async function handleRegenerate() { setRegenerating(true); try { const patch = await regenerateShot(projectId, shot, "Act scene", locale as Locale); updShot(mutate, actId, sceneId, shot.id, patch); await persist(); } catch (err) { console.error("regenerateShot failed", err); } finally { setRegenerating(false); } }
  return (
    <div className="rounded-md border border-border bg-background p-3">
      {editing ? (<div className="flex flex-col gap-2"><div className="flex gap-2"><Select value={mode} onValueChange={(v) => setMode(v as Shot["mode"])}><SelectTrigger className="h-7 w-20 text-xs"><SelectValue /></SelectTrigger><SelectContent>{SHOT_MODES.map((m) => (<SelectItem key={m} value={m}>{m}</SelectItem>))}</SelectContent></Select><Input value={shotType} onChange={(e) => setShotType(e.target.value)} placeholder="WIDE" className="h-7 flex-1 text-xs" /><Select value={duration} onValueChange={setDuration}><SelectTrigger className="h-7 w-16 text-xs"><SelectValue /></SelectTrigger><SelectContent>{DURATIONS.map((d) => (<SelectItem key={d} value={d}>{d}s</SelectItem>))}</SelectContent></Select><Select value={resolution} onValueChange={setResolution}><SelectTrigger className="h-7 w-24 text-xs"><SelectValue /></SelectTrigger><SelectContent>{RESOLUTIONS.map((r) => (<SelectItem key={r} value={r}>{r}</SelectItem>))}</SelectContent></Select></div><Textarea value={description} onChange={(e) => setDescription(e.target.value)} onBlur={save} placeholder="Description" rows={2} className="text-xs" /><div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button><Button size="sm" onClick={save}>Save</Button></div></div>) : (<><div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">{shot.shotType} · {shot.duration}s · {shot.resolution}</span><div className="flex items-center gap-1"><Button variant="ghost" size="sm" className="h-5 w-5 p-0" onClick={() => setEditing((v) => !v)}><Pencil className="h-3 w-3" /></Button><Button variant="ghost" size="sm" className="h-5 w-5 p-0 text-muted-foreground" onClick={handleRegenerate} disabled={regenerating}>{regenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}</Button></div></div><p className="mt-1 text-xs">{shot.description}</p><div className="mt-1 flex gap-1">{(STATUS_VARIANT[shot.status] ? <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{shot.status}</span> : null)}<span className="text-[10px] uppercase tracking-wide text-muted-foreground">· {shot.mode}</span></div></>)}
    </div>
  );
}
