import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { errorMessage } from "@/lib/errors";
import { DEFAULT_VISUAL_DIRECTION, applyPreset } from "@/lib/style";
import { STYLE_PRESETS } from "@/lib/style-presets";
import { cn } from "@/lib/utils";
import type { AspectRatio, Locale, VisualDirection } from "@/lib/project";

/** Shared aspect-ratio options (label keys live in the `project` namespace). */
export const ASPECT_RATIOS: { value: AspectRatio; labelKey: string }[] = [
  { value: "16:9", labelKey: "project.aspectRatio.landscape" },
  { value: "9:16", labelKey: "project.aspectRatio.portrait" },
  { value: "2.39:1", labelKey: "project.aspectRatio.cinemascope" },
];

/**
 * Controlled "new project" dialog. Shared by the header switcher, the unified
 * empty-state, and the Projects management page so there is a single creation
 * surface. On success the new project becomes `current` (the store persists the
 * selection) and the user lands on the screenplay — the first pipeline phase.
 */
export function NewProjectDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const create = useProjects((s) => s.create);
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [scenario, setScenario] = useState("");
  const [locale, setLocale] = useState<Locale>("en");
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("16:9");
  const [visualDirection, setVisualDirection] = useState<VisualDirection>(DEFAULT_VISUAL_DIRECTION);
  const [presetId, setPresetId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset the form whenever the dialog is closed, so the next open starts clean.
  useEffect(() => {
    if (!open) {
      setName("");
      setScenario("");
      setLocale("en");
      setAspectRatio("16:9");
      setVisualDirection(DEFAULT_VISUAL_DIRECTION);
      setPresetId(undefined);
      setError(null);
      setBusy(false);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await create({
        name: name.trim() || scenario.trim().slice(0, 48) || t("project.untitled"),
        locale,
        aspectRatio,
        scenario: scenario.trim(),
        visualDirection,
      });
      onOpenChange(false);
      navigate("/screenplay");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <div className="flex flex-col gap-1.5 text-center sm:text-left">
          <DialogTitle>{t("project.form.title")}</DialogTitle>
          <DialogDescription>{t("project.form.description")}</DialogDescription>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="project-name">{t("project.form.name")}</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("project.form.namePlaceholder")}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="project-synopsis">{t("project.form.synopsis")}</Label>
            <Textarea
              id="project-synopsis"
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              placeholder={t("project.form.synopsisPlaceholder")}
              rows={5}
            />
            <p className="text-xs text-muted-foreground">{t("project.form.synopsisOptional")}</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label>{t("project.form.locale")}</Label>
              <Select value={locale} onValueChange={(v) => setLocale(v as Locale)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="en">{t("language.en")}</SelectItem>
                  <SelectItem value="ko">{t("language.ko")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{t("project.form.aspectRatio")}</Label>
              <Select value={aspectRatio} onValueChange={(v) => setAspectRatio(v as AspectRatio)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ASPECT_RATIOS.map((a) => (
                    <SelectItem key={a.value} value={a.value}>
                      {t(a.labelKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>{t("project.form.visualStyle")}</Label>
            <p className="text-xs text-muted-foreground">{t("project.form.visualStyleHint")}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {STYLE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setVisualDirection(applyPreset(DEFAULT_VISUAL_DIRECTION, preset.direction));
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
            </div>
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t("common.loading") : t("project.form.create")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
