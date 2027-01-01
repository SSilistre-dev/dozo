import { isBlockedHostname } from "@rakazo/contracts/network-host";
import { parse } from "tldts";

/** Only a public site's name crosses the device boundary, never the URL someone pasted. */
export function dozoSignInSite(address: string): string | undefined {
  const text = address.trim();
  if (text.length > 2048 || /[\s\\]/.test(text)) return;
  const host = text.replace(/^https:\/\//i, "");
  if (!host || /^[/?#]/.test(host) || /^[^/?#]*:\/\//.test(host)) return;
  const normalized = `https://${host}`;
  if (!URL.canParse(normalized)) return;
  const url = new URL(normalized);
  if (url.username || url.password || url.port || isBlockedHostname(url.hostname)) return;
  const { domain, isIcann, isPrivate } = parse(url.hostname, { allowPrivateDomains: true });
  return domain && (isIcann || isPrivate) ? domain : undefined;
}
