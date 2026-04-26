/**
 * Strip markdown code fences from a string.
 * Handles both ``` and ```json variants.
 */
export function stripCodeFence(str: string): string {
  return str
    .replace(/^```(?:json)?\n?/m, "")
    .replace(/```\s*$/m, "")
    .trim();
}
