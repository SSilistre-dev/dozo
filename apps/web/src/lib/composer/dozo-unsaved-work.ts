let held: () => boolean = () => false;

/** `composer-draft.ts` reports its check here as it loads. */
export function reportComposerWork(check: () => boolean): void {
  held = check;
}

/**
 * Whether a composer holds work a reload would lose, asked by the startup code without loading the
 * composer's: that work lives in memory only, so until its code has loaded there is none.
 */
export function composerHoldsUnsavedWork(): boolean {
  return held();
}
