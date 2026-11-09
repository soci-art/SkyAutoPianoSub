import type { Point } from "@swipt/api";

/**
 * Sky's instrument panel on this phone is a PORTRAIT overlay: 3 columns
 * x 5 rows, drawn on the right side of the landscape screen. Key order
 * (Sky Studio 1Key0-1Key14) runs down the columns: keys 1-5 in the left
 * column top to bottom, 6-10 in the middle, 11-15 on the right.
 */
export interface Calibration {
  /** Center x of key 1 (top of the left column), in screen points. */
  x0: number;
  /** Center y of key 1, in screen points. */
  y0: number;
  /** Horizontal distance between adjacent key centers. */
  dx: number;
  /** Vertical distance between adjacent key centers. */
  dy: number;
}

export const keyCount = 15;

export const keyPoint = (cal: Calibration, key: number): Point => {
  const col = Math.floor(key / 5);
  const row = key % 5;
  return [cal.x0 + col * cal.dx, cal.y0 + row * cal.dy];
};

/**
 * Measured on Grace's phone (932x430 pt landscape) from her screen
 * recording: the panel's key centers sit at about 59% / 74% / 89% of
 * the width and 48% / 75% / 101% / 128% / 154% of the height. A
 * successful auto-recognition replaces these numbers on device.
 */
export const defaultCalibration = (width: number, height: number): Calibration => ({
  x0: Math.round(width * 0.59),
  y0: Math.round(height * 0.484),
  dx: Math.round(width * 0.15),
  dy: Math.round(height * 0.263),
});
