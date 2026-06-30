import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal, Loader2 } from "lucide-react";
import { loadProjectPresets, invalidatePresetsCache } from "@/lib/presets";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  presetsSet,
  type GenerationPresets,
  type TextPresets,
  type VideoPresets,
  type SpeechPresets,
  type ImagePresets,
  type MusicPresets,
} from "@/lib/project";

const DURATIONS = ["6", "10"];
const RESOLUTIONS = ["720P", "768P", "1080P"];
const ASPECT_RATIOS = ["1:1", "16:9", "4:3", "3:2", "2:3", "3:4", "9:16", "21:9"];

interface Props {
  projectId: string;
}

function numberOrUndefined(v: string): number | undefined {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
}

function intOrUndefined(v: string): number | undefined {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}

export function GenerationPresetsPanel({ projectId }: Props) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Text
  const [textModel, setTextModel] = useState("");
  const [textTemp, setTextTemp] = useState("");
  const [textMaxTokens, setTextMaxTokens] = useState("");
  const [textTopP, setTextTopP] = useState("");
  const [textPresencePenalty, setTextPresencePenalty] = useState("");
  const [textFreqPenalty, setTextFreqPenalty] = useState("");

  // Video
  const [videoModel, setVideoModel] = useState("");
  const [videoDuration, setVideoDuration] = useState("");
  const [videoResolution, setVideoResolution] = useState("");
  const [videoPromptOpt, setVideoPromptOpt] = useState("");
  const [videoFastPre, setVideoFastPre] = useState("");

  // Speech
  const [speechModel, setSpeechModel] = useState("");
  const [speechSpeed, setSpeechSpeed] = useState("");
  const [speechPitch, setSpeechPitch] = useState("");
  const [speechVol, setSpeechVol] = useState("");
  const [speechEngNorm, setSpeechEngNorm] = useState("");
  // Image
  const [imageAspectRatio, setImageAspectRatio] = useState("");
  const [imageCount, setImageCount] = useState("");

  // Music
  const [musicModel, setMusicModel] = useState("");
  const [musicInstrumental, setMusicInstrumental] = useState("");

  useEffect(() => {
    void loadProjectPresets(projectId).then((p) => {
      setLoaded(true);
      if (!p) return;
      if (p.text) {
        setTextModel(p.text.model ?? "");
        setTextTemp(p.text.temperature?.toString() ?? "");
        setTextMaxTokens(p.text.maxTokens?.toString() ?? "");
        setTextTopP(p.text.topP?.toString() ?? "");
        setTextPresencePenalty(p.text.presencePenalty?.toString() ?? "");
        setTextFreqPenalty(p.text.frequencyPenalty?.toString() ?? "");
      }
      if (p.video) {
        setVideoModel(p.video.model ?? "");
        setVideoDuration(p.video.duration?.toString() ?? "");
        setVideoResolution(p.video.resolution ?? "");
        setVideoPromptOpt(p.video.promptOptimizer?.toString() ?? "");
        setVideoFastPre(p.video.fastPretreatment?.toString() ?? "");
      }
      if (p.speech) {
        setSpeechModel(p.speech.model ?? "");
        setSpeechSpeed(p.speech.speed?.toString() ?? "");
        setSpeechPitch(p.speech.pitch?.toString() ?? "");
        setSpeechVol(p.speech.vol?.toString() ?? "");
        setSpeechEngNorm(p.speech.englishNormalization?.toString() ?? "");
      }
      if (p.image) {
        setImageAspectRatio(p.image.aspectRatio ?? "");
        setImageCount(p.image.count?.toString() ?? "");
      }
      if (p.music) {
        setMusicModel(p.music.model ?? "");
        setMusicInstrumental(p.music.instrumental?.toString() ?? "");
      }
    });
  }, [projectId]);

  function buildPresets(): GenerationPresets {
    const presets: GenerationPresets = {};
    const tp = textModel || textTemp || textMaxTokens || textTopP || textPresencePenalty || textFreqPenalty;
    if (tp) {
      const t: TextPresets = {};
      if (textModel) t.model = textModel;
      if (textTemp) t.temperature = numberOrUndefined(textTemp);
      if (textMaxTokens) t.maxTokens = intOrUndefined(textMaxTokens);
      if (textTopP) t.topP = numberOrUndefined(textTopP);
      if (textPresencePenalty) t.presencePenalty = numberOrUndefined(textPresencePenalty);
      if (textFreqPenalty) t.frequencyPenalty = numberOrUndefined(textFreqPenalty);
      presets.text = t;
    }
    const vp = videoModel || videoDuration || videoResolution || videoPromptOpt || videoFastPre;
    if (vp) {
      const v: VideoPresets = {};
      if (videoModel) v.model = videoModel;
      if (videoDuration) v.duration = intOrUndefined(videoDuration) as 6 | 10 | undefined;
      if (videoResolution) v.resolution = videoResolution as VideoPresets["resolution"];
      if (videoPromptOpt) v.promptOptimizer = videoPromptOpt === "true";
      if (videoFastPre) v.fastPretreatment = videoFastPre === "true";
      presets.video = v;
    }
    const sp = speechModel || speechSpeed || speechPitch || speechVol || speechEngNorm;
    if (sp) {
      const s: SpeechPresets = {};
      if (speechModel) s.model = speechModel;
      if (speechSpeed) s.speed = numberOrUndefined(speechSpeed);
      if (speechPitch) s.pitch = intOrUndefined(speechPitch);
      if (speechVol) s.vol = numberOrUndefined(speechVol);
      if (speechEngNorm) s.englishNormalization = speechEngNorm === "true";
      presets.speech = s;
    }
    const ip = imageAspectRatio || imageCount;
    if (ip) {
      const i: ImagePresets = {};
      if (imageAspectRatio) i.aspectRatio = imageAspectRatio;
      if (imageCount) i.count = intOrUndefined(imageCount);
      presets.image = i;
    }
    const mp = musicModel || musicInstrumental;
    if (mp) {
      const m: MusicPresets = {};
      if (musicModel) m.model = musicModel;
      if (musicInstrumental) m.instrumental = musicInstrumental === "true";
      presets.music = m;
    }
    return presets;
  }

  async function save() {
    setSaving(true);
    setSaved(false);
    try {
      await presetsSet(projectId, buildPresets());
      invalidatePresetsCache(projectId);
      setSaved(true);
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) return null;

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <SlidersHorizontal className="h-4 w-4" />
          {t("settings.presets.title")}
        </CardTitle>
        <CardDescription>{t("settings.presets.description")}</CardDescription>
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 h-7 px-2 text-xs"
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? t("settings.presets.hideAdvanced") : t("settings.presets.showAdvanced")}
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {/* Text */}
        <fieldset className="rounded-md border border-border p-4">
          <legend className="px-1 text-xs font-semibold text-muted-foreground">
            {t("settings.presets.text.heading")}
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.text.model")}</Label>
              <Input value={textModel} onChange={(e) => setTextModel(e.target.value)} placeholder="MiniMax-M3" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.text.temperature")}</Label>
              <Input type="number" step="0.1" min="0" max="2" value={textTemp} onChange={(e) => setTextTemp(e.target.value)} placeholder="1.0" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.text.maxTokens")}</Label>
              <Input type="number" step="1" min="1" value={textMaxTokens} onChange={(e) => setTextMaxTokens(e.target.value)} placeholder="2048" />
            </div>
            {showAdvanced && (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label className="text-xs">{t("settings.presets.text.topP")}</Label>
                  <Input type="number" step="0.01" min="0" max="1" value={textTopP} onChange={(e) => setTextTopP(e.target.value)} placeholder="—" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label className="text-xs">{t("settings.presets.text.presencePenalty")}</Label>
                  <Input type="number" step="0.1" min="-2" max="2" value={textPresencePenalty} onChange={(e) => setTextPresencePenalty(e.target.value)} placeholder="—" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label className="text-xs">{t("settings.presets.text.frequencyPenalty")}</Label>
                  <Input type="number" step="0.1" min="-2" max="2" value={textFreqPenalty} onChange={(e) => setTextFreqPenalty(e.target.value)} placeholder="—" />
                </div>
              </>
            )}
          </div>
        </fieldset>
        {/* Video */}
        <fieldset className="rounded-md border border-border p-4">
          <legend className="px-1 text-xs font-semibold text-muted-foreground">
            {t("settings.presets.video.heading")}
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.video.model")}</Label>
              <Input value={videoModel} onChange={(e) => setVideoModel(e.target.value)} placeholder="MiniMax-Hailuo-2.3" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.video.duration")}</Label>
              <Select value={videoDuration} onValueChange={setVideoDuration}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {DURATIONS.map((d) => (<SelectItem key={d} value={d}>{d}s</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.video.resolution")}</Label>
              <Select value={videoResolution} onValueChange={setVideoResolution}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {RESOLUTIONS.map((r) => (<SelectItem key={r} value={r}>{r}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.video.promptOptimizer")}</Label>
              <Select value={videoPromptOpt} onValueChange={setVideoPromptOpt}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="true">On</SelectItem>
                  <SelectItem value="false">Off</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {showAdvanced && (
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs">{t("settings.presets.video.fastPretreatment")}</Label>
                <Select value={videoFastPre} onValueChange={setVideoFastPre}>
                  <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="true">On</SelectItem>
                    <SelectItem value="false">Off</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        </fieldset>

        {/* Speech */}
        <fieldset className="rounded-md border border-border p-4">
          <legend className="px-1 text-xs font-semibold text-muted-foreground">
            {t("settings.presets.speech.heading")}
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.speech.model")}</Label>
              <Input value={speechModel} onChange={(e) => setSpeechModel(e.target.value)} placeholder="speech-2.8-hd" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.speech.speed")}</Label>
              <Input type="number" step="0.1" min="0.5" max="2" value={speechSpeed} onChange={(e) => setSpeechSpeed(e.target.value)} placeholder="1.0" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.speech.pitch")}</Label>
              <Input type="number" step="1" min="-12" max="12" value={speechPitch} onChange={(e) => setSpeechPitch(e.target.value)} placeholder="0" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.speech.vol")}</Label>
              <Input type="number" step="0.1" min="0" max="2" value={speechVol} onChange={(e) => setSpeechVol(e.target.value)} placeholder="1.0" />
            </div>
          </div>
            {showAdvanced && (
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs">{t("settings.presets.speech.englishNormalization")}</Label>
                <Select value={speechEngNorm} onValueChange={setSpeechEngNorm}>
                  <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="true">On</SelectItem>
                    <SelectItem value="false">Off</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
        </fieldset>

        {/* Image */}
        <fieldset className="rounded-md border border-border p-4">
          <legend className="px-1 text-xs font-semibold text-muted-foreground">
            {t("settings.presets.image.heading")}
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.image.aspectRatio")}</Label>
              <Select value={imageAspectRatio} onValueChange={setImageAspectRatio}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {ASPECT_RATIOS.map((r) => (
                    <SelectItem key={r} value={r}>{r}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.image.count")}</Label>
              <Input type="number" step="1" min="1" max="9" value={imageCount} onChange={(e) => setImageCount(e.target.value)} placeholder="—" />
            </div>
          </div>
        </fieldset>

        {/* Music */}
        <fieldset className="rounded-md border border-border p-4">
          <legend className="px-1 text-xs font-semibold text-muted-foreground">
            {t("settings.presets.music.heading")}
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.music.model")}</Label>
              <Input value={musicModel} onChange={(e) => setMusicModel(e.target.value)} placeholder="music-2.6" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs">{t("settings.presets.music.instrumental")}</Label>
              <Select value={musicInstrumental} onValueChange={setMusicInstrumental}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="true">Yes</SelectItem>
                  <SelectItem value="false">No</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </fieldset>

        <div className="flex items-center gap-3">
          <Button onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("settings.presets.save")}
          </Button>
          {saved && (
            <span className="text-sm text-green-600 dark:text-green-400">
              {t("settings.presets.saved")}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
