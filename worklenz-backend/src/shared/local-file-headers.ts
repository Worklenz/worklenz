import path from "path";
import type { ServerResponse } from "http";

/** Types a browser may show on this site's own address, because they cannot run script (no HTML or SVG). */
const SAFE_INLINE_EXTENSIONS = [
  ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".webm", ".mp3", ".wav", ".txt",
];

export const isSafeInlineFile = (filePath: string): boolean =>
  SAFE_INLINE_EXTENSIONS.includes(path.extname(filePath).toLowerCase());

/**
 * Headers for uploads served from local storage. Clients choose their file names, so a file that could run
 * script is downloaded when opened. Images on a page, SVG logos included, still show.
 */
export function setLocalFileHeaders(res: Pick<ServerResponse, "setHeader">, filePath: string): void {
  // Files are keyed by a real extension, so express.static sets a correct Content-Type; stop browsers from
  // sniffing a different one.
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!isSafeInlineFile(filePath)) res.setHeader("Content-Disposition", "attachment");
}
