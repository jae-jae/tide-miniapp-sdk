/** The sizes of the simulated screen by name, in points. The status bar and the safe area are always those of an iPhone without a home button. */
export const SCREEN_SIZES = {
  narrow: { width: 320, height: 693 },
  small: { width: 375, height: 667 },
  default: { width: 402, height: 874 },
  large: { width: 440, height: 956 },
};

const MIN = 240;
const MAX = 2000;

/** Reads the value of `--size`: a name or `<width>x<height>`. */
export function parseScreenSize(value) {
  if (value === undefined) return SCREEN_SIZES.default;
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (Object.hasOwn(SCREEN_SIZES, text)) return SCREEN_SIZES[text];
  const match = text.match(/^(\d+)x(\d+)$/);
  if (!match) {
    throw new Error(`--size is ${Object.keys(SCREEN_SIZES).join(', ')}, or a width and height such as 320x693${text ? ` (got "${value}")` : ''}.`);
  }
  const [width, height] = [Number(match[1]), Number(match[2])];
  if ([width, height].some(n => n < MIN || n > MAX)) {
    throw new Error(`--size: width and height are between ${MIN} and ${MAX} (got ${width}x${height}).`);
  }
  return { width, height };
}

/** The player is as wide as the screen, in 16:9. */
export const playerHeight = size => Math.round(size.width * 9 / 16);
