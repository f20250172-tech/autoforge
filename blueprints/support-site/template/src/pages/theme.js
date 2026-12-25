// @ts-check
/**
 * `GET /theme.css`: every colour of the site as CSS custom properties, derived from the two brand colours (SPEC §5).
 *
 * The owner may pick any colour. Whatever it is, text on it and text in it must stay readable (WCAG AA, 4.5:1) in the
 * light and in the dark theme, so the shades are computed here instead of being written into site.css.
 */

/** @typedef {[number, number, number]} Rgb */

export const MIN_TEXT_CONTRAST = 4.5;
/** For borders and other parts that must be recognisable but are not read. */
const MIN_SHAPE_CONTRAST = 3;

const WHITE = '#ffffff';
const BLACK = '#000000';
const INK = '#17202b';

/** Neutral colours of both themes; `surface` is the background of cards, `page` the one behind them. */
const LIGHT = Object.freeze({
  page: '#ffffff', surface: '#ffffff', subtle: '#f6f7f8', line: '#dfe3e8', control: '#7b8592', ink: INK,
  muted: '#55606e', danger: '#b42318', dangerTint: '#fef3f2', ok: '#12693f', shadow: 'rgb(23 32 43 / 0.12)',
});
const DARK = Object.freeze({
  page: '#11161c', surface: '#1a2129', subtle: '#151b22', line: '#303a45', control: '#7d8996', ink: '#e8ecf0',
  muted: '#a9b4c0', danger: '#ff9c92', dangerTint: '#33201f', ok: '#7fd8a6', shadow: 'rgb(0 0 0 / 0.5)',
});

/** @param {string} hex `#rrggbb` @returns {Rgb} */
function toRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * @param {string} a `#rrggbb` @param {string} b `#rrggbb`
 * @param {number} share part of `b`, 0–1
 * @returns {string} `#rrggbb`
 */
export function mix(a, b, share) {
  const other = toRgb(b);
  const parts = toRgb(a).map((value, i) => Math.round(value + (other[i] - value) * share));
  return `#${parts.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

/** Relative luminance as defined by WCAG 2. @param {string} hex */
export function luminance(hex) {
  const [r, g, b] = toRgb(hex).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1–21. @param {string} a `#rrggbb` @param {string} b `#rrggbb` */
export function contrast(a, b) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Text colour for a background. White is preferred because it looks better on saturated colours; pure black is needed
 * for a few middle tones on which neither white nor the softer ink is readable.
 * @param {string} background `#rrggbb`
 */
export function textOn(background) {
  return [WHITE, INK].find((color) => contrast(color, background) >= MIN_TEXT_CONTRAST) ?? BLACK;
}

/**
 * The nearest shade of `color` that reaches `ratio` on every one of the backgrounds.
 * @param {string} color @param {string[]} backgrounds all light or all dark @param {number} [ratio]
 */
export function readableShade(color, backgrounds, ratio = MIN_TEXT_CONTRAST) {
  const target = luminance(backgrounds[0]) > 0.18 ? BLACK : WHITE;
  for (let share = 0; share < 1; share += 0.02) {
    const shade = mix(color, target, share);
    if (backgrounds.every((background) => contrast(shade, background) >= ratio)) return shade;
  }
  return target;
}

/** Pale brand colour for backgrounds. @param {string} color @param {typeof LIGHT | typeof DARK} neutral */
const tintOf = (color, neutral) => mix(neutral.surface, color, neutral === DARK ? 0.16 : 0.07);

/**
 * @param {string} name @param {string} color @param {typeof LIGHT | typeof DARK} neutral
 * @param {string[]} tints of both brand colours: text in one of them also stands on the tint of the other
 */
function shadesOf(name, color, neutral, tints) {
  const dark = neutral === DARK;
  // A navy button on a dark page, or a white one on a white page, would be invisible.
  const fill = dark ? readableShade(color, [neutral.page, neutral.surface], MIN_SHAPE_CONTRAST) : color;
  const text = textOn(fill);
  return {
    [name]: fill,
    [`on-${name}`]: text,
    // Away from the text colour, so hovering never makes the label harder to read.
    [`${name}-hover`]: mix(fill, text === WHITE ? BLACK : WHITE, 0.14),
    [`${name}-edge`]: readableShade(fill, [neutral.page, neutral.surface], MIN_SHAPE_CONTRAST),
    [`${name}-ink`]: readableShade(color, [neutral.surface, neutral.page, neutral.subtle, ...tints]),
    [`${name}-tint`]: tintOf(color, neutral),
    [`${name}-line`]: mix(neutral.surface, fill, 0.3),
  };
}

/**
 * @param {{ primaryColor: string, accentColor: string }} brand
 * @param {'light' | 'dark'} theme
 * @returns {Record<string, string>} property name without `--` → colour
 */
export function themeColors(brand, theme) {
  const neutral = theme === 'dark' ? DARK : LIGHT;
  const { dangerTint, ...rest } = neutral;
  const tints = [tintOf(brand.primaryColor, neutral), tintOf(brand.accentColor, neutral)];
  return {
    ...rest,
    'danger-tint': dangerTint,
    ...shadesOf('brand', brand.primaryColor, neutral, tints),
    ...shadesOf('accent', brand.accentColor, neutral, tints),
  };
}

/** @param {{ primaryColor: string, accentColor: string }} brand @returns {string} style sheet */
export function renderThemeCss(brand) {
  /** @param {'light' | 'dark'} theme @param {string} indent */
  const block = (theme, indent) => Object.entries(themeColors(brand, theme))
    .map(([name, value]) => `${indent}--${name}: ${value};`).join('\n');
  return `:root {
  color-scheme: light dark;
${block('light', '  ')}
}

@media (prefers-color-scheme: dark) {
  :root {
${block('dark', '    ')}
  }
}
`;
}
