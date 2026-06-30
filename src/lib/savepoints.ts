// Frontend-initiated savepoint triggers (docs/17 §Commit policy). All
// savepoints are issued from the webview: the orchestrator emits success
// events, our event handlers call `persist` via the existing store, then
// `await take(projectId, label)` to commit. A per-project mutex serializes
// concurrent triggers so two shots finishing near-simultaneously become two
// coherent commits (one commit per logical milestone) rather than one
// interleaved snapshot.
//
// Restore is user-initiated from the history UI only — never automatic on
// open, never on any other event.

import { commitSavepoint, restoreSavepoint } from "@/lib/project";

const queues = new Map<string, Promise<void>>();

/**
 * Serialize savepoint commits per project. Concurrent callers queue; the
 * returned promise resolves after this caller's commit (if any) finishes,
 * not after the entire queue drains.
 */
export async function take<T>(
  projectId: string,
  label: string,
  fn: (commitLabel: () => Promise<string>) => Promise<T>,
): Promise<T> {
  const prev = queues.get(projectId) ?? Promise.resolve();
  let resolveMy: () => void = () => {};
  const myDone = new Promise<void>((r) => (resolveMy = r));
  queues.set(
    projectId,
    prev.then(() => myDone),
  );

  try {
    await prev;
    return await fn(() => commitSavepoint(projectId, label));
  } finally {
    resolveMy();
    // Cleanup if we were the last in line.
    if (queues.get(projectId) === prev.then(() => myDone)) {
      queues.delete(projectId);
    }
  }
}

// --- milestone labels ------------------------------------------------------

/** Emit a savepoint after the scenario has been confirmed. */
export async function afterScenarioConfirm(
  projectId: string,
  name: string,
): Promise<void> {
  await take(projectId, `scenario: lock ${JSON.stringify(name)}`, async (commit) => {
    await commit();
  });
}

/** Emit a savepoint after look-dev has been confirmed. */
export async function afterLookDevConfirm(
  projectId: string,
  characters: number,
  locations: number,
): Promise<void> {
  await take(
    projectId,
    `lookdev: ${characters} characters, ${locations} locations locked`,
    async (commit) => {
      await commit();
    },
  );
}

/** Emit a savepoint after `n` new shots completed. */
export async function afterShotGeneration(
  projectId: string,
  sceneTitle: string,
  count: number,
): Promise<void> {
  await take(
    projectId,
    `shots: +${count} in ${sceneTitle}`,
    async (commit) => {
      await commit();
    },
  );
}

/** Emit a savepoint after `n` speech lines synthesized. */
export async function afterSpeechSynthesis(
  projectId: string,
  actTitle: string,
  count: number,
): Promise<void> {
  await take(
    projectId,
    `speech: ${count} lines for ${actTitle}`,
    async (commit) => {
      await commit();
    },
  );
}

/** Emit a savepoint after a successful render export. */
export async function afterRender(projectId: string, resolution: string): Promise<void> {
  await take(projectId, `render: ${resolution} export`, async (commit) => {
    await commit();
  });
}

// --- restore (history UI) ---------------------------------------------------

/** Restore a savepoint — webview-only, never automatic. */
export async function restore(projectId: string, commitId: string): Promise<void> {
  await restoreSavepoint(projectId, commitId);
}
