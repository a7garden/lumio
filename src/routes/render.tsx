import { useEffect, useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Loader2, MonitorPlay } from "lucide-react";
import { Button } from "@/components/ui/button";
import { afterRender } from "@/lib/savepoints";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjects } from "@/stores/projects";
import { useJobs } from "@/stores/jobs";
import {
  renderJobRecord,
  renderRun,
  type RenderCodec,
  type RenderJob,
  type RenderOptions,
  type RenderResolution,
  type RenderResult,
} from "@/lib/project";
import { errorMessage } from "@/lib/errors";
import { useUsage } from "@/stores/usage";

const RESOLUTIONS: RenderResolution[] = ["720p", "1080p", "4k"];
const CODECS: RenderCodec[] = ["h264", "h265", "vp9"];

const DEFAULT_OPTIONS: RenderOptions = {
  resolution: "1080p",
  fps: 24,
  format: "mp4",
  codec: "h264",
  twoPass: false,
};

export function RenderPage() {
  const current = useProjects((s) => s.current);
  const { t } = useTranslation();
  const addLedger = useUsage((s) => s.addLedgerEntry);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RenderResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<RenderOptions>(DEFAULT_OPTIONS);
  const [bitrate, setBitrate] = useState("8000");

  // Reflect any in-flight render job from the catalog into the local
  // `busy` flag. If a render was started in another route (or survived
  // a remount via the persisted jobs.json), the page reattaches.
  const renderJob = useJobs((s) => {
    for (const id of s.order) {
      const j = s.byId[id];
      if (j && j.kind === "render" && j.refs.projectId === current?.id) {
        if (j.status === "queued" || j.status === "running") return j;
      }
    }
    return null;
  });
  useEffect(() => {
    setBusy(!!renderJob);
    if (renderJob && renderJob.status === "succeeded" && renderJob.result.outputPath) {
      setResult({ outputPath: renderJob.result.outputPath, log: "" });
    }
  }, [renderJob]);

  if (!current) return <NoProject titleKey="render.noProjectTitle" descriptionKey="render.noProjectDescription" />;

  const clipCount = current.assets.filter((a) => a.kind === "video").length;

  async function render() {
    setBusy(true);
    setError(null);
    try {
      const opts: RenderOptions = {
        ...options,
        bitrateKbps: parseInt(bitrate, 10) || undefined,
      };
      const startedAt = new Date().toISOString();
      const res = await renderRun(current!);
      const job: RenderJob = {
        id: `job-${Date.now()}`,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: "done",
        outputPath: res.outputPath,
        ffmpegLog: res.log,
        options: opts,
      };
      await renderJobRecord(current!.id, job);
      // Rough render cost: 0.05 USD / minute, debited to the local ledger.
      const durationSec = (current!.timeline.durationMs || 0) / 1000;
      const minutes = Math.max(1, Math.ceil(durationSec / 60));
      addLedger({
        id: `entry-${Date.now()}`,
        kind: "video",
        costUsd: 0.05 * minutes,
        currency: "USD",
        model: opts.codec,
        occurredAt: new Date().toISOString(),
        label: `Render (${minutes}m)`,
      });
      await afterRender(current!.id, options.resolution);
      setResult(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <MonitorPlay className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("render.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("render.subtitle")}</p>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t("render.options.title")}</CardTitle>
          <CardDescription>
            {t("render.clipCount", { count: clipCount })}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="flex flex-col gap-1.5">
              <Label>{t("render.options.resolution")}</Label>
              <Select
                value={options.resolution}
                onValueChange={(v) =>
                  setOptions((o) => ({ ...o, resolution: v as RenderResolution }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RESOLUTIONS.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="render-fps">{t("render.options.fps")}</Label>
              <Input
                id="render-fps"
                type="number"
                min="1"
                value={options.fps}
                onChange={(e) =>
                  setOptions((o) => ({ ...o, fps: parseInt(e.target.value, 10) || 24 }))
                }
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("render.options.codec")}</Label>
              <Select
                value={options.codec}
                onValueChange={(v) =>
                  setOptions((o) => ({ ...o, codec: v as RenderCodec }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CODECS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="render-bitrate">{t("render.options.bitrate")}</Label>
              <Input
                id="render-bitrate"
                type="number"
                min="500"
                value={bitrate}
                onChange={(e) => setBitrate(e.target.value)}
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={options.twoPass}
              onChange={(e) => setOptions((o) => ({ ...o, twoPass: e.target.checked }))}
              className="accent-[var(--primary)]"
            />
            {t("render.options.twoPass")}
          </label>
          <Button onClick={render} disabled={busy || clipCount === 0} className="w-fit">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MonitorPlay className="h-4 w-4" />}
            {busy ? t("render.rendering") : t("render.render")}
          </Button>

          {error && <p className="text-sm text-destructive">{error}</p>}

          {result && (
            <div className="flex flex-col gap-2">
              <video
                src={convertFileSrc(result.outputPath)}
                controls
                className="w-full rounded-md border border-border bg-black"
              />
              <p className="text-xs text-muted-foreground">
                {t("render.outputPath")}: <code>{result.outputPath}</code>
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

