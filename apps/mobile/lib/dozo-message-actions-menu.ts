// A message's menu entries and how the iOS and Android menus show them.

export type DozoMessageAction = {
  name:
    | "dozoBackup"
    | "dozoEdit"
    | "dozoRegenerate"
    | "dozoPin"
    | "dozoReplay"
    | "dozoReport"
    | "dozoBlock";
  text: string;
  /** SF Symbol for the iOS menu. */
  symbol:
    | "info.circle"
    | "pencil"
    | "arrow.clockwise"
    | "pin"
    | "pin.slash"
    | "film"
    | "exclamationmark.bubble"
    | "hand.raised";
  /** Ionicons name for the Android menu. */
  icon:
    | "information-circle-outline"
    | "create-outline"
    | "refresh-outline"
    | "pin-outline"
    | "pin"
    | "film-outline"
    | "flag-outline"
    | "hand-left-outline";
  onPress: () => void;
  /** A line that only says something: shown greyed out, and left out of the accessibility actions. */
  disabled?: true;
};

/** The iOS menu's section for these actions, after upstream's. */
export function dozoMenuEntries(actions: readonly DozoMessageAction[]) {
  if (actions.length === 0) return [];
  return [
    {
      id: "dozo",
      title: "",
      displayInline: true,
      subactions: actions.map((action) => ({
        id: action.name,
        title: action.text,
        image: action.symbol,
        ...(action.disabled ? { attributes: { disabled: true } } : {}),
      })),
    },
  ];
}

/** The Android menu's group for these actions, after upstream's. */
export function dozoSheetGroups(actions: readonly DozoMessageAction[]) {
  return actions.length === 0 ? [] : [actions.map((action) => ({ ...action }))];
}
