import { dataDirectory } from "@swipt/api/file-system";

import type { Calibration } from "./keys";

const readJson = async <T>(name: string): Promise<T | null> => {
  try {
    return JSON.parse(await dataDirectory.file(name).text()) as T;
  } catch {
    return null;
  }
};

export const readCalibration = () =>
  readJson<Calibration>("calibration.json");

export const writeCalibration = (calibration: Calibration) =>
  dataDirectory.file("calibration.json").write(JSON.stringify(calibration));

/**
 * Push-notification address (Bark/ntfy) for recognition success,
 * stored as {url: string} in notify.json. An empty string means off.
 */
export const readNotifyUrl = async (): Promise<string> => {
  const data = await readJson<{ url: string }>("notify.json");
  return data?.url ?? "";
};

export const writeNotifyUrl = (url: string) =>
  dataDirectory.file("notify.json").write(JSON.stringify({ url }));

/**
 * The interface only queues probe commands; the background service (the
 * extension's run loop) executes them. This mirrors how Swipt's own
 * service swiplets work: the UI writes files, the service polls them,
 * so nothing long-running is ever tied to the app being in front.
 */
export type ProbeKind = "chord" | "tempo" | "sustain" | "detect";

export interface ProbeCommand {
  id: number;
  kind: ProbeKind;
  cal: Calibration;
  /** Epoch ms at which the service should fire the probe. */
  fireAt: number;
}

export interface ProbeResult {
  id: number;
  ok: boolean;
  text: string;
}

export const writeCommand = (command: ProbeCommand) =>
  dataDirectory.file("command.json").write(JSON.stringify(command));

export const readCommand = () => readJson<ProbeCommand>("command.json");

export const writeResult = (result: ProbeResult) =>
  dataDirectory.file("result.json").write(JSON.stringify(result));

export const readResult = () => readJson<ProbeResult>("result.json");
