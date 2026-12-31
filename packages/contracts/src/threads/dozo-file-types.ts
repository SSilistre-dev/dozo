/**
 * The attachment types the fork adds to upstream's list, one row each: the extensions that name
 * it and the check the server runs on the bytes before storing it (dozo-file-signatures.ts in
 * core). Extensions, MIME types, the picker's accept list and the download type all come from here.
 */
export type DozoFileCheck =
  | "calendar"
  | "vcard"
  | "text"
  | "xml"
  | "svg"
  | "avif"
  | "bmp"
  | "tiff"
  | "flac"
  | "aac"
  | "opus"
  | "webm"
  | "rtf"
  | "opendocument"
  | "epub"
  | "tar"
  | "gzip";

type Row = { extensions: readonly [string, ...string[]]; check: DozoFileCheck };

export const DOZO_FILE_TYPES = {
  "text/calendar": { extensions: [".ics"], check: "calendar" },
  "text/vcard": { extensions: [".vcf"], check: "vcard" },
  "text/tab-separated-values": { extensions: [".tsv"], check: "text" },
  "application/xml": { extensions: [".xml"], check: "xml" },
  "application/yaml": { extensions: [".yaml"], check: "text" },
  "application/x-yaml": { extensions: [".yml"], check: "text" },
  "text/x-log": { extensions: [".log"], check: "text" },
  "application/sql": { extensions: [".sql"], check: "text" },
  "text/x-python": { extensions: [".py"], check: "text" },
  "text/javascript": { extensions: [".js"], check: "text" },
  "text/x-typescript": { extensions: [".ts"], check: "text" },
  "text/x-tsx": { extensions: [".tsx"], check: "text" },
  "text/x-jsx": { extensions: [".jsx"], check: "text" },
  "text/x-go": { extensions: [".go"], check: "text" },
  "text/x-rust": { extensions: [".rs"], check: "text" },
  "text/x-java": { extensions: [".java"], check: "text" },
  "text/x-kotlin": { extensions: [".kt"], check: "text" },
  "text/x-swift": { extensions: [".swift"], check: "text" },
  "text/x-c": { extensions: [".c"], check: "text" },
  "text/x-c-header": { extensions: [".h"], check: "text" },
  "text/x-c++": { extensions: [".cpp"], check: "text" },
  "text/x-ruby": { extensions: [".rb"], check: "text" },
  "text/x-php": { extensions: [".php"], check: "text" },
  "text/x-shellscript": { extensions: [".sh"], check: "text" },
  "text/css": { extensions: [".css"], check: "text" },
  "application/rtf": { extensions: [".rtf"], check: "rtf" },
  "application/vnd.oasis.opendocument.text": { extensions: [".odt"], check: "opendocument" },
  "application/vnd.oasis.opendocument.spreadsheet": { extensions: [".ods"], check: "opendocument" },
  "application/vnd.oasis.opendocument.presentation": {
    extensions: [".odp"],
    check: "opendocument",
  },
  "application/epub+zip": { extensions: [".epub"], check: "epub" },
  "image/avif": { extensions: [".avif"], check: "avif" },
  "image/bmp": { extensions: [".bmp"], check: "bmp" },
  "image/tiff": { extensions: [".tiff", ".tif"], check: "tiff" },
  "image/svg+xml": { extensions: [".svg"], check: "svg" },
  "audio/flac": { extensions: [".flac"], check: "flac" },
  "audio/aac": { extensions: [".aac"], check: "aac" },
  "audio/opus": { extensions: [".opus"], check: "opus" },
  "audio/webm": { extensions: [".weba"], check: "webm" },
  "video/webm": { extensions: [".webm"], check: "webm" },
  "application/x-tar": { extensions: [".tar"], check: "tar" },
  "application/gzip": { extensions: [".gz", ".tgz"], check: "gzip" },
} as const satisfies Record<string, Row>;

export type DozoFileMimeType = keyof typeof DOZO_FILE_TYPES;

/**
 * Types upstream's own lists now carry. Their rows stay above for the byte check, but the tables
 * below, which upstream's lists spread in, leave them out so no type or extension is named twice.
 */
const UPSTREAM_CARRIED = ["application/epub+zip", "text/tab-separated-values"] as const;
type AddedMimeType = Exclude<DozoFileMimeType, (typeof UPSTREAM_CARRIED)[number]>;

const entries = (Object.entries(DOZO_FILE_TYPES) as Array<[DozoFileMimeType, Row]>).filter(
  ([mimeType]) => !(UPSTREAM_CARRIED as readonly string[]).includes(mimeType),
) as Array<[AddedMimeType, Row]>;

export const DOZO_FILE_MIME_TYPES = entries.map(([mimeType]) => mimeType);

/** Every extension, as the file picker lists it. */
export const DOZO_FILE_EXTENSIONS: string[] = entries.flatMap(([, row]) => [...row.extensions]);

export const DOZO_EXTENSION_MIME_TYPES: Record<string, AddedMimeType> = Object.fromEntries(
  entries.flatMap(([mimeType, row]) => row.extensions.map((extension) => [extension, mimeType])),
);

/** The extension a type is saved and shared under. */
export const DOZO_MIME_TYPE_EXTENSIONS = Object.fromEntries(
  entries.map(([mimeType, row]) => [mimeType, row.extensions[0]]),
) as Record<AddedMimeType, string>;

export function dozoFileCheck(mimeType: string): DozoFileCheck | undefined {
  return Object.hasOwn(DOZO_FILE_TYPES, mimeType)
    ? DOZO_FILE_TYPES[mimeType as DozoFileMimeType].check
    : undefined;
}

/**
 * The type a downloaded copy is handed over as. Text the fork adds is plain text whatever its
 * language, and a vector image, which can carry script, is an opaque download: neither is ever
 * offered to a browser or another app as something it would run or render.
 */
export function dozoDownloadMimeType(mimeType: string): string {
  // A fetched file's type arrives as the browser wrote it, parameters included.
  const check = dozoFileCheck(mimeType.split(";")[0]?.trim().toLowerCase() ?? "");
  if (check === "text" || check === "xml") return "text/plain; charset=utf-8";
  if (check === "svg") return "application/octet-stream";
  return mimeType;
}

/** The type of a name's extension among the fork's additions. */
export function dozoMimeTypeForName(name: string): AddedMimeType | undefined {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return undefined;
  const type = DOZO_EXTENSION_MIME_TYPES[name.slice(dot).toLowerCase()];
  return type;
}

/** Types a sender may report for the same file: either one names it. */
const EQUIVALENT_TYPES = [
  ["application/yaml", "application/x-yaml"],
  ["audio/opus", "audio/ogg"],
  ["audio/webm", "video/webm"],
  ["audio/aac", "audio/mp4"],
] as const;

export function isSameFileFamily(a: string, b: string): boolean {
  if (a === b) return true;
  return EQUIVALENT_TYPES.some((family) => {
    const types: readonly string[] = family;
    return types.includes(a) && types.includes(b);
  });
}

/** Bidirectional overrides and marks, which can make a name or title read as another one. */
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export function stripBidiControls(text: string): string {
  return text.replace(BIDI_CONTROLS, "");
}
