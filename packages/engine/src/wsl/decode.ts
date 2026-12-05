/**
 * Decodes wsl.exe output. wsl.exe writes its own messages as UTF-16LE (usually without BOM),
 * while Linux programs run through it write UTF-8, so the encoding is sniffed.
 * Strips NULs and normalizes CRLF to LF.
 */
export function decodeWslOutput(bytes: Uint8Array): string {
  let label: 'utf-8' | 'utf-16le' = 'utf-8';
  let body = bytes;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    label = 'utf-16le';
    body = bytes.subarray(2);
  } else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    body = bytes.subarray(3);
  } else if (looksUtf16le(bytes)) {
    label = 'utf-16le';
  }
  return new TextDecoder(label).decode(body).replaceAll('\u0000', '').replaceAll('\r\n', '\n');
}

// ASCII-heavy UTF-16LE has a zero high byte in at least half of the code units.
function looksUtf16le(bytes: Uint8Array): boolean {
  const pairs = Math.floor(bytes.length / 2);
  if (pairs === 0) return false;
  let zeros = 0;
  for (let i = 1; i < pairs * 2; i += 2) {
    if (bytes[i] === 0) zeros++;
  }
  return zeros * 2 >= pairs;
}
