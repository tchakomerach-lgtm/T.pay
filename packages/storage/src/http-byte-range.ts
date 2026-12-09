export interface ParsedByteRange { start: number; end: number; header: string; }
export function parseSingleByteRange(value: string, totalBytes: number, maxRangeBytes = 8 * 1024 * 1024): ParsedByteRange | null {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 1 || !Number.isSafeInteger(maxRangeBytes) || maxRangeBytes < 1) return null;
  const match = /^bytes=(\\d*)-(\\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number; let end: number;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength < 1) return null;
    const length = Math.min(suffixLength, maxRangeBytes, totalBytes);
    start = totalBytes - length; end = totalBytes - 1;
  } else {
    start = Number(match[1]);
    if (!Number.isSafeInteger(start) || start < 0 || start >= totalBytes) return null;
    const requestedEnd = match[2] ? Number(match[2]) : totalBytes - 1;
    if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return null;
    end = Math.min(requestedEnd, totalBytes - 1, start + maxRangeBytes - 1);
  }
  return { start, end, header: `bytes=${start}-${end}` };
}
