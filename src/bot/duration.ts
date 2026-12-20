/**
 * Duration parsing and formatting for routine intervals.
 * Supported units: `s|m|h|d|w` (case-insensitive), including composites such
 * as `1h30m` or `2d12h`.
 */

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const DURATION_PATTERN = /^(\d+[smhdw])+$/i;

/** Parse a duration string to milliseconds. Invalid, zero or negative values return null. */
export function parseDuration(input: string): number | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  if (!DURATION_PATTERN.test(trimmed)) return null;

  let total = 0;
  const parts = trimmed.matchAll(/(\d+)([smhdw])/gi);
  for (const part of parts) {
    const amount = Number(part[1]);
    const unit = UNIT_MS[part[2].toLowerCase()];
    if (!Number.isFinite(amount) || unit === undefined) return null;
    total += amount * unit;
    if (!Number.isSafeInteger(total)) return null;
  }

  return total > 0 ? total : null;
}

/** Compact human-readable duration, e.g. `1h30m`, `15m`, `500ms`. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const whole = Math.floor(ms);
  if (whole < 1_000) return `${whole}ms`;

  const units: Array<[string, number]> = [
    ["w", UNIT_MS.w],
    ["d", UNIT_MS.d],
    ["h", UNIT_MS.h],
    ["m", UNIT_MS.m],
  ];
  let remaining = whole;
  let output = "";
  for (const [label, size] of units) {
    const count = Math.floor(remaining / size);
    if (count > 0) {
      output += `${count}${label}`;
      remaining -= count * size;
    }
  }
  const seconds = Math.floor(remaining / 1_000);
  if (seconds > 0) output += `${seconds}s`;
  return output.length > 0 ? output : "0s";
}
