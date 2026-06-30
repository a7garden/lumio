import { useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ListMusic, Loader2, Play, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjects } from "@/stores/projects";
import { errorMessage } from "@/lib/errors";
import { generateMusicAsset } from "@/lib/audio";
import { generateLyrics as invokeGenerateLyrics } from "@/lib/tauri";
import { musicCover } from "@/lib/project";

/** Music workspace: generate, lyrics draft, cover re-style (docs/05 §6). */
export function MusicPage() {
  const current = useProjects((s) => s.current);
  const { t } = useTranslation();
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const [prompt, setPrompt] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [useLyrics, setUseLyrics] = useState(false);
  const [instrumental, setInstrumental] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cover state
  const [coverRefId, setCoverRefId] = useState("");
  const [coverPrompt, setCoverPrompt] = useState("");

  if (!current) return <NoProject titleKey="music.noProjectTitle" descriptionKey="music.noProjectDescription" />;

  const tracks = current.assets.filter((a) => a.kind === "audio-music");

  async function generate(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const asset = await generateMusicAsset(current!.id, prompt.trim(), {
        lyrics: useLyrics ? lyrics || undefined : undefined,
        instrumental: useLyrics ? false : instrumental,
      });
      mutate((p) => ({ ...p, assets: [...p.assets, asset] }));
      await persist();
      setPrompt("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function draftLyrics() {
    setBusy(true);
    setError(null);
    try {
      const theme = prompt.trim() || current!.scenario.slice(0, 200) || "a film";
      const text = await invokeGenerateLyrics(theme);
      setLyrics(text);
      setUseLyrics(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function runCover(e: React.FormEvent) {
    e.preventDefault();
    if (!coverRefId || !coverPrompt.trim()) return;
    const refAsset = current!.assets.find((a) => a.id === coverRefId);
    if (!refAsset) return;
    setBusy(true);
    setError(null);
    try {
      const asset = await musicCover(
        current!.id,
        refAsset.path,
        coverPrompt.trim(),
        useLyrics ? lyrics || undefined : undefined,
      );
      mutate((p) => ({ ...p, assets: [...p.assets, asset] }));
      await persist();
      setCoverPrompt("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <ListMusic className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("music.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("music.subtitle")}</p>
        </div>
      </div>

      {/* Generate */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t("music.generate")}</CardTitle>
          <CardDescription>{t("music.generateDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={generate} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="music-prompt">{t("music.prompt")}</Label>
              <Textarea
                id="music-prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={t("music.promptPlaceholder")}
                rows={2}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={draftLyrics}
                disabled={busy}
                className="flex items-center gap-1.5 text-sm text-primary hover:underline"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t("music.lyrics.draft")}
              </button>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={useLyrics ? false : instrumental}
                  onChange={(e) => {
                    setInstrumental(e.target.checked);
                    setUseLyrics(false);
                  }}
                  disabled={useLyrics}
                  className="accent-[var(--primary)]"
                />
                {t("music.instrumental")}
              </label>
            </div>
            {lyrics && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="music-lyrics">{t("music.lyrics.title")}</Label>
                <Textarea
                  id="music-lyrics"
                  value={lyrics}
                  onChange={(e) => setLyrics(e.target.value)}
                  rows={5}
                />
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={useLyrics}
                    onChange={(e) => setUseLyrics(e.target.checked)}
                    className="accent-[var(--primary)]"
                  />
                  {t("music.lyrics.use")}
                </label>
              </div>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end">
              <Button type="submit" disabled={busy || !prompt.trim()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                {busy ? t("common.loading") : t("music.generate")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Cover */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("music.cover.title")}</CardTitle>
          <CardDescription>{t("music.cover.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={runCover} className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label>{t("music.cover.reference")}</Label>
                <Select value={coverRefId} onValueChange={setCoverRefId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("music.cover.referencePlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {tracks.map((tr) => (
                      <SelectItem key={tr.id} value={tr.id}>
                        {new Date(tr.createdAt).toLocaleString()}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="cover-prompt">{t("music.cover.prompt")}</Label>
                <Textarea
                  id="cover-prompt"
                  value={coverPrompt}
                  onChange={(e) => setCoverPrompt(e.target.value)}
                  rows={2}
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={busy || !coverRefId || !coverPrompt.trim()}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {t("music.cover.generate")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {tracks.length > 0 && (
        <div className="mt-4 flex flex-col gap-2">
          {tracks.map((track) => (
            <Card key={track.id}>
              <CardContent className="flex items-center gap-3 py-3">
                <Play className="h-4 w-4 shrink-0 text-muted-foreground" />
                <audio src={convertFileSrc(track.path)} controls className="h-8 flex-1" />
                <span className="shrink-0 text-xs text-muted-foreground">
                  {new Date(track.createdAt).toLocaleTimeString()}
                </span>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

