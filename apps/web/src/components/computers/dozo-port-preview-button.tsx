import { useLingui } from "@lingui/react/macro";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { toastError } from "../../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { IconTooltip } from "../IconTooltip";

/**
 * Opens a web server the bot runs on its computer in a new browser tab, one icon per computer
 * window: a single port opens at once, several are picked from a menu. Shown only while the
 * computer runs and the bot has opened a port; reading the ports never wakes the computer.
 */
export function DozoPortPreviewButton({ botId, running }: { botId: string; running: boolean }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const list = useQuery({
    ...queries.dozoPortPreview.list.queryOptions({ input: { botId } }),
    enabled: running,
  });
  const open = useSave({
    save: async ({ port, tab }: { port: number; tab: Window | null }, rpc) => {
      try {
        const { url } = await rpc.dozoPortPreview.open({ botId, port });
        if (!url) throw new Error("The preview is not available");
        if (tab) tab.location.href = url;
        else window.open(url, "_blank", "noopener,noreferrer");
      } catch (error) {
        tab?.close();
        throw error;
      }
    },
    onFailed: (error, { port }) => toastError(t`Could not open port ${port}`, error),
  });
  const ports = running ? (list.data?.ports ?? []) : [];
  if (ports.length === 0) return null;
  // The tab opens on the click itself, so no popup blocker stops it while the address is fetched.
  const openPort = (port: number) => {
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    open.run({ port, tab });
  };
  const label = (port: number) => t`Open port ${port}`;
  const icon = <ExternalLink size={16} strokeWidth={1.8} />;
  if (ports.length === 1) {
    const [port] = ports as [number];
    return (
      <IconTooltip label={label(port)}>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label={label(port)}
          disabled={open.pending}
          onClick={() => openPort(port)}
        >
          {icon}
        </Button>
      </IconTooltip>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={open.pending}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={t`Open a port`}
          />
        }
      >
        {icon}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {ports.map((port) => (
          <DropdownMenuItem key={port} onClick={() => openPort(port)}>
            {label(port)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
