// Which words of a command name, or could reach, a place that holds secrets: the check behind
// every read the user's computer allows without a card (dozo-shell-command.ts).

/** Absolute locations a command may name without asking; every other absolute path asks. */
const OPEN_ROOTS = ["/applications", "/system/applications", "/usr", "/bin", "/sbin", "/opt"];
/**
 * Folders and file names that hold secrets or private data, matched on a whole path component
 * after `componentName` (macOS and Windows ignore case). The last five are the legacy Windows
 * junctions that lead into AppData or hold user data.
 */
const PRIVATE_COMPONENTS = /* @__PURE__ */ new Set([
  "library",
  "appdata",
  "keychains",
  "cookies",
  "application data",
  "local settings",
  "nethood",
  "printhood",
  "templates",
]);
/** A path component as Windows reads it: it drops trailing dots and spaces. */
const componentName = (part: string) => part.replace(/[. ]+$/, "");
/** A component that stripping empties (`...`, a space) is not one a name check can judge. */
const emptiedByStripping = (part: string) => part !== "" && part !== "." && !componentName(part);
/** File names that hold a private key or a browser's stored data, wherever they sit. */
const KEY_FILE = /^id_(rsa|dsa|ecdsa|ed25519)|keychain|cookies|login data/;

/**
 * Whether a word names, or could reach, a place that holds secrets, so the command asks. These
 * commands run without a card and their output goes to the model, so a word asks when unsure:
 * - a component that starts with a dot other than `.` (`.ssh`, `.aws`, `.env`, `.config`), and any
 *   `..`, which can leave the folder the user chose (simplest sound rule: all of them ask);
 * - a flag that holds a dot (`-f.ssh/x`), since the letters before the value are unknown;
 * - Library, AppData, keychains and cookie files, and key files by name;
 * - a `:` (PowerShell's `Env:`, `HKLM:`, `Cert:` drives, `C:` paths), except in a `date +` format;
 * - `~`, `$`, and a glob character (a shell never reads it when quoted, but PowerShell does);
 * - an absolute path outside `OPEN_ROOTS`, which covers /proc, /sys, /etc, /dev (also /dev/null:
 *   nothing needs it), /private, /net, /Network, /Volumes, /Users and /root.
 * Names alone are not secret: `ls -a`, `ls -R`, `du -a` and `find` print hidden names, never what
 * is inside them, so they pass; `find / -name .env` still asks through `/` and `.env`.
 * A word is read in every segment between `/`, `\`, `=` and other marks, so `--file=.ssh/x` asks.
 */
export function touchesSecretLocation(word: string, program: string): boolean {
  const lower = word.toLowerCase().replaceAll("\\", "/");
  if (lower.includes(":") && !(program === "date" && lower.startsWith("+"))) return true;
  if (/[*?[~$]/.test(lower)) return true;
  for (const segment of lower.split("=")) {
    const open = OPEN_ROOTS.some((root) => segment === root || segment.startsWith(`${root}/`));
    if (segment.startsWith("/") && !open) return true;
  }
  if (KEY_FILE.test(lower)) return true;
  const components = lower.split("/").map(componentName);
  if (lower.split("/").some(emptiedByStripping)) return true;
  if (components.some((c) => PRIVATE_COMPONENTS.has(c) || c.startsWith("ntuser"))) return true;
  return lower
    .split(/[^\p{L}\p{N}_\-.]+/u)
    .some(
      (part) =>
        (part.startsWith(".") && part !== ".") ||
        (part.startsWith("-") && part.includes(".")) ||
        PRIVATE_COMPONENTS.has(componentName(part)) ||
        componentName(part).startsWith("ntuser") ||
        KEY_FILE.test(part),
    );
}
