import type { Page } from '@playwright/test';

export async function cssColors(page: Page, values: string[]): Promise<string[]> {
  return page.evaluate(colors => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot sample CSS colors without a canvas');
    return colors.map(color => {
      if (!CSS.supports('color', color)) throw new Error('Invalid CSS color: ' + color);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).join(',');
    });
  }, values);
}

export function luminance(rgb: string): number {
  const [red, green, blue] = rgb.split(',').map(Number).map(value => value / 255).map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrast(a: string, b: string): number {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
