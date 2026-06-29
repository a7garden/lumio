import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { KeyRound, Loader2 } from "lucide-react";
import { clearApiKey, getApiKeyStatus, setApiKey } from "@/lib/tauri";
import { useUsage } from "@/stores/usage";
import { Button } from "@/components/ui/button";

/** Settings — MiniMax API key management via the OS keychain (Rust). */
export function SettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const refresh = useUsage((s) => s.refresh);

  const [masked, setMasked] = useState<string | undefined>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getApiKeyStatus().then((s) => setMasked(s.masked));
  }, []);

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

  return (
    <div className="mx-auto max-w-2xl">
      <div className="flex items-center gap-3">
        <KeyRound className="h-5 w-5 text-primary" />
        <h1 className="text-xl font-semibold">{t("settings.title")}</h1>
      </div>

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

      <div className="mt-4">
        <Button variant="link" onClick={() => navigate("/")}>
          ← {t("nav.dashboard")}
        </Button>
      </div>
    </div>
  );
}
