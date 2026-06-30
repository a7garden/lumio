import { useState } from "react";
import { NoProject } from "@/components/no-project";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Check, Clapperboard, Images, Loader2, Plus, RefreshCw, Sparkles, Trash2, User, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ImageLightbox } from "@/components/image-lightbox";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjects } from "@/stores/projects";
import { generateAndPersistImage } from "@/lib/assets";
import { compileStyleBrief } from "@/lib/style";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import {
  AGE_BANDS,
  BUILD_TAGS,
  GENDER_PRESENTATIONS,
  HAIR_LENGTHS,
  HAIR_COLORS,
  EYE_COLORS,
  FEATURE_CHIPS,
  WEATHER_TAGS,
  ATMOSPHERE_CHIPS,
  insertPhrase,
  compileLocationBrief,
  DEFAULT_LOCATION_STATE,
  type LocationBadgeState,
} from "@/lib/lookdev-brief";
import type { Asset, Character, Project, Reference } from "@/lib/project";
import { assetResolveUrl } from "@/lib/project";

/** Look-dev workspace: establish characters and location references before any
 *  video is generated (the reference-first principle, docs/05 §3). */
export function LookDevPage() {
  const current = useProjects((s) => s.current);
  const { t } = useTranslation();

  if (!current) return <NoProject titleKey="lookDev.noProjectTitle" descriptionKey="lookDev.noProjectDescription" />;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Images className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("lookDev.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("lookDev.subtitle")}</p>
        </div>
      </div>

      <CharactersSection project={current} />
      <LocationsSection project={current} />
      <SceneEnvironmentSection project={current} />
    </div>
  );
}

function useLookDevActions() {
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);

  function addAsset(asset: Asset, apply: (p: Project) => Project) {
    mutate((p) => apply({ ...p, assets: [...p.assets, asset] }));
  }

  return { mutate, persist, addAsset };
}

function CharactersSection({ project }: { project: Project }) {
  const { t } = useTranslation();
  const { mutate, persist } = useLookDevActions();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  async function addCharacter(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() && !description.trim()) return;
    const character: Character = {
      id: `char-${uid()}`,
      name: name.trim() || t("lookDev.untitledCharacter"),
      description: description.trim(),
      appearance: description.trim() || undefined,
      altImages: [],
      source: "manual",
    };
    mutate((p) => ({
      ...p,
      lookDev: { ...p.lookDev, characters: [...p.lookDev.characters, character] },
    }));
    await persist();
    setName("");
    setDescription("");
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <User className="h-4 w-4" />
          {t("lookDev.characters")}
        </CardTitle>
        <CardDescription>{t("lookDev.charactersDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {project.lookDev.characters.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {project.lookDev.characters.map((c) => (
              <CharacterCard key={c.id} project={project} character={c} />
            ))}
          </div>
        )}

        <form onSubmit={addCharacter} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="char-name">{t("lookDev.characterName")}</Label>
            <Input
              id="char-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("lookDev.characterNamePlaceholder")}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="char-desc">{t("lookDev.characterDescription")}</Label>
            <Textarea
              id="char-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("lookDev.characterDescriptionPlaceholder")}
              rows={2}
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" variant="secondary">
              <Plus className="h-4 w-4" />
              {t("lookDev.addCharacter")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function ScaffoldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-medium text-muted-foreground">{label}</span>
      <div className="flex flex-wrap gap-1">{children}</div>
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
        <Label className="text-xs">{label}</Label>
      </div>
      <Slider value={value} onChange={onChange} aria-label={label} step={0.01} />
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>{left}</span>
        <span>{right}</span>
      </div>
    </div>
  );
}

/** One character card: canonical face, editable appearance, and the refinement
 *  actions — generate / regenerate face, on-model variation (image-01
 *  `subject_reference`), promote a variation to canonical, delete. */
function CharacterCard({ project, character }: { project: Project; character: Character }) {
  const { t } = useTranslation();
  const { addAsset, mutate, persist } = useLookDevActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appearance, setAppearance] = useState(character.appearance ?? character.description);
  const [showScaffolding, setShowScaffolding] = useState(false);

  function insertChip(phrase: string) {
    const next = insertPhrase(appearance, phrase);
    setAppearance(next);
    patchCharacter({ appearance: next || undefined });
  }

  const face = character.subjectRefAssetId
    ? project.assets.find((a) => a.id === character.subjectRefAssetId)
    : undefined;
  const variations = character.altImages
    .map((id) => project.assets.find((a) => a.id === id))
    .filter((a): a is Asset => Boolean(a));

  function patchCharacter(patch: Partial<Character>) {
    mutate((p) => ({
      ...p,
      lookDev: {
        ...p.lookDev,
        characters: p.lookDev.characters.map((c) =>
          c.id === character.id ? { ...c, ...patch } : c,
        ),
      },
    }));
  }

  function facePrompt() {
    const brief = compileStyleBrief(project.visualDirection);
    const desc = appearance.trim() || character.name;
    return `${brief}. Character portrait, neutral background, ${desc}.`;
  }

  async function generateFace() {
    setBusy(true);
    setError(null);
    try {
      const asset = await generateAndPersistImage(project.id, facePrompt(), {
        endpoint: "/v1/image_generation",
        model: "image-01",
      });
      addAsset(asset, (p) => ({
        ...p,
        lookDev: {
          ...p.lookDev,
          characters: p.lookDev.characters.map((c) =>
            c.id === character.id
              ? { ...c, subjectRefAssetId: asset.id, appearance: appearance.trim() || c.appearance }
              : c,
          ),
        },
      }));
      await persist();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function generateVariation() {
    if (!face) return;
    setBusy(true);
    setError(null);
    try {
      // Re-upload the canonical face so image-01 keeps the character on-model
      // via `subject_reference` (docs/07 reference-first workflow).
      const refUrl = await assetResolveUrl(project.id, face.id);
      const asset = await generateAndPersistImage(
        project.id,
        facePrompt(),
        { endpoint: "/v1/image_generation", model: "image-01" },
        { subjectReferenceUrl: refUrl },
      );
      addAsset(asset, (p) => ({
        ...p,
        lookDev: {
          ...p.lookDev,
          characters: p.lookDev.characters.map((c) =>
            c.id === character.id ? { ...c, altImages: [...c.altImages, asset.id] } : c,
          ),
        },
      }));
      await persist();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function setCanonical(assetId: string) {
    if (!character.subjectRefAssetId || assetId === character.subjectRefAssetId) return;
    const oldCanonical = character.subjectRefAssetId;
    patchCharacter({
      subjectRefAssetId: assetId,
      altImages: [oldCanonical, ...character.altImages.filter((id) => id !== assetId)],
    });
    void persist();
  }

  function deleteVariation(assetId: string) {
    patchCharacter({ altImages: character.altImages.filter((id) => id !== assetId) });
    void persist();
  }

  function remove() {
    mutate((p) => ({
      ...p,
      lookDev: {
        ...p.lookDev,
        characters: p.lookDev.characters.filter((c) => c.id !== character.id),
      },
    }));
    void persist();
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-start gap-3">
        {face ? (
          <ImageLightbox src={convertFileSrc(face.path)} alt={character.name} caption={character.name}>
            <img
              src={convertFileSrc(face.path)}
              alt={character.name}
              className="h-20 w-20 shrink-0 rounded-md border border-border object-cover"
            />
          </ImageLightbox>
        ) : (
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground">
            <User className="h-6 w-6" />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{character.name}</span>
            {character.role && (
              <Badge variant="outline" className="shrink-0">{character.role}</Badge>
            )}
            {character.source === "extracted" && (
              <Badge variant="secondary" className="shrink-0">{t("lookDev.extracted")}</Badge>
            )}
          </div>
            <button type="button"
              className="text-[10px] text-muted-foreground hover:text-foreground mb-1"
              onClick={() => setShowScaffolding(!showScaffolding)}>
              {t("lookDev.scaffolding.quickSetup")}
            </button>
            {showScaffolding && (
              <div className="flex flex-col gap-2 rounded-md bg-sidebar-accent/30 p-2 mb-1">
                <ScaffoldRow label={t("lookDev.scaffolding.age")}>
                  {AGE_BANDS.map((a) => (
                    <button key={a.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(a.value)}>{t(a.labelKey)}</button>
                  ))}
                </ScaffoldRow>
                <ScaffoldRow label={t("lookDev.scaffolding.build")}>
                  {BUILD_TAGS.map((b) => (
                    <button key={b.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(b.clause)}>{t(b.labelKey)}</button>
                  ))}
                </ScaffoldRow>
                <ScaffoldRow label={t("lookDev.scaffolding.gender")}>
                  {GENDER_PRESENTATIONS.map((g) => (
                    <button key={g.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(g.clause)}>{t(g.labelKey)}</button>
                  ))}
                </ScaffoldRow>
                <ScaffoldRow label={t("lookDev.scaffolding.hairLength")}>
                  {HAIR_LENGTHS.map((h) => (
                    <button key={h.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(`${h.value} hair`)}>{t(h.labelKey)}</button>
                  ))}
                  {HAIR_COLORS.map((h) => (
                    <button key={h.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(`${h.value} hair`)}>{t(h.labelKey)}</button>
                  ))}
                </ScaffoldRow>
                <ScaffoldRow label={t("lookDev.scaffolding.eyes")}>
                  {EYE_COLORS.map((e) => (
                    <button key={e.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(`${e.value} eyes`)}>{t(e.labelKey)}</button>
                  ))}
                </ScaffoldRow>
                <ScaffoldRow label={t("lookDev.scaffolding.features")}>
                  {FEATURE_CHIPS.map((f) => (
                    <button key={f.value} type="button"
                      className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-sidebar-accent/60 transition-colors"
                      onClick={() => insertChip(f.clause)}>{t(f.labelKey)}</button>
                  ))}
                </ScaffoldRow>
              </div>
            )}
          <Textarea
            value={appearance}
            onChange={(e) => {
              setAppearance(e.target.value);
              patchCharacter({ appearance: e.target.value || undefined });
            }}
            onBlur={() => void persist()}
            placeholder={t("lookDev.characterDescriptionPlaceholder")}
            rows={2}
            className="text-xs"
          />
          {appearance.trim() && (
            <div className="flex flex-col gap-0.5">
              <span className="text-[10px] font-medium text-muted-foreground">{t("lookDev.scaffolding.facePreview")}</span>
              <code className="rounded bg-secondary px-2 py-1 text-[10px] leading-relaxed break-all">{facePrompt()}</code>
            </div>
          )}
        </div>
      </div>

      {variations.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {variations.map((v) => (
            <div key={v.id} className="group relative">
              <ImageLightbox src={convertFileSrc(v.path)} alt={character.name} caption={character.name}>
                <img
                  src={convertFileSrc(v.path)}
                  alt={character.name}
                  className="h-14 w-14 rounded-md border border-border object-cover"
                />
              </ImageLightbox>
              <button
                type="button"
                onClick={() => setCanonical(v.id)}
                className="absolute bottom-0 left-0 rounded-tr-md bg-background/80 px-1 text-muted-foreground hover:text-foreground"
                aria-label={t("lookDev.setCanonical")}
                title={t("lookDev.setCanonical")}
              >
                <Check className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => deleteVariation(v.id)}
                className="absolute right-0 top-0 rounded-bl-md bg-background/80 px-1 text-muted-foreground hover:text-destructive"
                aria-label={t("lookDev.deleteVariation")}
                title={t("lookDev.deleteVariation")}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={generateFace} disabled={busy}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {face ? t("lookDev.regenerateFace") : t("lookDev.generateFace")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={generateVariation}
          disabled={busy || !face}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("lookDev.variation")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={remove} disabled={busy}>
          <Trash2 className="h-3.5 w-3.5" />
          {t("lookDev.deleteCharacter")}
        </Button>
      </div>
    </div>
  );
}

function LocationsSection({ project }: { project: Project }) {
  const { t } = useTranslation();
  const { addAsset, persist } = useLookDevActions();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [badgeState, setBadgeState] = useState<LocationBadgeState>(DEFAULT_LOCATION_STATE);

  async function createLocation(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) {
      setError(t("lookDev.error.descriptionRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const compiled = compileLocationBrief(badgeState);
      const asset = await generateAndPersistImage(
        project.id,
        `${compileStyleBrief(project.visualDirection)}.${compiled ? ` ${compiled},` : ""} ${prompt.trim()}, establishing shot, location reference.`,
        { endpoint: "/v1/image_generation", model: "image-01" },
        { aspectRatio: project.aspectRatio },
      );
      const reference: Reference = {
        id: `ref-${uid()}`,
        kind: "location",
        prompt: prompt.trim(),
        assetIds: [asset.id],
        aspectRatio: project.aspectRatio,
      };
      addAsset(asset, (p) => ({
        ...p,
        lookDev: { ...p.lookDev, locations: [...p.lookDev.locations, reference] },
      }));
      await persist();
      setPrompt("");
      setBadgeState(DEFAULT_LOCATION_STATE);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>{t("lookDev.locations")}</CardTitle>
        <CardDescription>{t("lookDev.locationsDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {project.lookDev.locations.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-3">
            {project.lookDev.locations.map((r) => {
              const img = r.assetIds
                .map((id) => project.assets.find((a) => a.id === id))
                .find((a): a is Asset => Boolean(a));
              return (
                <div key={r.id} className="flex flex-col gap-1.5">
                  {img && (
                    <ImageLightbox src={convertFileSrc(img.path)} alt={r.prompt} caption={r.prompt}>
                      <img
                        src={convertFileSrc(img.path)}
                        alt={r.prompt}
                        className="aspect-video w-full rounded-md border border-border object-cover"
                      />
                    </ImageLightbox>
                  )}
                  <p className="line-clamp-2 text-xs text-muted-foreground">{r.prompt}</p>
                </div>
              );
            })}
          </div>
        )}

          {/* Location scaffolding */}
          <div className="flex flex-col gap-3 rounded-md bg-sidebar-accent/30 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium text-muted-foreground">{t("lookDev.scaffolding.setting")}</span>
              <button type="button"
                className="text-[10px] text-muted-foreground hover:text-foreground"
                onClick={() => setBadgeState(DEFAULT_LOCATION_STATE)}>
                {t("style.reset")}
              </button>
            </div>
            <ScaffoldRow label="">
              <button type="button"
                className={cn("rounded-full border px-2 py-0.5 text-[10px]", badgeState.interior === true ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-sidebar-accent/60")}
                onClick={() => setBadgeState((s) => ({ ...s, interior: s.interior === true ? undefined : true }))}>
                {t("lookDev.scaffolding.interior")}
              </button>
              <button type="button"
                className={cn("rounded-full border px-2 py-0.5 text-[10px]", badgeState.interior === false ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-sidebar-accent/60")}
                onClick={() => setBadgeState((s) => ({ ...s, interior: s.interior === false ? undefined : false }))}>
                {t("lookDev.scaffolding.exterior")}
              </button>
            </ScaffoldRow>
            <ScaffoldRow label={t("lookDev.scaffolding.timeOfDay")}>
              {(["day", "night", "dawn", "dusk"] as const).map((tod) => (
                <button key={tod} type="button"
                  className={cn("rounded-full border px-2 py-0.5 text-[10px]", badgeState.timeOfDay === tod ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-sidebar-accent/60")}
                  onClick={() => setBadgeState((s) => ({ ...s, timeOfDay: s.timeOfDay === tod ? undefined : tod }))}>
                  {tod}
                </button>
              ))}
            </ScaffoldRow>
            <ScaffoldRow label={t("lookDev.scaffolding.weather")}>
              {WEATHER_TAGS.map((w) => (
                <button key={w.value} type="button"
                  className={cn("rounded-full border px-2 py-0.5 text-[10px]", badgeState.weather === w.value ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-sidebar-accent/60")}
                  onClick={() => setBadgeState((s) => ({ ...s, weather: s.weather === w.value ? undefined : w.value }))}>
                  {t(w.labelKey)}
                </button>
              ))}
            </ScaffoldRow>
            <ScaffoldRow label={t("lookDev.scaffolding.atmosphere")}>
              {ATMOSPHERE_CHIPS.map((a) => {
                const active = badgeState.moods.includes(a.value);
                return (
                  <button key={a.value} type="button"
                    className={cn("rounded-full border px-2 py-0.5 text-[10px]", active ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-sidebar-accent/60")}
                    onClick={() => setBadgeState((s) => ({ ...s, moods: active ? s.moods.filter((m) => m !== a.value) : [...s.moods, a.value] }))}>
                    {t(a.labelKey)}
                  </button>
                );
              })}
            </ScaffoldRow>
            <SliderRow
              label={t("lookDev.scaffolding.scale")}
              left={t("lookDev.scaffolding.scaleIntimate")}
              right={t("lookDev.scaffolding.scaleVista")}
              value={badgeState.scale ?? 0.5}
              onChange={(v) => setBadgeState((s) => ({ ...s, scale: Math.abs(v - 0.5) < 0.05 ? undefined : v }))}
            />
            <SliderRow
              label={t("lookDev.scaffolding.population")}
              left={t("lookDev.scaffolding.popEmpty")}
              right={t("lookDev.scaffolding.popCrowded")}
              value={badgeState.population ?? 0.5}
              onChange={(v) => setBadgeState((s) => ({ ...s, population: Math.abs(v - 0.5) < 0.05 ? undefined : v }))}
            />
            {(() => { const p = compileLocationBrief(badgeState); return p ? (
              <div className="flex flex-col gap-0.5">
                <span className="text-[10px] font-medium text-muted-foreground">{t("lookDev.scaffolding.locationPreview")}</span>
                <code className="rounded bg-secondary px-2 py-1 text-[10px] leading-relaxed">{p}</code>
              </div>
            ) : null; })()}
          </div>

        <form onSubmit={createLocation} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="loc-prompt">{t("lookDev.locationPrompt")}</Label>
            <Textarea
              id="loc-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={t("lookDev.locationPromptPlaceholder")}
              rows={2}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {busy ? t("common.loading") : t("lookDev.generateLocation")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** Promote a location look-dev image to a scene's `environmentSeedAssetId`
 *  so every i2v shot in the scene without an explicit key frame shares it
 *  (docs/05 "Cross-cutting — Visual continuity"). */
function SceneEnvironmentSection({ project }: { project: Project }) {
  const { t } = useTranslation();
  const { mutate, persist } = useLookDevActions();
  const scenes = project.screenplay.acts.flatMap((a) => a.scenes);
  const candidates = project.assets.filter((a) => a.kind === "image");

  if (scenes.length === 0) return null;

  async function setSeed(sceneId: string, assetId?: string) {
    mutate((p) => ({
      ...p,
      screenplay: {
        ...p.screenplay,
        acts: p.screenplay.acts.map((act) => ({
          ...act,
          scenes: act.scenes.map((s) =>
            s.id === sceneId ? { ...s, environmentSeedAssetId: assetId } : s,
          ),
        })),
      },
    }));
    await persist();
  }

  function labelFor(assetId: string): string {
    const loc = project.lookDev.locations.find((r) => r.assetIds.includes(assetId));
    return loc?.prompt ?? t("lookDev.envSeedFrame");
  }

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Clapperboard className="h-4 w-4" />
          {t("lookDev.envSeed")}
        </CardTitle>
        <CardDescription>{t("lookDev.envSeedDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {scenes.map((s) => {
          const seed = s.environmentSeedAssetId
            ? project.assets.find((a) => a.id === s.environmentSeedAssetId)
            : undefined;
          return (
            <div key={s.id} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label>{s.heading || s.id.slice(0, 8)}</Label>
                {seed && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={() => void setSeed(s.id, undefined)}
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("video.clear")}
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {seed ? (
                  <ImageLightbox src={convertFileSrc(seed.path)} alt={s.heading}>
                    <img
                      src={convertFileSrc(seed.path)}
                      alt={s.heading}
                      className="h-9 w-16 rounded border border-border object-cover"
                    />
                  </ImageLightbox>
                ) : (
                  <div className="flex h-9 w-16 items-center justify-center rounded border border-dashed border-border">
                    <Clapperboard className="h-4 w-4 text-muted-foreground" />
                  </div>
                )}
                <Select
                  value={s.environmentSeedAssetId ?? ""}
                  onValueChange={(id) => void setSeed(s.id, id)}
                >
                  <SelectTrigger className="min-w-0 flex-1">
                    <SelectValue placeholder={t("lookDev.envSeedPlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {candidates.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {labelFor(a.id)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}


function uid(): string {
  return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2, 10);
}
