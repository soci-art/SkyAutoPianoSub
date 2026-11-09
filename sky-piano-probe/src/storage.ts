import { dataDirectory } from "@swipt/api/file-system";

import type { Calibration } from "./keys";

export const readCalibration = async (): Promise<Calibration | null> => {
  try {
    return JSON.parse(
      await dataDirectory.file("calibration.json").text(),
    ) as Calibration;
  } catch {
    return null;
  }
};

export const writeCalibration = (calibration: Calibration) =>
  dataDirectory.file("calibration.json").write(JSON.stringify(calibration));
