import type { Point } from "@swipt/api";

/** Calibration for Sky's 3 rows x 5 columns (15-key) instrument grid. */
export interface Calibration {
  /** Center x of the top-left key (key 1), in screen points. */
  x0: number;
  /** Center y of the top-left key (key 1), in screen points. */
  y0: number;
  /** Horizontal distance between adjacent key centers. */
  dx: number;
  /** Vertical distance between adjacent key centers. */
  dy: number;
}

export const keyCount = 15;

/** Keys are numbered 0-14, left to right, top to bottom (Sky Studio 1Key0-1Key14). */
export const keyPoint = (cal: Calibration, key: number): Point => {
  const row = Math.floor(key / 5);
  const col = key % 5;
  return [cal.x0 + col * cal.dx, cal.y0 + row * cal.dy];
};

/**
 * Starting guess for a landscape full-screen instrument: the grid is roughly
 * centered, spanning about 44% of the width and 32% of the height.
 * The user adjusts these four numbers until probe taps land on the keys.
 */
export const defaultCalibration = (width: number, height: number): Calibration => ({
  x0: Math.round(width * 0.28),
  y0: Math.round(height * 0.3),
  dx: Math.round(width * 0.11),
  dy: Math.round(height * 0.16),
});
