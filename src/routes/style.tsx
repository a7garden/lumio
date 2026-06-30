import { useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { Loader2, Palette, RotateCcw, Save } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjects } from "@/stores/projects";
import {
  DEFAULT_VISUAL_DIRECTION,
  applyPreset,
  compileMoodHint,
  compileStyleBrief,
  compileStyleSuffix,
} from "@/lib/style";
import { STYLE_PRESETS } from "@/lib/style-presets";
import type {
  LightingTag,
  PaletteScheme,
  RenderMedium,
  VisualDirection,
} from "@/lib/project";
import { cn } from "@/lib/utils";

const MEDIUMS: { value: RenderMedium; labelKey: string }[] = [
  { value: "live-action", labelKey: "style.medium.liveAction" },
  { value: "3d-animation", labelKey: "style.medium.threeDAnimation" },
  { value: "2d-anime", labelKey: "style.medium.twoDAnime" },
  { value: "2d-cartoon", labelKey: "style.medium.twoDCartoon" },
  { value: "watercolor", labelKey: "style.medium.watercolor" },
  { value: "oil-painting", labelKey: "style.medium.oilPainting" },
  { value: "concept-art", labelKey: "style.medium.conceptArt" },
  { value: "stop-motion", labelKey: "style.medium.stopMotion" },
  { value: "pixel-art", labelKey: "style.medium.pixelArt" },
  { value: "noir-bw", labelKey: "style.medium.noirBw" },
];

const CINEMATOGRAPHY_VOCAB = [
  "anamorphic",
  "35mm",
  "shallow depth of field",
  "handheld",
  "documentary",
  "filmic",
  "wide-angle",
  "telephoto",
];

const SCHEMES: { value: PaletteScheme; labelKey: string }[] = [
  { value: "natural", labelKey: "style.scheme.natural" },
  { value: "teal-orange", labelKey: "style.scheme.tealOrange" },
  { value: "monochrome", labelKey: "style.scheme.monochrome" },
  { value: "duotone", labelKey: "style.scheme.duotone" },
  { value: "pastel", labelKey: "style.scheme.pastel" },
  { value: "high-contrast", labelKey: "style.scheme.highContrast" },
];

const LIGHTINGS: { value: LightingTag; labelKey: string }[] = [
  { value: "naturalistic", labelKey: "style.lighting.naturalistic" },
  { value: "high-key", labelKey: "style.lighting.highKey" },
  { value: "low-key", labelKey: "style.lighting.lowKey" },
  { value: "neon", labelKey: "style.lighting.neon" },
  { value: "golden-hour", labelKey: "style.lighting.goldenHour" },
  { value: "moody", labelKey: "style.lighting.moody" },
];

/** Visual-direction workspace. The single project-wide aesthetic source of
 *  truth that every generator compiles from (docs/06 style line). Set at
 *  creation, editable any time. */
export function StylePage() {
  const { t } = useTranslation();
  const current = useProjects((s) => s.current);
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);

  const [dir, setDir] = useState<VisualDirection>(
    current?.visualDirection ?? DEFAULT_VISUAL_DIRECTION,
  );
  const [presetId, setPresetId] = useState<string | undefined>(current?.stylePresetId);
  const [saving, setSaving] = useState(false);
  const [moodInput, setMoodInput] = useState("");

  if (!current) {
    return (
      <NoProject
        titleKey="style.noProjectTitle"
        descriptionKey="style.noProjectDescription"
      />
    );
  }

  const dirty =
    JSON.stringify(dir) !== JSON.stringify(current.visualDirection) ||
    presetId !== current.stylePresetId;

  /** Apply a manual field edit; clears the preset badge since it's no longer a
   *  pure preset application. */
  function patch(p: Partial<VisualDirection>) {
    setDir((d) => ({ ...d, ...p, palette: { ...d.palette, ...p.palette } }));
    setPresetId(undefined);
  }

  async function save() {
    setSaving(true);
    mutate((proj) => ({ ...proj, visualDirection: dir, stylePresetId: presetId }));
    await persist();
    setSaving(false);
  }

  function toggleCinematography(tag: string) {
    patch({
      cinematography: dir.cinematography.includes(tag)
        ? dir.cinematography.filter((c) => c !== tag)
        : [...dir.cinematography, tag],
    });
  }

  function addMood() {
    const tag = moodInput.trim();
    if (tag && !dir.mood.includes(tag)) patch({ mood: [...dir.mood, tag] });
    setMoodInput("");
  }

  function removeMood(tag: string) {
    patch({ mood: dir.mood.filter((m) => m !== tag) });
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Palette className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">{t("style.title")}</h1>
            <p className="text-sm text-muted-foreground">{t("style.subtitle")}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setDir({ ...DEFAULT_VISUAL_DIRECTION });
              setPresetId(undefined);
            }}
            disabled={!dirty && !presetId}
          >
            <RotateCcw className="h-4 w-4" />
            {t("style.reset")}
          </Button>
          <Button onClick={save} disabled={!dirty || saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {t("style.save")}
          </Button>
        </div>
      </div>

      {/* Presets — the badge row */}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t("style.presetTitle")}</CardTitle>
          <CardDescription>{t("style.presetHint")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {STYLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setDir(applyPreset(DEFAULT_VISUAL_DIRECTION, preset.direction));
                setPresetId(preset.id);
              }}
              className={cn(
                "rounded-full border px-3 py-1.5 text-sm transition-colors",
                presetId === preset.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border hover:bg-sidebar-accent/60",
              )}
            >
              {t(preset.labelKey)}
            </button>
          ))}
        </CardContent>
      </Card>

      {/* Medium */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("style.mediumTitle")}</CardTitle>
          <CardDescription>{t("style.mediumHint")}</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {MEDIUMS.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => patch({ medium: m.value })}
              className={cn(
                "rounded-md border px-3 py-2 text-sm transition-colors",
                dir.medium === m.value
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:bg-sidebar-accent/60",
              )}
            >
              {t(m.labelKey)}
            </button>
          ))}
        </CardContent>
      </Card>

      {/* Sliders */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("style.toneTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <SliderRow
            label={t("style.realism")}
            left={t("style.stylized")}
            right={t("style.photoreal")}
            value={dir.realism}
            onChange={(v) => patch({ realism: v })}
          />
          <SliderRow
            label={t("style.warmth")}
            left={t("style.cool")}
            right={t("style.warm")}
            value={(dir.palette.warmth + 1) / 2}
            onChange={(v) => patch({ palette: { ...dir.palette, warmth: v * 2 - 1 } })}
          />
          <SliderRow
            label={t("style.saturation")}
            left={t("style.muted")}
            right={t("style.vibrant")}
            value={dir.palette.saturation}
            onChange={(v) => patch({ palette: { ...dir.palette, saturation: v } })}
          />
          <SliderRow
            label={t("style.grain")}
            left={t("style.clean")}
            right={t("style.heavy")}
            value={dir.filmGrain}
            onChange={(v) => patch({ filmGrain: v })}
          />
        </CardContent>
      </Card>

      {/* Scheme + lighting */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("style.colorTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label>{t("style.schemeTitle")}</Label>
            <Select
              value={dir.palette.scheme}
              onValueChange={(v) => patch({ palette: { ...dir.palette, scheme: v as PaletteScheme } })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCHEMES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {t(s.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>{t("style.lightingTitle")}</Label>
            <Select
              value={dir.lighting}
              onValueChange={(v) => patch({ lighting: v as LightingTag })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LIGHTINGS.map((l) => (
                  <SelectItem key={l.value} value={l.value}>
                    {t(l.labelKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Cinematography tags */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("style.cinematography")}</CardTitle>
          <CardDescription>{t("style.cinematographyHint")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {CINEMATOGRAPHY_VOCAB.map((tag) => {
            const active = dir.cinematography.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={() => toggleCinematography(tag)}
                className={cn(
                  "rounded-full border px-3 py-1 text-sm transition-colors",
                  active
                    ? "border-primary bg-primary/10"
                    : "border-border text-muted-foreground hover:bg-sidebar-accent/60",
                )}
              >
                {tag}
              </button>
            );
          })}
        </CardContent>
      </Card>

      {/* Mood tags */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("style.mood")}</CardTitle>
          <CardDescription>{t("style.moodHint")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {dir.mood.map((tag) => (
              <Badge key={tag} variant="secondary" className="gap-1">
                {tag}
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => removeMood(tag)}
                  aria-label={t("style.removeMood")}
                >
                  ×
                </button>
              </Badge>
            ))}
            {dir.mood.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("style.moodEmpty")}</p>
            )}
          </div>
          <div className="flex gap-2">
            <Input
              value={moodInput}
              onChange={(e) => setMoodInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addMood();
                }
              }}
              placeholder={t("style.moodPlaceholder")}
            />
            <Button type="button" variant="secondary" onClick={addMood} disabled={!moodInput.trim()}>
              {t("style.addMood")}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Era + freeform */}
      <Card className="mt-4">
        <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="style-era">{t("style.era")}</Label>
            <Input
              id="style-era"
              value={dir.era ?? ""}
              onChange={(e) => patch({ era: e.target.value || undefined })}
              placeholder={t("style.eraPlaceholder")}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="style-freeform">{t("style.freeform")}</Label>
            <Textarea
              id="style-freeform"
              value={dir.freeform ?? ""}
              onChange={(e) => patch({ freeform: e.target.value || undefined })}
              placeholder={t("style.freeformPlaceholder")}
              rows={2}
            />
          </div>
        </CardContent>
      </Card>

      {/* Live preview */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{t("style.preview")}</CardTitle>
          <CardDescription>{t("style.previewHint")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <PreviewLine label={t("style.previewSuffix")} value={compileStyleSuffix(dir)} />
          <PreviewLine label={t("style.previewBrief")} value={compileStyleBrief(dir)} />
          <PreviewLine label={t("style.previewMood")} value={compileMoodHint(dir) || "—"} />
        </CardContent>
      </Card>
    </div>
  );
}

function SliderRow({
  label,
  left,
  right,
  value,
  onChange,
}: {
  label: string;
  left: string;
  right: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        <span className="text-xs text-muted-foreground">{value.toFixed(2)}</span>
      </div>
      <Slider value={value} onChange={onChange} aria-label={label} />
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{left}</span>
        <span>{right}</span>
      </div>
    </div>
  );
}

function PreviewLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <code className="rounded bg-secondary px-2 py-1 text-xs">{value}</code>
    </div>
  );
}
