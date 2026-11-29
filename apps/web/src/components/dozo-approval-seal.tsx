import "./dozo-approval-seal.css";

/**
 * The red seal (hanko) an allowed approval card carries, as on the landing page: 承認, "approved".
 * Decoration only: the card's own words say what was answered, so it is hidden from assistive
 * technology. `stamp` presses it once, when the person has just allowed the card here; a card
 * from the history shows it already pressed. Loaded lazily (lib/dozo-lazy-surfaces.tsx), so its
 * code and stylesheet are not in the first paint.
 */
export function DozoApprovalSeal({ stamp }: { stamp: boolean }) {
  return (
    <span className="dozo-hanko" data-stamp={stamp || undefined} aria-hidden="true">
      <span lang="ja">承認</span>
    </span>
  );
}
