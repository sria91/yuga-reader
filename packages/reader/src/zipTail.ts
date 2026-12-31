/**
 * Some book files have bytes after the ZIP archive's end record (a copy or
 * sync that appended to the file). foliate's ZIP reader, like most, looks for
 * that record only near the end, so the book is cut back to its last end
 * record whose central directory ends right where the record starts. The
 * core does the same when it reads a book (`open_archive` in
 * crates/core/src/container.rs).
 */

const END_RECORD = [0x50, 0x4b, 0x05, 0x06];
/** The end record, and the most a ZIP reader searches back for it (a 64 KiB comment). */
const END_RECORD_BYTES = 22;
const SEARCHED = END_RECORD_BYTES + 0xffff;
/** How many candidate end records are tried, from the end back. */
const MAX_END_RECORDS = 16;

function isEndRecordAt(bytes: Uint8Array, at: number): boolean {
  return END_RECORD.every((b, i) => bytes[at + i] === b);
}

/** Where the archive's end record finishes, if it is a fitting one at `at`. */
function archiveEnd(bytes: Uint8Array, at: number): number | null {
  if (at + END_RECORD_BYTES > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, END_RECORD_BYTES);
  const dirSize = view.getUint32(12, true);
  const dirOffset = view.getUint32(16, true);
  const end = at + END_RECORD_BYTES + view.getUint16(20, true);
  return dirOffset + dirSize === at && end <= bytes.length ? end : null;
}

/** `bytes`, or as much of them as is the ZIP archive when junk follows it. */
export function withoutTrailingBytes(bytes: Uint8Array): Uint8Array {
  const searchedFrom = Math.max(0, bytes.length - SEARCHED);
  for (let at = bytes.length - END_RECORD_BYTES; at >= searchedFrom; at--) {
    if (isEndRecordAt(bytes, at)) return bytes; // A ZIP reader finds it.
  }
  let tried = 0;
  for (let at = searchedFrom - 1; at >= 0 && tried < MAX_END_RECORDS; at--) {
    if (!isEndRecordAt(bytes, at)) continue;
    tried++;
    const end = archiveEnd(bytes, at);
    if (end !== null) return bytes.subarray(0, end);
  }
  return bytes;
}
