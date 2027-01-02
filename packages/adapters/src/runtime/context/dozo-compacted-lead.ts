/** How a summary began before the fork named it: saved history and checkpoints may still hold it. */
const EARLIER_LEAD = "Rakazo-owned compacted context through message sequence ";

/** Whether a message is the summary of older ones, under the `lead` written now or the earlier one. */
export function isCompactedSummary(content: string, lead: string): boolean {
  return content.startsWith(lead) || content.startsWith(EARLIER_LEAD);
}
