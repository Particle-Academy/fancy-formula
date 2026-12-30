/**
 * Trims in one pass. A pattern such as `/ +$/` starts again at every space of a
 * run that is not at the end, which is quadratic: seconds for one long cell.
 */

/** `text` without the characters of `chars` at its end. */
export function trimRight(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

/** `text` without the characters of `chars` at its start and its end. */
export function trimBoth(text: string, chars: string): string {
  const kept = trimRight(text, chars);
  let start = 0;
  while (start < kept.length && chars.includes(kept[start])) start++;
  return kept.slice(start);
}
