/**
 * Text as BYTES. The specification counts formula length, offsets and spans in
 * UTF-8 bytes and orders names by them, while a JavaScript string is UTF-16.
 * Everything that has to agree with the other languages goes through here.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/** The UTF-8 bytes of a text as a string of code units 0..255: one character per byte. */
export function toByteString(text: string): string {
  // Plain ASCII is its own byte string, and nearly every formula is.
  if (!/[^\0-\x7f]/.test(text)) return text;
  const bytes = utf8(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return out;
}

export function fromByteString(bytes: string): string {
  if (!/[^\0-\x7f]/.test(bytes)) return bytes;
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i);
  return decoder.decode(out);
}

export function byteLength(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && isLow(text.charCodeAt(i + 1))) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function isLow(c: number): boolean {
  return c >= 0xdc00 && c < 0xe000;
}

/**
 * Order by UTF-8 bytes, which is code-point order. JavaScript's own `<` orders
 * UTF-16 code units and puts an emoji BEFORE U+FFFD; the difference only shows
 * above the BMP, so it would sit unnoticed in every ASCII test.
 */
export function compareBytes(a: string, b: string): -1 | 0 | 1 {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    // A surrogate stands for a code point above every BMP character.
    if (x >= 0xd800 && y >= 0xd800) {
      if (x < 0xe000) x += 0x10000;
      if (y < 0xe000) y += 0x10000;
    }
    return x < y ? -1 : 1;
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

/** Upper-case ASCII letters ONLY: names, sheets and functions fold this way in every leg. */
export function asciiUpper(text: string): string {
  return text.replace(/[a-z]+/g, (m) => m.toUpperCase());
}

/** A string of ASCII digits, at least one. */
export function isDigits(text: string): boolean {
  return /^[0-9]+$/.test(text);
}
