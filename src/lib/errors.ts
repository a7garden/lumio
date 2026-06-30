import i18n from "@/i18n";

/**
 * by a Tauri command or any other async call.
 *
 * The Rust side returns `Result<T, MiniMaxError>`, and `MiniMaxError`
 * serializes as a *structured* object (see `src-tauri/src/minimax/error.rs`).
 * With `#[serde(tag = "kind", content = "message")]` the wire shape is:
 *
 *   { kind: "NoApiKey" }                                          // unit variant
 *   { kind: "http",       message: "..." }
 *   { kind: "api",        message: { code: 1004, message: "..." } }
 *   { kind: "other",      message: "..." }
 *   ...
 *
 * `String(err)` on that object gives the classic `"[object Object]"`, which
 * is useless in the UI. This helper unpacks every known shape — including
 * unit variants like `NoApiKey` which have no `message` field at all — and
 * falls back to `String(err)` so we never silently lose the error.
 *
 * The kind→label map mirrors `MiniMaxError`'s `Display` impl in Rust so the
 * user sees the same wording regardless of which side formats the error.
 */
const KIND_LABEL: Record<string, string> = {
  NoApiKey: "no MiniMax API key configured",
  storage: "config error",
  http: "HTTP error",
  websocket: "WebSocket error",
  api: "API error",
  decode: "invalid response",
  other: "",
};

export function errorMessage(err: unknown): string {
  if (err == null) return "unknown error";
  if (typeof err === "string") return err;

  // Errors carrying a stable `.code` (e.g. ScreenplayError) — translate the
  // code via i18next so every catch-site gets a localized message without
  // each one needing an instanceof check.
  if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") {
    const key = `screenplay.error.${err.code}`;
    if (i18n.exists(key)) return i18n.t(key);
  }

  // Native Error / Tauri InvokeError expose `.message`.
  if (err instanceof Error && err.message) return err.message;


  if (typeof err === "object") {
    const e = err as Record<string, unknown>;

    // Plain { message } without a kind wrapper (e.g. raw fetch errors).
    if (typeof e.message === "string" && !("kind" in e)) return e.message;

    // MiniMaxError shape: { kind, message? }. The `message` is either a
    // string (most variants) or an object ({ code, message } for Api), and
    // is *absent* for unit variants like `NoApiKey`. The labelling mirrors
    // `MiniMaxError`'s `Display` impl in Rust so the user sees the same
    // wording regardless of which side formats the error.
    if (typeof e.kind === "string") {
      const label = KIND_LABEL[e.kind] ?? e.kind;
      const m = e.message;
      // Unit variant: no message field at all → just the label.
      if (m == null) return label;
      // String message: most variants print "label: msg" except `Other`,
      // which prints the bare message.
      if (typeof m === "string") {
        if (e.kind === "other") return m;
        return m ? `${label}: ${m}` : label;
      }
      // Object message: only `Api { code, message }` uses this shape.
      if (typeof m === "object") {
        const inner = m as Record<string, unknown>;
        if (typeof inner.message === "string") {
          const code = typeof inner.code === "number" ? ` ${inner.code}` : "";
          return `${label}${code}: ${inner.message}`;
        }
      }
      return label;
    }
  }

  return String(err);
}