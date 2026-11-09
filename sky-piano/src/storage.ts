import { dataDirectory } from "@swipt/api/file-system";

import type { Calibration } from "./keys";

const readJson = async <T>(name: string): Promise<T | null> => {
  try {
    return JSON.parse(await dataDirectory.file(name).text()) as T;
  } catch {
    return null;
  }
};

const writeJson = (name: string, value: unknown) =>
  dataDirectory.file(name).write(JSON.stringify(value));

export const readCalibration = () =>
  readJson<Calibration>("calibration.json");

export const writeCalibration = (calibration: Calibration) =>
  writeJson("calibration.json", calibration);

/**
 * Player state shared between the page, the shortcut actions and the
 * background service. The page and the shortcuts only ever WRITE the
 * command file; the resident service polls it and is the single writer
 * of the status file. Nothing long-running is tied to the page being in
 * front — the same file-command pattern the probe's service used.
 */
export type PlayerState = "idle" | "playing" | "paused";

export interface PlayerCommand {
  /** Monotonic id so the service can tell a fresh command from a stale file. */
  seq: number;
  cmd: "play" | "pause" | "resume" | "next" | "stop";
  at: number;
}

export interface PlayerStatus {
  state: PlayerState;
  /** Verification melody position while playing/paused. */
  noteIndex: number;
  lastCmd: string;
  /** Service heartbeat, epoch ms of the last poll loop iteration. */
  heartbeat: number;
  /** Shortcuts that reached the extension, with caller and time. */
  log: string[];
}

export const readCommand = () => readJson<PlayerCommand>("command.json");

export const writeCommand = (command: PlayerCommand) =>
  writeJson("command.json", command);

export const readStatus = () => readJson<PlayerStatus>("status.json");

export const writeStatus = (status: PlayerStatus) =>
  writeJson("status.json", status);
