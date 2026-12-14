import { assets, dataDirectory } from "@swipt/api/file-system";

import type { Calibration } from "./keys";

/**
 * JSON file reads/writes (1.0.4, C-H2).
 *
 * Write side — atomic + one backup: the payload goes to
 * `<name>.tmp` first, the current file (if any) is copied to
 * `<name>.bak`, then the tmp file is moved onto `<name>`. A
 * kill mid-write therefore leaves either the old file or the
 * new file intact, never a truncated one; the tmp orphan is
 * harmless and overwritten by the next write. `move` may refuse
 * to overwrite on some hosts, so a failed move retries after
 * deleting the target — the backup still covers that window.
 *
 * Read side — the old "corrupt reads as null (empty)" contract
 * is gone (same item): a missing file reads as null (fresh
 * install / never written), but a present-but-unparseable file
 * first falls back to the `.bak` copy and, when that is missing
 * or corrupt too, THROWS instead of silently presenting empty
 * data. Callers that used `?? []` / `?? freshStatus` keep their
 * meaning for the missing-file case only; a genuinely damaged
 * file now surfaces as an error (and the service loop logs it,
 * C-H1) instead of wiping the queue / my library to empty.
 * A missing main file with a good backup also reads the backup
 * (covers the delete-then-move window above).
 */
const readJsonText = async (name: string): Promise<string | null> => {
  try {
    return await dataDirectory.file(name).text();
  } catch {
    return null;
  }
};

const parseBackup = async <T>(name: string): Promise<T | null> => {
  const backupText = await readJsonText(`${name}.bak`);
  if (backupText === null) {
    return null;
  }
  try {
    return JSON.parse(backupText) as T;
  } catch {
    return null;
  }
};

const readJson = async <T>(name: string): Promise<T | null> => {
  const text = await readJsonText(name);
  if (text === null) {
    // No main file: a backup means the last write died between
    // the backup copy and the move — read the backup, not empty.
    return parseBackup<T>(name);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    const backup = await parseBackup<T>(name);
    if (backup !== null) {
      return backup;
    }
    throw new Error(
      `${name} 已损坏且没有可用的备份（不是空文件，别当空处理）`,
    );
  }
};

const writeJson = async (name: string, value: unknown) => {
  const tmp = dataDirectory.file(`${name}.tmp`);
  await tmp.write(JSON.stringify(value));
  // One backup generation: best effort — a backup failure must
  // never block the write itself.
  try {
    const current = dataDirectory.file(name);
    if (await current.stat()) {
      await current.copy(dataDirectory.file(`${name}.bak`));
    }
  } catch {
    // No current file yet, or the copy failed: proceed; the tmp
    // file still lands atomically below.
  }
  const target = dataDirectory.file(name);
  try {
    await tmp.move(target);
  } catch {
    await target.delete().catch(() => undefined);
    await tmp.move(target);
  }
};

/** True when a file with this name exists in the data directory. */
export const dataFileExists = async (name: string): Promise<boolean> => {
  try {
    await dataDirectory.file(name).text();
    return true;
  } catch {
    return false;
  }
};

export const readCalibration = () =>
  readJson<Calibration>("calibration.json");

export const writeCalibration = (calibration: Calibration) =>
  writeJson("calibration.json", calibration);

/**
 * A saved calibration plus its recognition-completeness record
 * (0.4.5): the 1-based key numbers recognition truly measured when
 * the calibration was saved. Lattice-completed (inferred) keys and
 * keys no candidate claimed are NOT in the list — only a full 15
 * means every key position was actually seen. Calibrations saved
 * before 0.4.5 carry no list at all; readers must treat those as
 * "completeness unverified", never as complete.
 */
export interface CalibrationRecord extends Calibration {
  foundKeys?: number[];
}

export const readCalibrationRecord = () =>
  readJson<CalibrationRecord>("calibration.json");

export const writeCalibrationRecord = (record: CalibrationRecord) =>
  writeJson("calibration.json", record);

// ---------------------------------------------------------------------------
// Player state, shared between the page, the shortcut actions and the
// background service through files in the data directory. The page
// and the shortcuts WRITE the command file; the resident service
// polls it and is the single writer of the status file. The queue
// and settings are written by actions only; the service reads them
// when a song starts.
// ---------------------------------------------------------------------------

/** One queued song. Notes ride along as flat [timeMs, key, ...] pairs. */
export interface QueueEntry {
  /** Display name. */
  name: string;
  /** "builtin" (from the shipped library) or "mine" (imported). */
  source: string;
  notes: number[];
  /**
   * Note count when the notes themselves live outside the queue
   * (shuffle queues reference library entries instead of inlining
   * them: a full-library shuffle would otherwise rewrite ~7 MB on
   * every queue edit). Notes are resolved by the service at song
   * start. Absent for ordinary entries, whose notes are inline.
   */
  noteCount?: number;
  /** Built-in library id, for reference-resolved entries. */
  bid?: number;
  /** My-library id, for reference-resolved entries. */
  mid?: string;
  /**
   * Per-song speed gear (0.4.5): one of the three presets
   * 0.8 / 1 / 1.25. Absent means "follow the global speed". The
   * service applies the gear captured for the entry when that
   * song starts, overriding the global speed for that song only.
   */
  gear?: number;
}

export type PlayerState = "idle" | "playing" | "paused";

export interface PlayerCommand {
  /** Monotonic id so the service can tell a fresh command from a stale file. */
  seq: number;
  cmd:
    | "play"
    | "pause"
    | "resume"
    | "next"
    | "stop"
    | "reshuffle"
    | "reloadqueue"
    | "playindex"
    | "remode";
  at: number;
  /** Queue position for "playindex" (0-based). */
  index?: number;
}

export interface PlayerStatus {
  state: PlayerState;
  /** Name of the song currently playing or paused ("" when idle). */
  song: string;
  /** 1-based position inside the queue while playing (0 when idle). */
  queueIndex: number;
  /** 1-based position of the song that plays after the current
   * one (0 when there is none, or the shuffle bag has not dealt
   * it yet). The queue file itself is never reordered, so in
   * shuffle mode this is the only place the real next song
   * shows. */
  nextIndex?: number;
  queueTotal: number;
  /** Notes already played in the current song. */
  notesPlayed: number;
  /** Playback speed multiplier captured at the current song's start. */
  speed: number;
  lastCmd: string;
  /** Service heartbeat, epoch ms of the last status write. */
  heartbeat: number;
  /** Shortcut invocations and player events, newest last. */
  log: string[];
}

export const readCommand = () => readJson<PlayerCommand>("command.json");

export const writeCommand = (command: PlayerCommand) =>
  writeJson("command.json", command);

export const readStatus = () => readJson<PlayerStatus>("status.json");

export const writeStatus = (status: PlayerStatus) =>
  writeJson("status.json", status);

/// The queue's alphabetical order (Grace, 2026-12-06): by the
/// library's pinyin sort key where the name is a built-in song,
/// by plain name otherwise. One helper for every reader and
/// writer, so the displayed list, the page's indices and the
/// service's in-memory queue always share this one order.
const sortQueueEntries = async (
  queue: QueueEntry[],
): Promise<QueueEntry[]> => {
  const index = await readBuiltinIndex().catch(() => [] as LibraryEntry[]);
  const keys = new Map(index.map((e) => [e.n, e.s ?? e.n]));
  const keyOf = (entry: QueueEntry) => keys.get(entry.name) ?? entry.name;
  return [...queue].sort((a, b) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
};

export const readQueue = async (): Promise<QueueEntry[]> =>
  // Sorted on read as well as on write (0.4.8): a queue file
  // written before the ordering rule — or by an older engine —
  // still presents alphabetically the moment it is loaded, with
  // no edit needed to trigger a re-write. Shuffle playback
  // order lives in the service's in-memory bag, never here.
  sortQueueEntries((await readJson<QueueEntry[]>("queue.json")) ?? []);

export const writeQueue = async (queue: QueueEntry[]) => {
  await writeJson("queue.json", await sortQueueEntries(queue));
};

/**
 * The queue's play mode. Since 0.4.3 this is a playback state
 * only: it says nothing about how the queue was built, and queue
 * edits (add / remove / move / clear) never touch it. Only the
 * mode switch (setplaymode, and shuffleplay as its alias) writes
 * it. Since 0.4.7 the mode never reorders the queue file (the
 * file stays alphabetical); in shuffle mode the service picks
 * the next song from an in-memory shuffled bag instead. No record
 * (or an unknown value) reads as shuffle (1.0.4(2), Grace
 * 2026-12-12): shuffle is the default; only an explicitly stored
 * "normal" reads back as normal.
 */
export type QueueMode = "normal" | "shuffle";

export const readQueueMode = async (): Promise<QueueMode> =>
  ((await readJson<{ mode?: string }>("queuemode.json"))?.mode ===
  "normal"
    ? "normal"
    : "shuffle");

export const writeQueueMode = (mode: QueueMode) =>
  writeJson("queuemode.json", { mode });

export interface PlayerSettings {
  /** Playback speed multiplier, 0.5 - 2.0. */
  speed: number;
  /** Spec item 26: swipe a positively identified notification
   * banner away and resume playing. Default off. */
  autoSwipeBanner?: boolean;
  /** Spec item 26: the one-time Do-Not-Disturb reminder was shown. */
  dndReminded?: boolean;
}

export const readSettings = async (): Promise<PlayerSettings> => {
  const saved = await readJson<PlayerSettings>("settings.json");
  const speed =
    typeof saved?.speed === "number" &&
    saved.speed >= 0.5 &&
    saved.speed <= 2
      ? saved.speed
      : 1;
  return {
    speed,
    autoSwipeBanner: saved?.autoSwipeBanner === true,
    dndReminded: saved?.dndReminded === true,
  };
};

export const writeSettings = (settings: PlayerSettings) =>
  writeJson("settings.json", settings);

// ---------------------------------------------------------------------------
// Libraries.
// ---------------------------------------------------------------------------

export interface LibraryEntry {
  i: number;
  n: string;
  a: string;
  /** Note count. */
  c: number;
  /** Duration of the last note, ms in sheet time. */
  d: number;
  /** Sort key: pinyin for Chinese titles, lowercase otherwise. */
  s?: string;
}

let builtinIndexCache: LibraryEntry[] | null = null;
let builtinSongsCache: number[][] | null = null;

/** The shipped library index (assets/library/index.json). */
export const readBuiltinIndex = async (): Promise<LibraryEntry[]> => {
  if (!builtinIndexCache) {
    builtinIndexCache = JSON.parse(
      await assets.file("library/index.json").text(),
    ) as LibraryEntry[];
  }
  return builtinIndexCache;
};

/** Flat [timeMs, key, ...] notes of one built-in song. */
export const readBuiltinNotes = async (id: number): Promise<number[]> => {
  if (!builtinSongsCache) {
    builtinSongsCache = JSON.parse(
      await assets.file("library/songs.json").text(),
    ) as number[][];
  }
  return builtinSongsCache[id] ?? [];
};

/** A song the user imported, kept whole in the data directory. */
export interface MySong {
  id: string;
  name: string;
  notes: number[];
}

export const readMySongs = async (): Promise<MySong[]> =>
  (await readJson<MySong[]>("mysongs.json")) ?? [];

export const writeMySongs = (songs: MySong[]) =>
  writeJson("mysongs.json", songs);
