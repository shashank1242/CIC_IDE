import { THEME } from '../styles/theme';
/** The lightest surface small terminal pictures are drawn on (--panel). */
const GROUND = THEME.panel;

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast between two colours written as #rrggbb. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(channels(a)), luminance(channels(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const known = new Map<string, string>();

/**
 * A colour a program chose, light enough to read here. Programs print in every colour there is, also in ones
 * meant for a white window; the live terminal does the same (minimumContrastRatio in TerminalView).
 */
export function legible(colour: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(colour)) return colour;
  let out = known.get(colour);
  if (!out) {
    const from = channels(colour);
    out = colour;
    for (let k = 0.05; contrast(out, GROUND) < 4.5 && k <= 1; k += 0.05) out = `#${from.map((v) => Math.round(v + (255 - v) * k).toString(16).padStart(2, '0')).join('')}`;
    if (known.size > 2000) known.clear();
    known.set(colour, out);
  }
  return out;
}
