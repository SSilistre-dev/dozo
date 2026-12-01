/** Resolves in a later task, so the browser can paint and handle input in between. */
export const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Loads each stage after the one before it, with a task boundary between them. A module graph
 * evaluates in one task, and the whole startup graph took about 300 ms of a throttled phone's main
 * thread at once; one part at a time, no task is long. The files themselves download together from
 * the start: `public/dozo-boot.js` preloads them (server/dozo-shell-preload.ts names them).
 */
export async function startInStages(
  stages: readonly (() => Promise<unknown>)[],
  between: () => Promise<void> = nextTask,
): Promise<void> {
  for (const [index, stage] of stages.entries()) {
    if (index > 0) await between();
    await stage();
  }
}
