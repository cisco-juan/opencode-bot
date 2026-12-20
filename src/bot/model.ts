/**
 * Model reference helpers. OpenCode writes model references as
 * `providerID/modelID` with an optional `#variant` suffix, for example
 * `opencode-go/deepseek-v4.1-flash#fast`.
 */

export type ModelRefParts = {
  providerID: string;
  modelID: string;
  variant?: string;
};

/**
 * Parse `provider/model` or `provider/model#variant` into its parts. Splits at
 * the first `/` and the first `#` after it; empty parts, extra `#` characters
 * and whitespace inside the reference are rejected.
 */
export function parseModelRef(input: string): ModelRefParts | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null;

  const slash = trimmed.indexOf("/");
  if (slash <= 0) return null;

  const providerID = trimmed.slice(0, slash);
  let modelPart = trimmed.slice(slash + 1);
  if (providerID.length === 0 || modelPart.length === 0) return null;
  if (providerID.includes("#")) return null;

  let variant: string | undefined;
  const hash = modelPart.indexOf("#");
  if (hash !== -1) {
    variant = modelPart.slice(hash + 1);
    modelPart = modelPart.slice(0, hash);
    if (modelPart.length === 0 || variant.length === 0 || variant.includes("#")) return null;
  }

  if (modelPart.length === 0) return null;
  return variant === undefined
    ? { providerID, modelID: modelPart }
    : { providerID, modelID: modelPart, variant };
}

/** Render a model reference back to `provider/model` or `provider/model#variant`. */
export function formatModelRef(ref: ModelRefParts): string {
  const variant = ref.variant !== undefined && ref.variant.length > 0 ? `#${ref.variant}` : "";
  return `${ref.providerID}/${ref.modelID}${variant}`;
}

/**
 * Compare two model reference strings for functional equality. Unparseable or
 * empty references only equal themselves; a missing variant and the explicit
 * `#default` variant both mean "the model's default variant".
 */
export function sameModel(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = typeof a === "string" ? a.trim() : "";
  const right = typeof b === "string" ? b.trim() : "";
  if (left === right) return true;
  if (left === "" || right === "") return false;
  const parsedLeft = parseModelRef(left);
  const parsedRight = parseModelRef(right);
  if (!parsedLeft || !parsedRight) return false;
  if (parsedLeft.providerID !== parsedRight.providerID) return false;
  if (parsedLeft.modelID !== parsedRight.modelID) return false;
  const variantLeft = parsedLeft.variant ?? "default";
  const variantRight = parsedRight.variant ?? "default";
  return variantLeft === variantRight;
}

/** Short, readable error for an unknown or malformed model reference. */
export function formatModelValidationError(ref: string, available: string[]): string {
  const sample = available.slice(0, 5);
  if (sample.length === 0) {
    return `Unknown model "${ref}". No models are currently available.`;
  }
  const extra = available.length > sample.length ? `, ... (${available.length} total)` : "";
  return `Unknown model "${ref}". Available: ${sample.join(", ")}${extra}`;
}
