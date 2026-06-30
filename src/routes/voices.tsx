import { useEffect, useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Loader2, Mic, Volume2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
} from "@/components/ui/card";
import { useProjects } from "@/stores/projects";
import { useJobs } from "@/stores/jobs";
import { defaultVoice, synthesizeLine } from "@/lib/audio";
import { afterSpeechSynthesis } from "@/lib/savepoints";
import type { Asset, Project } from "@/lib/project";
import { errorMessage } from "@/lib/errors";

/** Dialogue/voice workspace: synthesize each screenplay line (docs/05 §5). */
export function VoicesPage() {
  const current = useProjects((s) => s.current);
  const { t } = useTranslation();

  if (!current) return <NoProject titleKey="voices.noProjectTitle" descriptionKey="voices.noProjectDescription" />;

  const lines = current.screenplay.acts.flatMap((a) =>
    a.scenes.flatMap((s) =>
      s.dialogue.map((d) => ({ line: d, sceneHeading: s.heading })),
    ),
  );

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Mic className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("voices.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("voices.subtitle")}</p>
        </div>
      </div>

      {lines.length === 0 ? (
        <div className="mt-6 rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          {t("voices.empty")}
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-2">
          {lines.map(({ line, sceneHeading }) => (
            <LineRow
              key={line.id}
              project={current}
              lineId={line.id}
              characterId={line.characterId}
              text={line.text}
              direction={line.direction}
              sceneHeading={sceneHeading}
              audioAssetId={line.audioAssetId}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function LineRow(props: {
  project: Project;
  lineId: string;
  characterId: string;
  text: string;
  direction?: string;
  sceneHeading: string;
  audioAssetId?: string;
}) {
  const { t } = useTranslation();
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reattach to a running speech job for this line, if any. The catalog
  // uses the dialog line id as a free-form `extra` tag so the page can
  // locate its job after navigation.
  const liveSpeech = useJobs((s) => {
    for (const id of s.order) {
      const j = s.byId[id];
      if (
        j &&
        j.kind === "speech" &&
        j.refs.projectId === props.project.id &&
        j.refs.extra?.["lineId"] === props.lineId &&
        (j.status === "queued" || j.status === "running")
      ) {
        return j;
      }
    }
    return null;
  });
  useEffect(() => {
    if (liveSpeech) setBusy(true);
  }, [liveSpeech]);

  const audio = props.audioAssetId ? props.project.assets.find((a) => a.id === props.audioAssetId) : undefined;


  async function synthesize() {
    setBusy(true);
    setError(null);
    try {
      const asset: Asset = await synthesizeLine(
        props.project.id,
        props.text,
        defaultVoice(props.project.locale),
      );
      mutate((p) => ({
        ...p,
        assets: [...p.assets, asset],
        screenplay: {
          ...p.screenplay,
          acts: p.screenplay.acts.map((act) => ({
            ...act,
            scenes: act.scenes.map((scene) => ({
              ...scene,
              dialogue: scene.dialogue.map((d) =>
                d.id === props.lineId ? { ...d, audioAssetId: asset.id } : d,
              ),
            })),
          })),
        },
      }));
      await persist();
      await afterSpeechSynthesis(props.project.id, props.sceneHeading, 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex items-center gap-3 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-primary">{props.characterId}</span>
            {props.direction && (
              <span className="text-xs text-muted-foreground">({props.direction})</span>
            )}
            <Badge variant="outline" className="font-normal">
              {props.sceneHeading}
            </Badge>
          </div>
          <p className="mt-0.5 text-sm text-foreground">{props.text}</p>
          {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
        </div>
        {audio && (
          <audio
            src={convertFileSrc(audio.path)}
            controls
            className="h-8 w-48 shrink-0"
          />
        )}
        <Button size="sm" variant={audio ? "outline" : "default"} onClick={synthesize} disabled={busy}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Volume2 className="h-3.5 w-3.5" />}
          {busy ? t("common.loading") : t("voices.synthesize")}
        </Button>
      </CardContent>
    </Card>
  );
}

