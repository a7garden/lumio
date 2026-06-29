import { create } from "zustand";
import {
  getApiKeyStatus,
  getTokenRemains,
  onTokenRemainsChanged,
  type TokenRemains,
} from "@/lib/tauri";

/**
 * Token-usage store backing the header badge.
 *
 * The badge always reflects the freshest figure we have:
 *   - `live === true`  → straight from Token Plan `/v1/token_plan/remains`
 *   - `live === false` → locally estimated from cumulative response `usage`
 *
 * The Rust backend pushes updates via the `minimax://token-remains` event
 * whenever a generation finishes or the balance is polled; we also expose an
 * explicit refresh for the manual "refresh balance" button.
 */

interface UsageState {
  hasApiKey: boolean;
  remains: TokenRemains | null;
  /** Registered event unlistener; kept so HMR/strict-mode double-mount can clean up. */
  refresh: () => Promise<void>;
  markNoKey: () => void;
}

const initial: TokenRemains = { remainingFraction: null, label: "", live: false };

export const useUsage = create<UsageState>((set) => ({
  hasApiKey: false,
  remains: initial,

  async refresh() {
    try {
      const status = await getApiKeyStatus();
      if (!status.hasKey) {
        set({ hasApiKey: false, remains: initial });
        return;
      }
      set({ hasApiKey: true });
      const remains = await getTokenRemains();
      set({ remains });
    } catch {
      // Network/keychain errors leave the last known value intact.
    }
  },

  markNoKey() {
    set({ hasApiKey: false, remains: initial });
  },
}));

// Subscribe to live pushes once, at module load.
onTokenRemainsChanged((remains) => useUsage.setState({ remains })).catch(() => {
  /* event bus unavailable before the Tauri backend is ready — ignore */
});
