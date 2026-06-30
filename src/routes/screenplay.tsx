import { useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { Loader2, Pencil, ScrollText, Sparkles, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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

export function ScreenplayPage() {
  const { t } = useTranslation();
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
  const [length, setLength] = useState<"short" | "feature">("short");
  if (!current) return <NoProject titleKey="screenplay.noProjectTitle" descriptionKey="screenplay.noProjectDescription" />;
  const screenplay = current.screenplay;
  const hasScreenplay = screenplay.acts.length > 0;
  const expanding = phase !== "idle" && phase !== "done";

  // Live draft: outline buffer during Stage 0, first running act buffer during Stage 2.
  const liveDraft = phase === "outline" && outlineBuffer
    ? outlineBuffer
    : phase === "acts" && Object.values(actBuffers).find((b) => b.length > 0)
      ? Object.values(actBuffers).find((b) => b.length > 0)
      : null;

  function handleExpand() {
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
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground"><ScrollText className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1"><h1 className="truncate text-xl font-semibold">{current.name}</h1><p className="text-sm text-muted-foreground">{t("screenplay.subtitle")}</p></div>
        <Select value={length} onValueChange={(v) => setLength(v as "short" | "feature")} disabled={expanding}>
          <SelectTrigger className="h-9 w-28 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="short">{t("expand.length.short")}</SelectItem>
            <SelectItem value="feature">{t("expand.length.feature")}</SelectItem>
          </SelectContent>
        </Select>
        <Button onClick={handleExpand} disabled={expanding || !current.scenario.trim()}>{expanding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{expanding ? t("common.loading") : t("screenplay.expand")}</Button>
      </div>
      {expandError && <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{expandError}</p>}
      {expanding && <ExpandProgressCard phase={phase} stages={stages} onCancel={cancelExpand} />}
      <Card className="mt-6">
        <CardHeader><CardTitle>{t("screenplay.scenarioTitle")}</CardTitle><CardDescription>{t("screenplay.scenarioDescription")}</CardDescription></CardHeader>
        <CardContent><Textarea id="scenario" value={current.scenario} onChange={(e) => mutate((p) => ({ ...p, scenario: e.target.value }))} onBlur={() => persist()} placeholder={t("screenplay.scenarioPlaceholder")} rows={5} /></CardContent>
      </Card>
      {liveDraft && (<Card className="mt-4 border-dashed border-primary/40"><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{t("screenplay.liveDraft")}</CardTitle></CardHeader><CardContent><pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 font-mono text-xs">{liveDraft}</pre></CardContent></Card>)}
      {hasScreenplay ? (<div className="mt-6 flex flex-col gap-4">{screenplay.acts.map((act) => (<ActSection key={act.id} act={act} projectId={current.id} locale={current.locale} mutate={mutate} persist={persist} />))}</div>) : (<div className="mt-6 rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">{t("screenplay.empty")}</div>)}
    </div>
  );
}

function ExpandProgressCard({ phase, stages, onCancel }: {
  phase: string;
  stages: ExpandState["stages"];
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const charTotal = Object.keys(stages.characters).length;
  const charDone = Object.values(stages.characters).filter((s) => s.status === "succeeded").length;
  const actTotal = Object.keys(stages.acts).length;
  const actDone = Object.values(stages.acts).filter((s) => s.status === "succeeded").length;
  const rows = [
    { key: "outline", label: t("expand.stage.outline"), status: stages.outline.status },
    { key: "characters", label: `${t("expand.stage.characters")} ${charDone}/${charTotal}`, status: phase === "characters" || charDone > 0 ? (charDone === charTotal ? "succeeded" : "running") : "idle" },
    { key: "acts", label: `${t("expand.stage.acts")} ${actDone}/${actTotal}`, status: phase === "acts" || actDone > 0 ? (actDone === actTotal ? "succeeded" : "running") : "idle" },
    { key: "music", label: t("expand.stage.music"), status: stages.music.status },
  ];
  return (
    <Card className="mt-4 border-primary/30">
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
        {editing ? (<div className="flex flex-1 items-center gap-2"><Input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} className="h-7 text-lg font-semibold" autoFocus /><Input value={summary} onChange={(e) => setSummary(e.target.value)} onBlur={save} placeholder="Summary" className="h-7 flex-1 text-sm text-muted-foreground" /></div>) : (<><h2 className="text-lg font-semibold">{act.title}</h2>{act.summary && <span className="text-sm text-muted-foreground">{act.summary}</span>}<Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setEditing(true)}><Pencil className="h-3 w-3" /></Button><Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground" onClick={handleRegenerate} disabled={regenerating}>{regenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}</Button></>)}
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
          {editing ? (<div className="flex flex-1 flex-col gap-2"><Input value={heading} onChange={(e) => setHeading(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} className="h-7 text-sm font-semibold uppercase tracking-wide text-muted-foreground" autoFocus /><div className="flex gap-2"><Input value={location} onChange={(e) => setLocation(e.target.value)} onBlur={save} placeholder="Location" className="h-7 text-xs" /><Select value={timeOfDay} onValueChange={(v) => { setTimeOfDay(v as Scene["timeOfDay"]); updScene(mutate, actId, scene.id, { timeOfDay: v as Scene["timeOfDay"] }); persist(); }}><SelectTrigger className="h-7 text-xs"><SelectValue /></SelectTrigger><SelectContent>{TIME_OF_DAYS.map((td) => (<SelectItem key={td} value={td}>{td}</SelectItem>))}</SelectContent></Select><Input value={mood} onChange={(e) => setMood(e.target.value)} onBlur={save} placeholder="Mood" className="h-7 text-xs" /></div></div>) : (<div className="min-w-0 flex-1"><CardTitle className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{scene.heading}</CardTitle><CardDescription>{[scene.location, scene.timeOfDay, scene.mood].filter(Boolean).join(" · ")}</CardDescription></div>)}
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
  const { t } = useTranslation();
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
      {editing ? (<div className="flex flex-col gap-2"><div className="flex gap-2"><Select value={mode} onValueChange={(v) => setMode(v as Shot["mode"])}><SelectTrigger className="h-7 w-20 text-xs"><SelectValue /></SelectTrigger><SelectContent>{SHOT_MODES.map((m) => (<SelectItem key={m} value={m}>{m}</SelectItem>))}</SelectContent></Select><Input value={shotType} onChange={(e) => setShotType(e.target.value)} placeholder="WIDE" className="h-7 flex-1 text-xs" /><Select value={duration} onValueChange={setDuration}><SelectTrigger className="h-7 w-16 text-xs"><SelectValue /></SelectTrigger><SelectContent>{DURATIONS.map((d) => (<SelectItem key={d} value={d}>{d}s</SelectItem>))}</SelectContent></Select><Select value={resolution} onValueChange={setResolution}><SelectTrigger className="h-7 w-20 text-xs"><SelectValue /></SelectTrigger><SelectContent>{RESOLUTIONS.map((r) => (<SelectItem key={r} value={r}>{r}</SelectItem>))}</SelectContent></Select></div><Textarea value={description} onChange={(e) => setDescription(e.target.value)} onBlur={save} onKeyDown={(e) => { if ((e.key === "Enter" && e.metaKey)) save(); if (e.key === "Escape") setEditing(false); }} placeholder="Shot description..." className="min-h-[60px] text-xs" autoFocus /></div>) : (<><div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2">{shot.shotType && <Badge variant="outline">{shot.shotType}</Badge>}<Badge variant="secondary">{t(`screenplay.mode.${shot.mode}`)}</Badge></div><div className="flex items-center gap-1.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setEditing(true)}><Pencil className="h-3 w-3" /></Button><Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground" onClick={handleRegenerate} disabled={regenerating}>{regenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}</Button><Video className="h-3.5 w-3.5 text-muted-foreground" /><Badge variant={STATUS_VARIANT[shot.status]}>{t(`screenplay.status.${shot.status}`)}</Badge></div></div><p className="mt-2 text-sm text-foreground">{shot.description}</p>{shot.cameraCommands.length > 0 && (<div className="mt-2 flex flex-wrap gap-1">{shot.cameraCommands.map((c) => (<span key={c} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">[{c}]</span>))}</div>)}<div className="mt-2 flex gap-3 text-xs text-muted-foreground"><span>{shot.resolution}</span><span>{shot.duration}s</span></div></>)}
    </div>
  );
}
