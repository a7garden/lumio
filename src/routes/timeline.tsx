import { useCallback, useEffect, useRef, useState } from "react";
import { NoProject } from "@/components/no-project";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  Clapperboard,
  Film,
  Music,
  Plus,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjects } from "@/stores/projects";
import {
  addClip,
  autoAssemble,
  compatibleAssets,
  emptyTimeline,
  moveClipToTrack,
  removeClip,
  setTrackMuted,
  setTrackVolume,
  totalDurationMs,
  TRACK_KINDS,
  TRANSITIONS,
  updateClip,
} from "@/lib/timeline";
import { type Clip, type Project, type Track } from "@/lib/project";

const LANE_HEIGHT = 56;
const HEADER_WIDTH = 160;

type DragMode = "move" | "trimLeft" | "trimRight";
interface DragState {
  clipId: string;
  mode: DragMode;
  startX: number;
  startMs: number;
  inMs: number;
  outMs: number;
}

/** Timeline workspace: a multi-track editor (docs/05 §7, docs/11). Clips are
 *  placed on video / dialogue / music / sfx tracks, trimmed, aligned, and
 *  composited to a final MP4 by the FFmpeg sidecar. */
export function TimelinePage() {
  const current = useProjects((s) => s.current);

  if (!current) return <NoProject titleKey="timeline.noProjectTitle" descriptionKey="timeline.noProjectDescription" />;

  return <TimelineEditor project={current} />;
}

function TimelineEditor({ project }: { project: Project }) {
  const { t } = useTranslation();
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const [scale, setScale] = useState(0.08); // px per ms
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const timeline = project.timeline?.tracks?.length ? project.timeline : emptyTimeline();
  const total = Math.max(totalDurationMs(timeline), 5000);
  const laneWidth = Math.max(total * scale + 200, 600);

  function commit(next: Project["timeline"]) {
    mutate((p) => ({ ...p, timeline: next }));
    void persist();
  }

  // --- Drag (move / trim) ----------------------------------------------------
  const dragRef = useRef<DragState | null>(null);

  const onDragMove = useCallback((e: PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dxMs = Math.round((e.clientX - d.startX) / scaleRef.current);
    mutate((p) => {
      if (!p.timeline) return p;
      const patch = dragPatch(d, dxMs);
      return { ...p, timeline: updateClip(p.timeline, d.clipId, patch) };
    });
  }, [mutate]);

  const onDragUp = useCallback(() => {
    dragRef.current = null;
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragUp);
    void persist();
  }, [onDragMove, persist]);

  function beginDrag(e: React.PointerEvent, clip: Clip, mode: DragMode) {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = {
      clipId: clip.id,
      mode,
      startX: e.clientX,
      startMs: clip.startMs,
      inMs: clip.inMs,
      outMs: clip.outMs,
    };
    setSelectedId(clip.id);
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragUp);
  }

  useEffect(() => {
    return () => {
      window.removeEventListener("pointermove", onDragMove);
      window.removeEventListener("pointerup", onDragUp);
    };
  }, [onDragMove, onDragUp]);

  const selectedClip = (() => {
    if (!selectedId) return null;
    for (const tr of timeline.tracks) {
      const c = tr.clips.find((x) => x.id === selectedId);
      if (c) return { clip: c, track: tr };
    }
    return null;
  })();

  function handleAssemble() {
    commit(autoAssemble(project));
  }

  function handleAdd(track: Track) {
    const assets = compatibleAssets(project, track.kind);
    if (assets.length === 0) return;
    // Append the first unused asset at the track's tail.
    commit(addClip(timeline, track.id, assets[0]!));
  }

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Film className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">{t("timeline.title")}</h1>
            <p className="text-sm text-muted-foreground">{t("timeline.subtitle")}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={handleAssemble}>
            <Wand2 className="h-4 w-4" />
            {t("timeline.assemble")}
          </Button>
          <Button asChild>
            <Link to="/render">{t("timeline.toRender")}</Link>
          </Button>
        </div>
      </div>

      <div className="mt-4 flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => setScale((s) => Math.max(0.02, s / 1.4))}>
          <ZoomOut className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setScale((s) => Math.min(0.5, s * 1.4))}>
          <ZoomIn className="h-4 w-4" />
        </Button>
        <span className="text-xs text-muted-foreground">
          {t("timeline.totalDuration", { seconds: Math.round(total / 1000) })}
        </span>
      </div>

      <Card className="mt-3 overflow-hidden">
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <div style={{ width: HEADER_WIDTH + laneWidth }}>
              {/* Ruler */}
              <div className="flex border-b border-border">
                <div className="shrink-0 border-r border-border" style={{ width: HEADER_WIDTH }} />
                <Ruler total={total} scale={scale} />
              </div>

              {timeline.tracks.map((track) => (
                <TrackRow
                  key={track.id}
                  project={project}
                  track={track}
                  scale={scale}
                  laneWidth={laneWidth}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onBeginDrag={beginDrag}
                  onToggleMute={() => commit(setTrackMuted(timeline, track.id, !track.muted))}
                  onVolume={(v) => commit(setTrackVolume(timeline, track.id, v))}
                  onAdd={() => handleAdd(track)}
                />
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {selectedClip ? (
        <ClipInspector
          clip={selectedClip.clip}
          track={selectedClip.track}
          timeline={timeline}
          onChange={(next) => commit(next)}
        />
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">{t("timeline.selectHint")}</p>
      )}
    </div>
  );
}

function dragPatch(d: DragState, dxMs: number): Partial<Clip> {
  switch (d.mode) {
    case "move":
      return { startMs: Math.max(0, d.startMs + dxMs) };
    case "trimRight":
      return { outMs: Math.max(d.inMs + 200, d.outMs + dxMs) };
    case "trimLeft": {
      const delta = Math.min(dxMs, d.outMs - d.inMs - 200);
      const startMs = Math.max(0, d.startMs + delta);
      return { startMs, inMs: Math.max(0, d.inMs + (startMs - d.startMs)) };
    }
  }
}

function Ruler({ total, scale }: { total: number; scale: number }) {
  const stepSec = scale < 0.04 ? 10 : scale < 0.1 ? 5 : 2;
  const marks: number[] = [];
  for (let s = 0; s * 1000 <= total + 1000; s += stepSec) marks.push(s);
  return (
    <div className="relative h-7" style={{ width: total * scale + 200 }}>
      {marks.map((s) => (
        <div key={s} className="absolute top-0 flex h-full flex-col justify-between" style={{ left: s * 1000 * scale }}>
          <div className="h-2 w-px bg-border" />
          <span className="text-[10px] text-muted-foreground">{fmt(s)}</span>
        </div>
      ))}
    </div>
  );
}

function TrackRow({
  project,
  track,
  scale,
  laneWidth,
  selectedId,
  onSelect,
  onBeginDrag,
  onToggleMute,
  onVolume,
  onAdd,
}: {
  project: Project;
  track: Track;
  scale: number;
  laneWidth: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onBeginDrag: (e: React.PointerEvent, clip: Clip, mode: DragMode) => void;
  onToggleMute: () => void;
  onVolume: (v: number) => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  const muted = track.muted ?? false;
  const volume = track.volume ?? 1;
  const icon = track.kind === "video" ? Film : track.kind === "music" ? Music : Volume2;

  return (
    <div className="flex border-b border-border">
      <div className="shrink-0 flex flex-col gap-1 border-r border-border p-2" style={{ width: HEADER_WIDTH }}>
        <div className="flex items-center gap-1.5">
          {(() => {
            const Icon = icon;
            return <Icon className="h-3.5 w-3.5 text-muted-foreground" />;
          })()}
          <span className="text-xs font-medium">{t(`timeline.track.${track.kind}`)}</span>
          <Badge variant={muted ? "outline" : "secondary"} className="ml-auto px-1.5">
            {track.clips.length}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={onToggleMute} title={t("timeline.mute")}>
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </Button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => onVolume(Number(e.target.value))}
            className="h-1 flex-1"
            disabled={muted}
          />
          <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={onAdd} title={t("timeline.addClip")}>
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div
        className="relative"
        style={{ width: laneWidth, height: LANE_HEIGHT }}
        onPointerDown={() => onSelect(null)}
      >
        {track.clips.map((clip) => (
          <ClipBlock
            key={clip.id}
            project={project}
            clip={clip}
            scale={scale}
            selected={clip.id === selectedId}
            muted={muted}
            onSelect={() => onSelect(clip.id)}
            onBeginDrag={onBeginDrag}
          />
        ))}
      </div>
    </div>
  );
}

function ClipBlock({
  project,
  clip,
  scale,
  selected,
  muted,
  onSelect,
  onBeginDrag,
}: {
  project: Project;
  clip: Clip;
  scale: number;
  selected: boolean;
  muted: boolean;
  onSelect: () => void;
  onBeginDrag: (e: React.PointerEvent, clip: Clip, mode: DragMode) => void;
}) {
  const asset = project.assets.find((a) => a.id === clip.assetId);
  const left = clip.startMs * scale;
  const width = Math.max((clip.outMs - clip.inMs) * scale, 8);
  const isVideo = asset?.kind === "video";
  return (
    <div
      className={`group absolute top-1 flex cursor-grab items-center overflow-hidden rounded border bg-card text-card-foreground active:cursor-grabbing ${
        selected ? "border-primary ring-1 ring-primary" : "border-border"
      } ${muted ? "opacity-50" : ""}`}
      style={{ left, width, height: LANE_HEIGHT - 8 }}
      onPointerDown={(e) => {
        onSelect();
        onBeginDrag(e, clip, "move");
      }}
      title={asset?.id}
    >
      {/* left trim handle */}
      <div
        className="absolute left-0 top-0 h-full w-1.5 cursor-ew-resize bg-primary/40 opacity-0 group-hover:opacity-100"
        onPointerDown={(e) => onBeginDrag(e, clip, "trimLeft")}
      />
      {isVideo && asset ? (
        <video src={convertFileSrc(asset.path)} className="h-full w-full object-cover" muted />
      ) : (
        <span className="truncate px-1.5 text-[10px] text-muted-foreground">
          {asset?.id.slice(0, 8) ?? clip.id.slice(0, 8)}
        </span>
      )}
      {/* right trim handle */}
      <div
        className="absolute right-0 top-0 h-full w-1.5 cursor-ew-resize bg-primary/40 opacity-0 group-hover:opacity-100"
        onPointerDown={(e) => onBeginDrag(e, clip, "trimRight")}
      />
    </div>
  );
}

function ClipInspector({
  clip,
  track,
  timeline,
  onChange,
}: {
  clip: Clip;
  track: Track;
  timeline: Project["timeline"];
  onChange: (next: Project["timeline"]) => void;
}) {
  const { t } = useTranslation();
  const duration = clip.outMs - clip.inMs;
  const trans = clip.transitionOut?.kind ?? "none";

  return (
    <Card className="mt-4">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Clapperboard className="h-4 w-4" />
          {t("timeline.clip")}
          <Badge variant="outline">{t(`timeline.track.${track.kind}`)}</Badge>
        </CardTitle>
        <CardDescription>{t("timeline.clipHint")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("timeline.start")}</span>
          <span className="font-mono text-sm">{fmtMs(clip.startMs)}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{t("timeline.duration")}</span>
          <span className="font-mono text-sm">{fmtMs(duration)}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label>{t("timeline.transition")}</Label>
          <Select
            value={trans}
            onValueChange={(v) =>
              onChange(
                updateClip(timeline, clip.id, {
                  transitionOut: v === "none" ? undefined : { kind: v as typeof trans, durationMs: 500 },
                }),
              )
            }
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRANSITIONS.map((tk) => (
                <SelectItem key={tk} value={tk}>
                  {t(`timeline.transitionKind.${tk}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label>{t("timeline.moveToTrack")}</Label>
          <Select
            value={track.id}
            onValueChange={(destId) => onChange(moveClipToTrack(timeline, clip.id, destId))}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRACK_KINDS.map((k) => {
                const tr = timeline.tracks.find((x) => x.kind === k);
                if (!tr) return null;
                return (
                  <SelectItem key={tr.id} value={tr.id}>
                    {t(`timeline.track.${k}`)}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
        <div className="sm:col-span-2 flex justify-end">
          <Button variant="destructive" size="sm" onClick={() => onChange(removeClip(timeline, clip.id))}>
            <Trash2 className="h-4 w-4" />
            {t("timeline.deleteClip")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function fmt(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function fmtMs(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

