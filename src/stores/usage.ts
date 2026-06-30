import { create } from "zustand";
import {
  getApiKeyStatus,
  getTokenRemains,
  onTokenRemainsChanged,
  type TokenRemains,
} from "@/lib/tauri";
import { onUsageRecorded, type BudgetCurrency, type UsageEntry } from "@/lib/project";

/**
 * Token-usage store backing the header badge.
 *
 * The badge always reflects the freshest figure we have:
 *   - `live === true`  → straight from Token Plan `/v1/token_plan/remains`
 *   - `live === false && ledgerSpentUsd > 0` → estimated from local ledger
 *   - `live === false && ledgerSpentUsd === 0` → "estimating" sentinel
 *
 * The Rust backend pushes updates via `minimax://usage-recorded` after every
 * successful generation; we also expose an explicit refresh for the manual
 * "refresh balance" button.
 */

interface UsageState {
  hasApiKey: boolean;
  remains: TokenRemains | null;
  ledgerSpentUsd: number;
  ledgerCurrency: BudgetCurrency;
  refresh: () => Promise<void>;
  markNoKey: () => void;
  addLedgerEntry: (entry: UsageEntry) => void;
  resetLedger: () => void;
}

const initial: TokenRemains = { remainingFraction: null, label: "", primaryLabel: "", planName: null, live: false, services: [], error: undefined };

export const useUsage = create<UsageState>((set) => ({
  hasApiKey: false,
  remains: initial,
  ledgerSpentUsd: 0,
  ledgerCurrency: "USD",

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
      // Network/config errors leave the last known value intact.
    }
  },

  markNoKey() {
    set({ hasApiKey: false, remains: initial });
  },

  addLedgerEntry(entry) {
    if (entry.currency !== "USD") return; // single-currency aggregation for the badge
    set((s) => ({ ledgerSpentUsd: s.ledgerSpentUsd + entry.costUsd }));
  },

  resetLedger() {
    set({ ledgerSpentUsd: 0, ledgerCurrency: "USD" });
  },
}));

// Subscribe to live pushes once, at module load.
onTokenRemainsChanged((remains) => useUsage.setState({ remains })).catch(() => {
  /* event bus unavailable before the Tauri backend is ready — ignore */
});
onUsageRecorded((entry) => useUsage.getState().addLedgerEntry(entry)).catch(() => {
  /* event bus unavailable before the Tauri backend is ready — ignore */
});
