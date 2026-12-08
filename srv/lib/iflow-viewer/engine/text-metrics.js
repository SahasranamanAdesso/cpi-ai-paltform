'use strict';

/**
 * Approximate 12px Arial / Helvetica glyph widths in CSS pixels,
 * matching browser `canvas.getContext('2d').measureText` closely.
 */
const CHAR_WIDTHS = {
  ' ': 3.33, '!': 3.33, '"': 4.26, '#': 6.67, '$': 6.67, '%': 10.67, '&': 8.0, "'": 2.29,
  '(': 4.0, ')': 4.0, '*': 4.67, '+': 7.01, ',': 3.33, '-': 4.0, '.': 3.33, '/': 3.33,
  '0': 6.67, '1': 6.67, '2': 6.67, '3': 6.67, '4': 6.67, '5': 6.67, '6': 6.67, '7': 6.67,
  '8': 6.67, '9': 6.67, ':': 3.33, ';': 3.33, '<': 7.01, '=': 7.01, '>': 7.01, '?': 6.67,
  '@': 12.18,
  'A': 8.0, 'B': 8.0, 'C': 8.67, 'D': 8.67, 'E': 8.0, 'F': 7.33, 'G': 9.33, 'H': 8.67,
  'I': 3.33, 'J': 6.0, 'K': 8.0, 'L': 6.67, 'M': 10.0, 'N': 8.67, 'O': 9.33, 'P': 8.0,
  'Q': 9.33, 'R': 8.67, 'S': 8.0, 'T': 7.33, 'U': 8.67, 'V': 8.0, 'W': 11.33, 'X': 8.0,
  'Y': 8.0, 'Z': 7.33,
  '[': 3.33, '\\': 3.33, ']': 3.33, '^': 5.63, '_': 6.67, '`': 4.0,
  'a': 6.67, 'b': 6.67, 'c': 6.0, 'd': 6.67, 'e': 6.67, 'f': 3.33, 'g': 6.67, 'h': 6.67,
  'i': 2.67, 'j': 2.67, 'k': 6.0, 'l': 2.67, 'm': 10.0, 'n': 6.67, 'o': 6.67, 'p': 6.67,
  'q': 6.67, 'r': 4.0, 's': 6.0, 't': 3.33, 'u': 6.67, 'v': 6.0, 'w': 8.67, 'x': 6.0,
  'y': 6.0, 'z': 6.0,
  '{': 4.01, '|': 3.12, '}': 4.01, '~': 7.01
};

function measureTextWidth(text) {
  const s = String(text ?? '');
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch in CHAR_WIDTHS) {
      total += CHAR_WIDTHS[ch];
    } else if (ch.charCodeAt(0) > 0x2000) {
      // CJK / full-width characters
      total += 12;
    } else {
      total += 6.67;
    }
  }
  return total;
}

/**
 * Word-wrap text into lines constrained by `maxWidth` and `maxHeight` (12px/line),
 * matching `sap.galilei.ui.common.Text.wordWrapText` contract.
 */
function wordWrapText(text, maxWidth, maxHeight) {
  const raw = String(text ?? '');
  const lineLimit = Math.max(1, Math.floor((maxHeight || 12) / 12));
  const limitW = Math.max(1, maxWidth);
  const paragraphs = raw.split(/\r?\n/);
  const lines = [];
  let clipped = false;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureTextWidth(candidate) <= limitW) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = '';
        }
        if (measureTextWidth(word) <= limitW) {
          current = word;
        } else {
          // Single token wider than maxWidth: wrap character-by-character and flag clipped
          // so fitText widens the step box until the whole word fits on one line.
          let chunk = '';
          for (const ch of word) {
            if (measureTextWidth(chunk + ch) <= limitW || !chunk) {
              chunk += ch;
            } else {
              lines.push(chunk);
              chunk = ch;
              clipped = true;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) lines.push(current);
  }

  if (lines.length > lineLimit) {
    clipped = true;
  }
  const kept = lines.slice(0, lineLimit);
  const totalWidth = kept.length ? Math.max(...kept.map(measureTextWidth)) : 0;
  return {
    lines: kept,
    isLinesClipped: clipped,
    totalWidth
  };
}

module.exports = {
  measureTextWidth,
  wordWrapText
};
