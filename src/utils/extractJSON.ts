/**
 * Extract JSON from an LLM response.
 *
 * LLMs often wrap JSON in markdown code fences or add prose around it.
 * This function handles:
 *   1. Direct JSON.parse
 *   2. Stripping ```json ... ``` fences, then parse
 *   3. Regex extract of first { } block
 *   4. Regex extract of first [ ] block
 *   5. Throw with context if nothing works
 */
export function extractJSON(raw: string, agentName = "agent"): unknown {
  if (!raw || typeof raw !== "string") {
    throw new Error(`[${agentName}] LLM returned empty response`);
  }

  // Try direct parse
  try {
    return JSON.parse(raw);
  } catch {
    // fall through
  }

  // Strip code fences and try again
  const fenceStripped = raw
    .replace(/^```(?:json)?\s*/im, "")
    .replace(/```\s*$/im, "")
    .trim();
  try {
    return JSON.parse(fenceStripped);
  } catch {
    // fall through
  }

  // Try regex extract of first { } block
  const objMatch = raw.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try {
      return JSON.parse(objMatch[0]);
    } catch {
      // fall through
    }
  }

  // Try regex extract of first [ ] block
  const arrMatch = raw.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try {
      return JSON.parse(arrMatch[0]);
    } catch {
      // fall through
    }
  }

  throw new Error(
    `[${agentName}] Could not extract JSON from LLM response.\nFirst 300 chars: ${raw.slice(0, 300)}`,
  );
}
