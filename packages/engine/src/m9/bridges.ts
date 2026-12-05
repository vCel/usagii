const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /(apiKey|token|secret|password)\s*[:=]\s*[^\s,;]+/gi,
];

export function redactBridgeSummary(input: string): string {
  let out = input;
  for (const pat of SECRET_PATTERNS) {
    out = out.replace(pat, '[REDACTED]');
  }
  return out.slice(0, 512);
}
