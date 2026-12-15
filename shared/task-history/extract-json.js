/**
 * Extract one JSON object from a model response. Accepts a bare object, a fenced block,
 * or prose surrounding the first balanced object; rejects arrays and non-JSON text.
 * @param {string} raw
 * @returns {string | null}
 */
export function extractJsonObject(raw) {
  const text = raw.trim();
  const candidates = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced !== null && typeof fenced[1] === 'string') candidates.push(fenced[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return JSON.stringify(parsed);
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}
