import { Trans } from "@lingui/react/macro";
import { ContextMenuItem } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import { useSpaceQueries } from "../../lib/query/query";
import { openDozoSurface } from "../dozo-surfaces";
import type { DozoBotMenuItemProps } from "./dozo-bot-extensions";

/** The bot's computer files, once it has a computer the person may read. */
export function DozoComputerFilesMenuItem({ botId, onClose }: DozoBotMenuItemProps) {
  const queries = useSpaceQueries();
  const status = useQuery({
    ...queries.computer.status.queryOptions({ input: { botId } }),
    retry: false,
  });
  if (!status.data?.computerId) return null;
  return (
    <ContextMenuItem
      onClick={() => {
        onClose();
        openDozoSurface("computer-files", { botId });
      }}
    >
      <FolderOpen />
      <Trans>Computer files</Trans>
    </ContextMenuItem>
  );
}
