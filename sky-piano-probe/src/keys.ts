import type { Point } from "@swipt/api";

/**
 * Sky's instrument panel is a LANDSCAPE grid: 5 columns x 3 rows.
 * Key order (Sky Studio 1Key0-1Key14) runs row by row: keys 1-5 in
 * the top row left to right, 6-10 in the middle row, 11-15 in the
 * bottom row.
 *
 * History: up to 0.3.8 this file claimed a portrait 3x5 grid numbered
 * down the columns. That came from misreading the rotation of Grace's
 * portrait screen recordings — the panel only LOOKS like 3 wide x 5
 * tall in those frames. Re-measured with the axes straight (two
 * recordings agree): the cells are near-square with a pitch of about
 * 76 pt on both axes, and the panel sits fully on screen.
 */
export interface Calibration {
  /** Center x of key 1 (top-left key), in screen points. */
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
  const col = key % 5;
  const row = Math.floor(key / 5);
  return [cal.x0 + col * cal.dx, cal.y0 + row * cal.dy];
};

/**
 * Measured on Grace's phone (932x430 pt landscape) from her screen
 * recordings: key centers span roughly x 300-610 and y 90-240, pitch
 * about 78 x 75 pt. A confirmed auto-recognition or a manual
 * calibration replaces these numbers on device.
 */
export const defaultCalibration = (width: number, height: number): Calibration => ({
  x0: Math.round(width * 0.322),
  y0: Math.round(height * 0.209),
  dx: Math.round(width * 0.084),
  dy: Math.round(height * 0.174),
});

/**
 * Plausibility window for a calibration on a screen of this size.
 * The bogus grid a failed 0.3.8 recognition saved (dy 44, smaller
 * than one key) falls outside it, which is how the self-heal in the
 * extension spots and replaces it.
 */
export const isPlausibleCalibration = (
  cal: Calibration,
  width: number,
  height: number,
): boolean =>
  cal.dx >= width * 0.055 &&
  cal.dx <= width * 0.115 &&
  cal.dy >= height * 0.11 &&
  cal.dy <= height * 0.24 &&
  cal.x0 >= width * 0.12 &&
  cal.x0 <= width * 0.55 &&
  cal.y0 >= height * 0.03 &&
  cal.y0 <= height * 0.5;
