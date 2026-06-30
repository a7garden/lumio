import { useEffect, useMemo, useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ImageIcon, ListMusic, Loader2, Play, Sparkles } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjects } from "@/stores/projects";
import { useJobs } from "@/stores/jobs";
import { errorMessage } from "@/lib/errors";
import { generateMusicAsset } from "@/lib/audio";
import { generateLyrics as invokeGenerateLyrics, musicVisualCover } from "@/lib/tauri";
import { coverForMusic, musicCover } from "@/lib/project";
import {
  compileMusicPrompt,
  type GenreChip,
  type MoodChip,
} from "@/lib/music-prompt";

const MOOD_CHIPS: MoodChip[] = [
  "tense", "melancholy", "uplifting", "mysterious",
  "romantic", "epic", "playful", "dreamy",
  "dark", "hopeful", "ominous", "serene",
];
const GENRE_CHIPS: GenreChip[] = [
  "orchestral", "piano", "synthwave", "lofi",
  "rock", "jazz", "electronic", "ambient",
  "acoustic", "cinematic", "choral", "world",
];
const CHIP_MAX = 3;

/** Toggle a chip in `arr`. When at `max`, swap with the oldest. */
function toggleChip<T>(arr: T[], chip: T, max: number): T[] {
  if (arr.includes(chip)) return arr.filter((c) => c !== chip);
  if (arr.length >= max) return [...arr.slice(1), chip];
  return [...arr, chip];
}

export function MusicPage() {
  const current = useProjects((s) => s.current);
  const { t } = useTranslation();
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const [prompt, setPrompt] = useState("");
  const [promptTouched, setPromptTouched] = useState(false);
  const [lyrics, setLyrics] = useState("");
  const [useLyrics, setUseLyrics] = useState(false);
  const [instrumental, setInstrumental] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // §4 — Scene picker, chips, tempo
  const [sceneId, setSceneId] = useState<string>("");
  const [moodChips, setMoodChips] = useState<MoodChip[]>([]);
  const [genreChips, setGenreChips] = useState<GenreChip[]>([]);
  const [tempoBpm, setTempoBpm] = useState<number>(92);

  // Reflect any in-flight music/lyrics job (started from this page or
  // recovered from a persisted jobs.json after restart) into the local
  // `busy` flag. The bell shows the per-job status; this just keeps the
  // button disabled.
  const liveJob = useJobs((s) => {
    for (const id of s.order) {
      const j = s.byId[id];
      if (
        j &&
        (j.kind === "music" || j.kind === "lyrics") &&
        j.refs.projectId === current?.id &&
        (j.status === "queued" || j.status === "running")
      ) {
        return j;
      }
    }
    return null;
  });
  useEffect(() => {
    if (liveJob) setBusy(true);
  }, [liveJob]);

  // Cover (musical re-style) state
  const [coverRefId, setCoverRefId] = useState("");
  const [coverPrompt, setCoverPrompt] = useState("");

  if (!current) return <NoProject titleKey="music.noProjectTitle" descriptionKey="music.noProjectDescription" />;

  const tracks = current.assets.filter((a) => a.kind === "audio-music");
  const scenes = useMemo(
    () => current.screenplay.acts.flatMap((a) => a.scenes),
    [current.screenplay.acts],
  );
  const selectedScene = sceneId ? scenes.find((s) => s.id === sceneId) : undefined;

  // §4 — Auto-compile the prompt when chips/scene/tempo change and the
  // user has not manually edited the textarea. Once the user types,
  // promptTouched goes true and auto-fill stops (docs/19 §4 step 6).
  useEffect(() => {
    if (promptTouched) return;
    const compiled = compileMusicPrompt({
      project: current,
      scene: selectedScene,
      chips: { moods: moodChips, genres: genreChips },
      tempoBpm,
      freeform: "",
    });
    setPrompt(compiled);
  }, [sceneId, moodChips, genreChips, tempoBpm, promptTouched, current, selectedScene]);

  // §3.1 — Lyrics panel visibility: show when instrumental is off OR
  // the user already has lyrics text. Instrumental on + no lyrics =
  // panel hidden.
  const lyricsVisible = !instrumental || lyrics.trim().length > 0;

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
      setPromptTouched(false);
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
      setInstrumental(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // Refine existing lyrics: upstream `mode: "editing"` with the
  // current lyrics as the seed (docs/19 §3.2).
  async function refineLyrics() {
    if (!lyrics.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const theme = prompt.trim() || current!.scenario.slice(0, 200) || "a film";
      const text = await invokeGenerateLyrics(theme, lyrics);
      setLyrics(text);
      setUseLyrics(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // §3.1 — Toggle instrumental. Turning on with existing lyrics keeps
  // the lyrics (they are not discarded) but hides the panel until the
  // user turns instrumental off again.
  function toggleInstrumental() {
    setInstrumental((prev) => !prev);
    if (instrumental) {
      // turning OFF instrumental → show panel, auto-use lyrics if present
      if (lyrics.trim()) setUseLyrics(true);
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

  // §7 — Generate visual cover art for a track. The result is a new
  // `image` Asset with `source.coverForMusicAssetId` pointing back to
  // the music asset, rendered as a thumbnail on the track card.
  async function generateCoverArt(trackId: string) {
    setBusy(true);
    setError(null);
    try {
      const visualPrompt = prompt.trim() || t("music.visualCover.stylePlaceholder");
      const asset = await musicVisualCover(current!.id, trackId, visualPrompt, "1:1");
      mutate((p) => ({ ...p, assets: [...p.assets, asset] }));
      await persist();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
   }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <ListMusic className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("music.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("music.subtitle")}</p>
        </div>
      </div>

      {/* Compose */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t("music.generate")}</CardTitle>
          <CardDescription>{t("music.generateDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={generate} className="flex flex-col gap-4">
            {/* §4 Scene picker — only when screenplay has scenes */}
            {scenes.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <Label>{t("music.compose.scenePicker")}</Label>
                <Select value={sceneId} onValueChange={setSceneId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("music.compose.sceneWhole")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">{t("music.compose.sceneWhole")}</SelectItem>
                    {scenes.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.heading}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* §4 Mood chips */}
            <div className="flex flex-col gap-1.5">
              <Label>{t("music.compose.moodChips")}</Label>
              <div className="flex flex-wrap gap-1.5">
                {MOOD_CHIPS.map((chip) => (
                  <Badge
                    key={chip}
                    variant={moodChips.includes(chip) ? "default" : "outline"}
                    className="cursor-pointer"
                    onClick={() => setMoodChips((prev) => toggleChip(prev, chip, CHIP_MAX))}
                  >
                    {t(`music.chip.mood.${chip}`)}
                  </Badge>
                ))}
              </div>
            </div>

            {/* §4 Genre chips */}
            <div className="flex flex-col gap-1.5">
              <Label>{t("music.compose.genreChips")}</Label>
              <div className="flex flex-wrap gap-1.5">
                {GENRE_CHIPS.map((chip) => (
                  <Badge
                    key={chip}
                    variant={genreChips.includes(chip) ? "default" : "outline"}
                    className="cursor-pointer"
                    onClick={() => setGenreChips((prev) => toggleChip(prev, chip, CHIP_MAX))}
                  >
                    {t(`music.chip.genre.${chip}`)}
                  </Badge>
                ))}
              </div>
            </div>

            {/* §4 Tempo slider */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label>{t("music.compose.tempo")}</Label>
                <span className="text-xs text-muted-foreground">{tempoBpm} BPM</span>
              </div>
              <Slider
                value={tempoBpm}
                min={60}
                max={160}
                step={1}
                onChange={setTempoBpm}
                aria-label={t("music.compose.tempo")}
              />
            </div>

            {/* Prompt — auto-compiled from chips/scene; editable */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="music-prompt">{t("music.prompt")}</Label>
              <Textarea
                id="music-prompt"
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  setPromptTouched(true);
                }}
                placeholder={t("music.promptPlaceholder")}
                rows={3}
              />
              <p className="text-xs text-muted-foreground">{t("music.compose.promptHelp")}</p>
            </div>

            {/* §3.1 Instrumental toggle */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={draftLyrics}
                disabled={busy}
                className="flex items-center gap-1.5 text-sm text-primary hover:underline disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t("music.lyrics.draft")}
              </button>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={instrumental}
                  onChange={toggleInstrumental}
                  className="accent-[var(--primary)]"
                />
                {t("music.instrumental")}
              </label>
            </div>

            {/* §3.1 Lyrics panel — visible when !instrumental OR lyrics exist */}
            {lyricsVisible && (
              <div className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="music-lyrics">{t("music.lyrics.title")}</Label>
                  <button
                    type="button"
                    onClick={refineLyrics}
                    disabled={busy || !lyrics.trim()}
                    className="flex items-center gap-1.5 text-xs text-primary hover:underline disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3" />
                    {t("music.lyrics.refine")}
                  </button>
                </div>
                <Textarea
                  id="music-lyrics"
                  value={lyrics}
                  onChange={(e) => setLyrics(e.target.value)}
                  rows={5}
                  placeholder="[Verse]&#10;...&#10;&#10;[Chorus]&#10;..."
                />
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={useLyrics}
                      onChange={(e) => setUseLyrics(e.target.checked)}
                      className="accent-[var(--primary)]"
                    />
                    {t("music.lyrics.use")}
                  </label>
                  <span className="text-xs text-muted-foreground">{lyrics.length}</span>
                </div>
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

      {/* Re-style (musical cover) */}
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
                  placeholder={t("music.cover.promptPlaceholder")}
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

      {/* §6 Track library */}
      {tracks.length > 0 && (
        <div className="mt-6 flex flex-col gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">{t("music.tracks.title")}</h2>
          {tracks.map((track) => {
            const cover = coverForMusic(current.assets, track.id);
            return (
              <Card key={track.id}>
                <CardContent className="flex items-center gap-3 py-3">
                  {cover ? (
                    <img
                      src={convertFileSrc(cover.path)}
                      alt="cover"
                      className="h-12 w-12 shrink-0 rounded object-cover"
                    />
                  ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-muted">
                      <ImageIcon className="h-4 w-4 text-muted-foreground" />
                    </div>
                  )}
                  <audio src={convertFileSrc(track.path)} controls className="h-8 flex-1" />
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => generateCoverArt(track.id)}
                    disabled={busy}
                    title={t("music.visualCover.generate")}
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                  </Button>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {new Date(track.createdAt).toLocaleTimeString()}
                  </span>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
