import { Trans, useLingui } from "@lingui/react/macro";
import type { DozoNotifyLevel } from "@rakazo/contracts";
import { DOZO_NOTIFY_LEVELS } from "@rakazo/contracts";
import { OptionSelect } from "@rakazo/ui-web";
import { useId } from "react";
import { dozoDeviceNotifyPreference } from "../lib/preferences/dozo-device-notify";
import { SettingsRow } from "./settings/SettingsRows";

/** How much this browser or desktop app notifies, in General settings; kept on the device. */
export function DozoDeviceNotifyRow() {
  const { t } = useLingui();
  const id = useId();
  const level = dozoDeviceNotifyPreference.use();
  const labels: Record<DozoNotifyLevel, string> = {
    all: t`All`,
    needed: t`When I'm needed`,
    off: t`Off`,
  };
  return (
    <SettingsRow
      label={<Trans>Notifications on this device</Trans>}
      labelFor={id}
      control={
        <OptionSelect
          id={id}
          value={level}
          options={DOZO_NOTIFY_LEVELS.map((value) => ({ value, label: labels[value] }))}
          onValueChange={(next) => dozoDeviceNotifyPreference.set(next as DozoNotifyLevel)}
          className="w-44"
        />
      }
    />
  );
}
