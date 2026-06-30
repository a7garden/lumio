import { GenerationPresetsPanel } from "@/components/settings/GenerationPresets";

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { clearApiKey, getApiKeyStatus, setApiKey } from "@/lib/tauri";
import { useUsage } from "@/stores/usage";
import { useProjects } from "@/stores/projects";
import {
  ledgerGet,
  minimaxActiveHost,
  type Locale,
  type UsageEntry,
} from "@/lib/project";
import { Button } from "@/components/ui/button";
import { KeyRound, Languages, Loader2, Receipt, Server } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";


/** Settings — API key, locale, generation presets, usage ledger. */
export function SettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const refresh = useUsage((s) => s.refresh);
  const current = useProjects((s) => s.current);
  const mutate = useProjects((s) => s.mutateCurrent);
  const persist = useProjects((s) => s.persistCurrent);
  const [projectLocale, setProjectLocale] = useState<Locale>("en");

  // API key
  const [masked, setMasked] = useState<string | undefined>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  // Active host
  const [host, setHost] = useState("");
  useEffect(() => {
    void minimaxActiveHost().then(setHost);
  }, []);
  useEffect(() => {
    if (current) setProjectLocale(current.locale);
  }, [current?.id]);

  // Ledger
  const [ledger, setLedger] = useState<UsageEntry[]>([]);

  useEffect(() => {
    void getApiKeyStatus().then((s) => setMasked(s.masked));
  }, []);

  useEffect(() => {
    if (!current) return;
    void ledgerGet(current.id).then(setLedger);
  }, [current?.id]);

  async function save() {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      const status = await setApiKey(draft.trim());
      setMasked(status.masked);
      setDraft("");
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    try {
      await clearApiKey();
      setMasked(undefined);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const ledgerTotal = ledger.reduce((s, e) => s + e.costUsd, 0);

  return (
    <div className="mx-auto max-w-2xl">
      <div className="flex items-center gap-3">
        <KeyRound className="h-5 w-5 text-primary" />
        <h1 className="text-xl font-semibold">{t("settings.title")}</h1>
      </div>

      {/* API key */}
      <section className="mt-8 rounded-lg border border-border bg-card p-6">
        <h2 className="text-sm font-semibold text-card-foreground">
          {t("settings.apiKey.title")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("settings.apiKey.description")}
        </p>

        {masked && (
          <div className="mt-4 rounded-md border border-border bg-muted px-3 py-2 font-mono text-sm">
            {masked}
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <input
            type="password"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("settings.apiKey.placeholder")}
            className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button onClick={() => void save()} disabled={busy || !draft.trim()}>
            {busy && <Loader2 className="animate-spin" />}
            {t("settings.apiKey.set")}
          </Button>
          {masked && (
            <Button variant="outline" onClick={() => void clear()} disabled={busy}>
              {t("settings.apiKey.clear")}
            </Button>
          )}
        </div>
      </section>

      {/* Active host */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Server className="h-4 w-4" />
            {t("settings.host.title")}
          </CardTitle>
          <CardDescription>{t("settings.host.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <code className="block rounded-md border border-border bg-muted px-3 py-2 text-sm">
            {host || "…"}
          </code>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("settings.host.envHint")}
          </p>
        </CardContent>
      </Card>

      {/* Project locale — only when a project is open */}
      {current && (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Languages className="h-4 w-4" />
              {t("settings.locale.title")}
            </CardTitle>
            <CardDescription>{t("settings.locale.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col gap-1.5">
              <Select
                value={projectLocale}
                onValueChange={(v) => {
                  setProjectLocale(v as Locale);
                  if (current) {
                    mutate((p) => ({ ...p, locale: v as Locale }));
                    void persist();
                  }
                }}
              >
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="en">{t("language.en")}</SelectItem>
                  <SelectItem value="ko">{t("language.ko")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Generation presets — only when a project is open */}
      {current && <GenerationPresetsPanel projectId={current.id} />}

      {/* Ledger */}
      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Receipt className="h-4 w-4" />
            {t("settings.usageLedger.title")}
          </CardTitle>
          <CardDescription>
            {t("settings.usageLedger.total", { total: ledgerTotal.toFixed(2) })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ledger.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("settings.usageLedger.empty")}
            </p>
          ) : (
            <div className="flex flex-col gap-1 text-xs">
              {ledger
                .slice(-100)
                .reverse()
                .map((e) => (
                  <div
                    key={e.id}
                    className="flex items-center justify-between rounded border border-border bg-background px-2 py-1"
                  >
                    <span className="text-muted-foreground">
                      {new Date(e.occurredAt).toLocaleString()} · {e.kind} · {e.model}
                    </span>
                    <span className="font-mono">
                      ${e.costUsd.toFixed(3)}
                    </span>
                  </div>
                ))}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="mt-4">
        <Button variant="link" onClick={() => navigate("/")}>
          ← {t("nav.dashboard")}
        </Button>
      </div>
    </div>
  );
}
