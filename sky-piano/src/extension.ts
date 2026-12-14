import * as accessibility from "@swipt/api/accessibility";
import * as device from "@swipt/api/device";
import { requestDisambiguation, requestValue } from "@swipt/api/app-intents";
import { Client } from "@swipt/api/http";
import * as input from "@swipt/api/input";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import {
  defaultCalibration,
  isPlausibleCalibration,
  keyPoint,
  type Calibration,
} from "./keys";
import {
  RecognizeResultSchema,
  SaveCalibrationSchema,
  runDetect,
  saveCalibration,
} from "./recognition";
import {
  ensureSkyForeground,
  findSkyBundleId,
  landscapeSize,
  launchSky,
} from "./sky";
import {
  readBuiltinIndex,
  readBuiltinNotes,
  readCalibration,
  readCalibrationRecord,
  readCommand,
  readMySongs,
  readQueue,
  readQueueMode,
  readSettings,
  readStatus,
  writeCalibration,
  writeCommand,
  writeMySongs,
  writeQueue,
  writeQueueMode,
  writeSettings,
  writeStatus,
  type LibraryEntry,
  type MySong,
  type PlayerStatus,
  type QueueEntry,
  type QueueMode,
  dataFileExists,
} from "./storage";

import packageJson from "../package.json";

/**
 * SkyAutoPiano 0.4.5 - three acceptance items. (1) Recognition
 * completeness is recorded and reported honestly (Grace's rule:
 * only 15/15 truly measured keys may read as "recognized"):
 * recognize returns per-key found / inferred / missing lists,
 * savecal stores the measured keys with the calibration, and
 * status reports calFound / calMissing; calibrations saved
 * before this version have no record and read as unverified.
 * (2) Per-song speed gears: a queue entry may carry one of the
 * three preset gears (0.8 / 1 / 1.25); the service applies it
 * when that song starts, overriding the global speed for that
 * song only; no gear means follow the global speed. The new
 * queuesetgear action persists the choice and nudges a running
 * service with a "reloadqueue" command that merges only the
 * gear fields into its in-memory queue. (3) The assistive-dot
 * dialog fixes live on the native side (same-connection
 * pre-check, factual wording); the engine's own texts here were
 * already factual.
 *
 * SkyAutoPiano 0.4.7 - the playlist is alphabetical and shuffle
 * no longer touches it (Grace, 2026-12-06). writeQueue sorts
 * every write by the library's pinyin sort key, so the list the
 * page shows is A-Z in both modes. The 0.4.3 in-place shuffle
 * is retired: setplaymode only flips the flag and sends a
 * "remode" command, and the service picks shuffle playback
 * from an in-memory bag (a shuffled index order it deals at
 * play start and re-deals when exhausted, never repeating the
 * song that just ended) — the file order never changes, and
 * status.nextIndex reports the song that actually plays next.
 * New action queueplay (command "playindex"): tapping a queue
 * entry plays that song now, from idle or mid-playback.
 *
 * SkyAutoPiano 0.4.8 - the alphabetical order is applied on read
 * too, not only on write: a queue saved before the ordering
 * rule (or by an older engine) shows A-Z the moment it loads,
 * no edit needed first. The order the page shows, the indices
 * its taps carry and the service's in-memory queue are the one
 * order; the shuffle bag is dealt over it, so what plays next
 * stays genuinely random while the list itself never moves.
 *
 * SkyAutoPiano 0.4.4 - the app edition's local-file import stops
 * going through the host's pick-a-file form (and its "the
 * selection was cancelled" report): the native side opens the
 * system document picker itself (JSON only, cancel stays silent)
 * and hands the picked file's raw bytes to the new importfile
 * action as base64. The bytes run through the exact same
 * decode/parse/import path as pickfile; pickfile itself stays
 * for the plugin page.
 *
 * SkyAutoPiano 0.4.3 - the play mode becomes a pure playback
 * state (Grace, 2026-12-05): it no longer builds the queue from
 * the library. setplaymode("shuffle") shuffles only the pending
 * entries of the existing queue (the current song keeps its
 * place) and tells the service to re-sync via a "reshuffle"
 * command; setplaymode("normal") flips the flag and nothing
 * else. Queue edits never touch the mode. shuffleplay survives
 * as an alias of the shuffle switch; its old whole-library
 * meaning is gone.
 *
 * SkyAutoPiano 0.3.0 - the UI trio Grace locked on 2026-11-10
 * 23:20. (1) The page's transport section keeps only Start and
 * Stop; Pause/Resume and Next leave the page (their actions stay
 * for the AssistiveTouch shortcuts). (2) Playlist rows render
 * through LabeledContent - the official ad-skipper's own
 * label-left/value-right row - so the drag handle sits at the
 * row's right edge instead of trailing the title. (3) Shuffle
 * play: one tap shuffles the whole library (built-in + mine)
 * into the queue and starts playing; every tap reshuffles.
 * Shuffle entries are references (bid/mid + noteCount), resolved
 * to notes by the service at song start, so a 1,600-song queue
 * file stays tiny. queueview carries the queue mode and the page
 * shows a shuffle queue as a random list (no count). The player
 * engine is byte-identical to 0.2.6/0.2.7.
 *
 * SkyAutoPiano 0.2.6 - smoothness release (Grace's directive:
 * playing quality first, zero tolerance for stutter). The 0.2.5
 * planner is untouched - press units on the sheet's own timeline,
 * <=2 fingers per call, one key per finger per call, no grid, no
 * glide - so articulation is identical. What changes is delivery:
 * the 0.2.5 loop awaited every host call, chaining each call's
 * start to the previous call's full round trip (host preamble +
 * play length + a command-file read); simulation of that model
 * over the library's worst sheets shows rhythm errors random-
 * walking to a 34-157 ms mean - the faint stutter that survived
 * 0.2.5. The 0.2.6 scheduler instead SUBMITS calls into the
 * host's input queue just early enough that each call's
 * predicted start (later of now + learned preamble and the
 * queue's drain moment) lands on its due time; the host's play()
 * then paces the call's 20 ms frames on its own absolute clock.
 * A passage denser than the queue can drain shifts the song
 * anchor by the slip (SAG) instead of jittering per note.
 * Offline simulation of this scheduler (BOCA / Fire /
 * Senbonzakura / Bee; host preambles 20/35/60 ms) puts the mean
 * rhythm error at 5-7 ms, p95 under 20 ms. Side effects, by
 * design: pause and stop let already-queued calls (at most
 * PIPELINE_AHEAD_MS of music) finish sounding; the freeze
 * position stays exact. The command file is re-read on a 40 ms
 * cadence while playing instead of between every note.
 * Carried from 0.2.5: built-in library total on the entry row,
 * playlist drag handles, feed on the renamed repo. The rest is
 * 0.2.4: built-in library (1,623 songs in assets), my library,
 * queue with swipe-delete and long-press drag reorder, resident
 * player service with speed control, key recognition with the
 * confirm-before-save gate, dual update checks over the mirrors.
 */

// 1.0.4 (C-M17/D6): the version has ONE source — package.json.
// It used to be a hardcoded "0.4.6" here while package.json said
// 0.4.14, so the plugin's update check always cried wolf. The
// bundler inlines the JSON at build time (same as App.tsx's
// locales.json import); the built manifest is generated from the
// same package.json by the swipt CLI, so code, manifest and
// locales can no longer drift apart.
const VERSION = packageJson.version;
const FEED_URL =
  "https://github.com/soci-art/SkyAutoPianoSub/releases/latest/download/swiplets.json";
const HOT_URL =
  "https://github.com/soci-art/SkyAutoPianoApp/releases/latest/download/hot.json";
// Grace's fixed source order for every GitHub request (set by her
// on 2026-11-12, locked on 2026-11-22, the same order the app and
// her other projects use): her own accelerator domain first,
// gh-proxy.com second, direct GitHub only as the fallback. One
// source failing moves to the next; the order never changes.
const ghSources = (url: string): string[] => [
  "https://gh.86419753.xyz/" + url,
  "https://gh-proxy.com/" + url,
  url,
];
const FEED_SOURCES = ghSources(FEED_URL);


// Resolve a file from the newest release whose tag starts with a
// prefix (e.g. the daily charts-* releases): the repo's "latest"
// release is not always the one carrying the file, so go through
// the releases API and then download by tag, mirrors included.
const fetchReleaseJson = async (
  http: Client,
  repo: string,
  tagPrefix: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<unknown> => {
  const api = `https://api.github.com/repos/${repo}/releases?per_page=30`;
  for (const apiUrl of ghSources(api)) {
    try {
      const response = await http.fetch(apiUrl, { signal });
      if (!response.ok) {
        continue;
      }
      const releases = (await response.json()) as {
        tag_name?: string;
        assets?: { name?: string }[];
      }[];
      const target = (releases ?? []).find(
        (release) =>
          (release.tag_name ?? "").startsWith(tagPrefix) &&
          (release.assets ?? []).some((asset) => asset.name === fileName),
      );
      if (!target?.tag_name) {
        continue;
      }
      const base = `https://github.com/${repo}/releases/download/${target.tag_name}/${fileName}`;
      for (const url of ghSources(base)) {
        try {
          const fileResponse = await http.fetch(url, { signal });
          if (fileResponse.ok) {
            return await fileResponse.json();
          }
        } catch {
          // Try the next source.
        }
      }
    } catch {
      // Try the next API source.
    }
  }
  return null;
};

const POLL_MS = 120;
/** A finger stays down this long for a plain tap group. */
const TAP_HOLD_MS = 90;
/** Fallback spacing constant (kept for compatibility). */
const ROLL_MS = 30;
/** While a group is this close, the loop fine-waits instead of polling. */
const FINE_WINDOW_MS = 300;
/** Resolution of the fine wait while a group is imminent. */
const FINE_TICK_MS = 8;
/** Groups start sending this early, absorbing host injection time. */
/** (0.2.6: the awaited LEAD_MS send model is gone; see header.) */
/** Smallest gap between two status-file writes during playback. */
const PERSIST_MIN_MS = 2000;
/** Backlog cap: groups fired while catching up; beyond it, re-anchor. */
/** A predicted start slipping past this shifts the song anchor. */
const SAG_MS = 45;
/** How far ahead of a due time the pipeline may feed the host queue. */
const PIPELINE_AHEAD_MS = 900;
/** First guess for the host per-call preamble; learned online. */
const PREAMBLE_INIT_MS = 60;
/** Submit this far before the predicted start moment. */
const SUBMIT_MARGIN_MS = 5;
/** While playing, the command file is re-read at most this often. */
const CMD_POLL_PLAYING_MS = 40;
// ---------------------------------------------------------------------------
// Dispatch planning (0.2.5). A press unit is one key's complete
// lift-press-lift cycle; calls pack units under these limits.
// ---------------------------------------------------------------------------
/** Press units are treated as this long when packing calls. */
const PRESS_LEN_MS = 50;
/** A call spans at most this much sheet time. */
const MERGE_SPAN_MS = 40;
/** A key's presses closer than this merge into one longer press. */
const MIN_SPLIT_MS = 50;
/** Absolute cap on a merged call's span (stacked merges). */
const MAX_SPAN_MS = 120;

// ---------------------------------------------------------------------------
// Schemas (same hand-rolled pattern as the probe's extension).
// ---------------------------------------------------------------------------

const report: Schema<string> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as string }),
    jsonSchema: {
      input: () => ({ type: "string" }),
      output: () => ({ type: "string" }),
    },
  },
};

const intSchema: Schema<number> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as number }),
    jsonSchema: {
      input: () => ({ type: "integer" }),
      output: () => ({ type: "integer" }),
    },
  },
};

const searchInputSchema: Schema<{ query: string; limit: number }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as { query: string; limit: number } }),
    jsonSchema: {
      input: () => ({
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "integer" },
        },
        required: ["query", "limit"],
        additionalProperties: false,
      }),
      output: () => ({ type: "string" }),
    },
  },
};

const moveInputSchema: Schema<{ from: number; to: number }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as { from: number; to: number } }),
    jsonSchema: {
      input: () => ({
        type: "object",
        properties: {
          from: { type: "integer" },
          to: { type: "integer" },
        },
        required: ["from", "to"],
        additionalProperties: false,
      }),
      output: () => ({ type: "string" }),
    },
  },
};

const gearInputSchema: Schema<{ index: number; gear: number }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as { index: number; gear: number } }),
    jsonSchema: {
      input: () => ({
        type: "object",
        properties: {
          index: { type: "integer" },
          gear: { type: "number" },
        },
        required: ["index", "gear"],
        additionalProperties: false,
      }),
      output: () => ({ type: "string" }),
    },
  },
};

/** The three per-song speed presets; anything else is no gear. */
const gearOf = (entry: QueueEntry): number | undefined =>
  entry.gear === 0.8 || entry.gear === 1 || entry.gear === 1.25
    ? entry.gear
    : undefined;

/**
 * Identity of a queue entry (1.0.4, C-L21/C-M14): reference
 * entries match by their library id (bid/mid); inline entries
 * by name + source. Never by position alone — positions shift
 * whenever a song is deleted or added, which used to merge a
 * gear onto the wrong song and resume playback from the wrong
 * song after a disk re-read.
 */
const sameQueueEntry = (a: QueueEntry, b: QueueEntry): boolean => {
  if (a.bid !== undefined && b.bid !== undefined) {
    return a.bid === b.bid;
  }
  if (a.mid !== undefined && b.mid !== undefined) {
    return a.mid === b.mid;
  }
  return a.name === b.name && a.source === b.source;
};

const fileImportSchema: Schema<{ name: string; data: string }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as { name: string; data: string } }),
    jsonSchema: {
      input: () => ({
        type: "object",
        properties: {
          name: { type: "string" },
          data: { type: "string" },
        },
        required: ["name", "data"],
        additionalProperties: false,
      }),
      output: () => ({ type: "string" }),
    },
  },
};

const songEntryJsonSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    meta: { type: "string" },
    section: { type: "string" },
  },
  required: ["id", "name", "meta"],
  additionalProperties: false,
};

const songListJsonSchema = {
  type: "object",
  properties: {
    total: { type: "number" },
    entries: { type: "array", items: songEntryJsonSchema },
    libtotal: { type: "number" },
  },
  required: ["total", "entries"],
  additionalProperties: false,
};

interface SongEntry {
  id: string;
  name: string;
  meta: string;
  /** A-Z section letter (app edition full-list mode only). */
  section?: string;
}

interface SongList {
  total: number;
  entries: SongEntry[];
  libtotal?: number;
}

const songListSchema: Schema<SongList> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as SongList }),
    jsonSchema: {
      input: () => songListJsonSchema,
      output: () => songListJsonSchema,
    },
  },
};

const queueJsonSchema = {
  type: "object",
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          meta: { type: "string" },
          gear: { type: "number" },
        },
        required: ["name", "meta", "gear"],
        additionalProperties: false,
      },
    },
    state: { type: "string" },
    song: { type: "string" },
    mode: { type: "string" },
  },
  required: ["entries", "song", "state"],
  additionalProperties: false,
};

interface QueueView {
  /** gear: the entry's speed preset, 0 = follow the global speed. */
  entries: { name: string; meta: string; gear: number }[];
  state: string;
  song: string;
  mode: string;
}

const queueSchema: Schema<QueueView> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as QueueView }),
    jsonSchema: {
      input: () => queueJsonSchema,
      output: () => queueJsonSchema,
    },
  },
};

const statusJsonSchema = {
  type: "object",
  properties: {
    state: { type: "string" },
    song: { type: "string" },
    queueIndex: { type: "number" },
    queueTotal: { type: "number" },
    notesPlayed: { type: "number" },
    speed: { type: "number" },
    feedVersion: { type: ["string", "null"] },
    heartbeatAge: { type: ["number", "null"] },
    calibrated: { type: "boolean" },
    calText: { type: "string" },
    calFound: { type: ["number", "null"] },
    calMissing: { type: "array", items: { type: "number" } },
    log: { type: "array", items: { type: "string" } },
  },
  required: [
    "state",
    "song",
    "queueIndex",
    "queueTotal",
    "notesPlayed",
    "speed",
    "feedVersion",
    "heartbeatAge",
    "calibrated",
    "calText",
    "calFound",
    "calMissing",
    "log",
  ],
  additionalProperties: false,
};

interface StatusView {
  state: string;
  song: string;
  queueIndex: number;
  queueTotal: number;
  notesPlayed: number;
  speed: number;
  feedVersion: string | null;
  heartbeatAge: number | null;
  calibrated: boolean;
  calText: string;
  /**
   * Recognition completeness of the saved calibration (0.4.5):
   * how many of the 15 keys were truly measured when it was
   * saved, and which 1-based keys were not. calFound is null
   * when there is no usable calibration OR when the saved one
   * predates completeness records (unverified) — calMissing
   * then stays empty and the null is what carries the meaning.
   */
  calFound: number | null;
  calMissing: number[];
  log: string[];
}

const statusViewSchema: Schema<StatusView> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano",
    validate: (value) => ({ value: value as StatusView }),
    jsonSchema: {
      input: () => statusJsonSchema,
      output: () => statusJsonSchema,
    },
  },
};

// ---------------------------------------------------------------------------
// Small shared helpers.
// ---------------------------------------------------------------------------

const stamp = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
};

const freshStatus = (): PlayerStatus => ({
  state: "idle",
  song: "",
  queueIndex: 0,
  queueTotal: 0,
  notesPlayed: 0,
  speed: 1,
  lastCmd: "",
  heartbeat: Date.now(),
  log: [],
});

/** Append one line to the shared log inside the status file. */
const appendLog = async (line: string) => {
  // Logging must never break the caller — and never throw
  // itself: a damaged status file (C-H2) reads as an error now,
  // so fall back to a fresh status instead of propagating it.
  let status: PlayerStatus;
  try {
    status = (await readStatus()) ?? freshStatus();
  } catch {
    status = freshStatus();
  }
  status.log = [...status.log.slice(-7), line];
  try {
    await writeStatus(status);
  } catch {
    // Logging must never break the caller.
  }
};

/**
 * One in-process writer for command.json (1.0.4, C-M13): every
 * sendCommand chains onto the previous one, so the whole
 * read-modify-write (read seq, +1, write) runs as one
 * uninterrupted critical section. Two fast taps used to read
 * the same seq in the await gap and the later write silently
 * overwrote the earlier command; both callers still got a
 * success reply. A failed link in the chain never blocks the
 * next command (the chain always settles).
 */
let commandChain: Promise<unknown> = Promise.resolve();

const sendCommand = async (
  cmd:
    | "play"
    | "pause"
    | "resume"
    | "next"
    | "stop"
    | "reshuffle"
    | "reloadqueue"
    | "playindex"
    | "remode",
  index?: number,
) => {
  const task = commandChain.then(async () => {
    const previous = await readCommand();
    const seq = (previous?.seq ?? 0) + 1;
    await writeCommand({
      seq,
      cmd,
      at: Date.now(),
      ...(index !== undefined ? { index } : {}),
    });
    return seq;
  });
  commandChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
};

const fmtDuration = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const loadCalibration = async (
  width: number,
  height: number,
): Promise<Calibration> => {
  const saved = await readCalibration();
  if (saved && isPlausibleCalibration(saved, width, height)) {
    return saved;
  }
  const fallback = defaultCalibration(width, height);
  if (saved) {
    await writeCalibration(fallback);
  }
  return fallback;
};

// ---------------------------------------------------------------------------
// Sheet parsing (Sky Studio JSON, UTF-8 or UTF-16LE, plain only).
// ---------------------------------------------------------------------------

interface ParsedSong {
  name: string;
  /** Flat [timeMs, key, ...] pairs sorted by time. */
  notes: number[];
}

/** A leading BOM (U+FEFF) — a UTF-8 BOM, or a UTF-16LE BOM. */
const stripBom = (text: string): string =>
  text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

/**
 * Upper bound for a note's sheet time (1.0.4, C-L19/K1, shared
 * with the Go touch side): 600,000 ms (10 minutes), derived from
 * the shipped library's longest song (534,264 ms) — it covers
 * every real song and nothing a real song can contain. A larger
 * value used to sail through import and then sit silent in the
 * host queue for up to an hour; it is rejected at import now.
 */
const MAX_SHEET_TIME_MS = 600_000;

const parseSheetText = (text: string): ParsedSong[] | string => {
  // A leading BOM makes JSON.parse throw — strip it first (a file
  // saved with a BOM, or a BOM'd paste from the clipboard).
  const clean = stripBom(text);
  let data: unknown;
  try {
    data = JSON.parse(clean);
  } catch {
    return "内容不是能解析的 JSON";
  }
  const sheets = Array.isArray(data) ? data : [data];
  const out: ParsedSong[] = [];
  for (const raw of sheets) {
    const sheet = raw as {
      name?: string;
      isEncrypted?: boolean;
      songNotes?: { time?: number; key?: string }[];
    };
    if (sheet?.isEncrypted) {
      return "这是加密谱（isEncrypted），只收未加密的 Sky Studio JSON，请导出时不要加密";
    }
    if (!Array.isArray(sheet?.songNotes) || sheet.songNotes.length === 0) {
      return "JSON 里没有 songNotes，不是 Sky Studio 的乐谱";
    }
    const flat: [number, number][] = [];
    for (const note of sheet.songNotes) {
      const match = /^([12])Key(\d{1,2})$/.exec(String(note?.key ?? ""));
      const time = Number(note?.time);
      if (!match || !Number.isFinite(time) || time < 0) {
        return `有一条音符看不懂（key=${String(note?.key)}），整份谱没收`;
      }
      if (time > MAX_SHEET_TIME_MS) {
        return `有一条音符的时间超出 10 分钟（time=${String(note?.time)}），整份谱没收`;
      }
      const key = parseInt(match[2], 10);
      if (key > 14) {
        return `有一条音符超出 15 键（key=${String(note?.key)}），整份谱没收`;
      }
      flat.push([time, key]);
    }
    flat.sort((a, b) => a[0] - b[0]);
    const packed: number[] = [];
    for (const [t, k] of flat) {
      packed.push(t, k);
    }
    out.push({ name: String(sheet?.name ?? "（无名）"), notes: packed });
  }
  return out;
};

/** Decode base64 (the native side's file hand-off) into raw bytes. */
const base64ToBytes = (text: string): Uint8Array => {
  const binary = atob(text.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const decodeSheetBytes = (bytes: Uint8Array): string => {
  // Strip a UTF-8 BOM before the trial parse: without this a BOM'd
  // file fails JSON.parse here and falls through to the UTF-16LE
  // decode, which turns it into garbage ("内容不是能解析的 JSON").
  const utf8 = stripBom(new TextDecoder("utf-8").decode(bytes));
  try {
    JSON.parse(utf8);
    return utf8;
  } catch {
    return stripBom(new TextDecoder("utf-16le").decode(bytes));
  }
};

/** Persist freshly imported songs into my library; returns a summary. */
const importSongs = async (parsed: ParsedSong[]): Promise<string> => {
  const mine = await readMySongs();
  const added: string[] = [];
  // 1.0.4 (C-L20): a same-name import no longer overwrites the
  // whole existing entry. It lands as a distinct song with a
  // numbered name —《夜曲（2）》— so the old song stays playable
  // (queue entries point at it by id) and the new one is not
  // silently lost. To replace a song, delete the old one first
  // and then import; re-import-to-update is gone with the
  // overwrite.
  const taken = new Set(mine.map((s) => s.name));
  for (const song of parsed) {
    let name = song.name;
    let n = 2;
    while (taken.has(name)) {
      name = `${song.name}（${n}）`;
      n += 1;
    }
    taken.add(name);
    const entry: MySong = {
      id: `m${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      name,
      notes: song.notes,
    };
    mine.push(entry);
    added.push(`《${name}》${song.notes.length / 2} 音`);
  }
  await writeMySongs(mine);
  return added.join("、");
};

// ---------------------------------------------------------------------------
// The resident player service.
// ---------------------------------------------------------------------------

interface Group {
  /** Sheet time of this chord, ms. */
  t: number;
  keys: number[];
}

const groupNotes = (flat: number[]): Group[] => {
  const groups: Group[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const t = flat[i];
    const k = flat[i + 1];
    const last = groups[groups.length - 1];
    if (last && last.t === t) {
      if (!last.keys.includes(k)) {
        last.keys.push(k);
      }
    } else {
      groups.push({ t, keys: [k] });
    }
  }
  for (const group of groups) {
    group.keys.sort((a, b) => a - b);
  }
  return groups;
};

const runService = async (signal: AbortSignal): Promise<void> => {
  let status: PlayerStatus = (await readStatus()) ?? freshStatus();
  // Re-widen the state field: the startup reset below narrows the
  // property's flow type to "idle", which then makes every later
  // comparison against "paused" a type error. The status object is
  // mutated across the whole service loop, so keep it the full
  // PlayerStatus shape.
  status = status as PlayerStatus;
  status.state = "idle";
  status.song = "";
  status.queueIndex = 0;
  status.notesPlayed = 0;
  status.nextIndex = 0;
  let lastSeq = (await readCommand())?.seq ?? 0;

  let cal: Calibration | null = null;
  let queue: QueueEntry[] = [];
  let queuePos = 0;
  // Play mode as the service tracks it (0.4.7): in shuffle mode
  // the next song comes from `bag`, a shuffled order of queue
  // indices dealt in memory. The queue file is alphabetical and
  // is never reordered for playback. Starts as shuffle (1.0.4(2):
  // the default); re-read from storage on play/next.
  let playMode: QueueMode = "shuffle";
  let bag: number[] = [];
  let bagPos = 0;
  let groups: Group[] = [];
  let groupIdx = 0;
  let songStartAt = 0;
  let pausedSongPosMs = 0;

  let lastPersistAt = 0;
  const persist = async () => {
    status.heartbeat = Date.now();
    lastPersistAt = Date.now();
    try {
      await writeStatus(status);
    } catch {
      // A failed write must never kill the service loop.
    }
  };
  // Playback-time status write, throttled: the page tolerates a
  // couple of seconds of staleness, the timeline does not tolerate
  // a disk write parked between two note groups.
  const persistSoon = async () => {
    if (Date.now() - lastPersistAt >= PERSIST_MIN_MS) {
      await persist();
    }
  };
  await persist();

  const shuffledIndices = (length: number): number[] => {
    const order = Array.from({ length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  };

  // The 1-based position of the song that plays after the
  // current one (0 = none, or the shuffle bag is exhausted and
  // the next deal has not happened yet).
  const peekNextIndex = (): number => {
    if (playMode === "shuffle") {
      return bagPos + 1 < bag.length ? bag[bagPos + 1] + 1 : 0;
    }
    return queuePos + 1 < queue.length ? queuePos + 2 : 0;
  };

  // Reference entries (bid/mid, no notes) resolve to inline
  // notes once, here, so startSong only ever sees notes.
  // A queue file with a malformed entry (notes missing instead
  // of an array, C-H1) resolves through its reference instead
  // of throwing on `.length` and killing the play command.
  const resolveQueueRefs = async (entries: QueueEntry[]) => {
    for (const entry of entries) {
      if (!Array.isArray(entry.notes)) {
        entry.notes = [];
      }
      if (entry.notes.length === 0 && entry.bid !== undefined) {
        entry.notes = await readBuiltinNotes(entry.bid);
      } else if (entry.notes.length === 0 && entry.mid) {
        const mine = await readMySongs();
        entry.notes = mine.find((m) => m.id === entry.mid)?.notes ?? [];
      }
    }
  };

  const startSong = async (index: number): Promise<boolean> => {
    const entry = queue[index];
    if (!entry) {
      return false;
    }
    groups = groupNotes(entry.notes);
    // 1.0.4 (C-M11): a song with no notes never becomes
    // "playing" — it used to sit there forever, silent, because
    // the tail check requires dispatches.length > 0. Skip it
    // (the caller walks on to the next song) and say so in the
    // log instead of "开始播放". This check runs BEFORE any
    // mutation below: refusing an empty song must not abort the
    // song currently playing, move queuePos, or change the
    // speed — a mid-playback tap on an empty song leaves the
    // current song playing untouched.
    if (groups.length === 0) {
      await appendLog(
        `${stamp()} 《${entry.name}》没有音符，跳过不弹`,
      );
      return false;
    }
    // 1.0.4 (C-M16): a new song cancels the previous song's
    // submitted calls — the old controller is aborted here, so
    // no old dispatch can sound over the new song's opening.
    songAbort.abort();
    songAbort = new AbortController();
    // The host queue drains with the old song: a stale drain
    // moment would otherwise hold the new song's first calls
    // back (finishToIdle resets it the same way on stop).
    hostFreeAt = 0;
    queuePos = index;
    const settings = await readSettings();
    // A per-song gear (0.4.5) overrides the global speed for
    // this song only; no gear means the global speed rules.
    status.speed = gearOf(entry) ?? settings.speed;
    groupIdx = 0;
    dispatches = buildDispatches(groups);
    dispatchIdx = 0;
    status.song = entry.name;
    status.queueIndex = index + 1;
    status.queueTotal = queue.length;
    status.notesPlayed = 0;
    status.nextIndex = peekNextIndex();
    songStartAt = Date.now() + 400;
    status.state = "playing";
    return true;
  };

  // Move to the next song per the current mode; false when the
  // queue is done. In shuffle mode the bag decides; an exhausted
  // bag is re-dealt on the spot, never repeating the song that
  // just ended when the queue has more than one song.
  const advance = async (): Promise<boolean> => {
    if (playMode === "shuffle") {
      if (bagPos + 1 >= bag.length) {
        if (queue.length <= 1) {
          return false;
        }
        bag = shuffledIndices(queue.length);
        if (bag[0] === queuePos && bag.length > 1) {
          [bag[0], bag[1]] = [bag[1], bag[0]];
        }
        bagPos = -1;
      }
      bagPos += 1;
      return startSong(bag[bagPos]);
    }
    if (queuePos + 1 >= queue.length) {
      return false;
    }
    return startSong(queuePos + 1);
  };

  /**
   * Start the first playable song at or after `first` (1.0.4,
   * C-M11): startSong refuses 0-note songs, so walk forward
   * with advance() instead of stranding playback on an empty
   * song. Bounded by the queue length — a queue of nothing but
   * empty songs ends after one pass, it never re-deals forever.
   */
  const startNextPlayable = async (first: number): Promise<boolean> => {
    if (await startSong(first)) {
      return true;
    }
    for (let n = 0; n < queue.length; n++) {
      if (await advance()) {
        return true;
      }
    }
    return false;
  };

  const finishToIdle = async () => {
    // 1.0.4 (C-M16): stopping cancels the submitted calls and
    // clears the pipeline state — an old dispatch must not
    // sound after the stop, and a stale hostFreeAt must not
    // hold the next song's first calls back.
    songAbort.abort();
    songAbort = new AbortController();
    hostFreeAt = 0;
    dispatches = [];
    dispatchIdx = 0;
    status.state = "idle";
    status.song = "";
    status.queueIndex = 0;
    status.notesPlayed = 0;
    status.nextIndex = 0;
    bag = [];
    bagPos = 0;
    await persist();
  };

  // -----------------------------------------------------------------
  // Dispatch engine (0.2.5). See the file header for the design and
  // the measured worst-sheet numbers. A unit is {t, key, dur}
  // (sheet ms, press length in sheet ms); a dispatch is one host
  // call whose `lanes` carry disjoint keys, each lane holding one
  // key's press spans as [startOffset, dur] in wall ms relative to
  // the dispatch time.
  // -----------------------------------------------------------------
  interface Unit {
    t: number;
    key: number;
    dur: number;
  }
  interface Lane {
    key: number;
    spans: [number, number][];
  }
  interface Dispatch {
    /** Sheet time of the call's anchor. */
    t: number;
    lanes: Lane[];
    /** Longest lane end offset (wall ms) - the call's play length. */
    span: number;
    /** Sheet notes this dispatch accounts for. */
    notes: number;
  }

  const buildUnits = (songGroups: Group[]): Unit[] => {
    const units: Unit[] = [];
    const lastEnd = new Map<number, number>();
    for (const group of songGroups) {
      for (const key of group.keys) {
        let t = group.t;
        const prevEnd = lastEnd.get(key);
        let dur = PRESS_LEN_MS;
        if (prevEnd !== undefined && t < prevEnd) {
          if (prevEnd - t < MIN_SPLIT_MS) {
            // Overlapping same-key press: extend the current press
            // instead of restriking - the game merges these anyway.
            const prev = [...units]
              .reverse()
              .find((u) => u.key === key && u.t + u.dur === prevEnd);
            if (prev) {
              prev.dur += PRESS_LEN_MS;
              lastEnd.set(key, prev.t + prev.dur);
            }
            continue;
          }
          t = prevEnd;
        }
        units.push({ t, key, dur });
        lastEnd.set(key, t + dur);
      }
    }
    return units;
  };

  const buildDispatches = (songGroups: Group[]): Dispatch[] => {
    const speed = status.speed;
    const units = buildUnits(songGroups);
    const out: Dispatch[] = [];
    let current: Dispatch | null = null;
    let laneFree: number[] = [];
    const flush = () => {
      if (current) {
        out.push(current);
        current = null;
        laneFree = [];
      }
    };
    for (const unit of units) {
      const unitEnd = unit.t + unit.dur;
      if (current) {
        const startsInSpan = unit.t - current.t <= MERGE_SPAN_MS * speed;
        const endsInCap = unitEnd - current.t <= MAX_SPAN_MS * speed;
        if (startsInSpan && endsInCap) {
          let li = -1;
          for (let i = 0; i < current.lanes.length; i++) {
            if (current.lanes[i].key === unit.key && laneFree[i] <= unit.t) {
              li = i;
              break;
            }
          }
          if (li < 0 && current.lanes.length < 2) {
            current.lanes.push({ key: unit.key, spans: [] });
            laneFree.push(0);
            li = current.lanes.length - 1;
          }
          if (li >= 0) {
            const off = Math.round((unit.t - current.t) / speed);
            const durW = Math.max(20, Math.round(unit.dur / speed));
            current.lanes[li].spans.push([off, durW]);
            current.span = Math.max(current.span, off + durW);
            laneFree[li] = unitEnd;
            current.notes += 1;
            continue;
          }
        }
        flush();
      }
      const durW = Math.max(20, Math.round(unit.dur / speed));
      current = {
        t: unit.t,
        lanes: [{ key: unit.key, spans: [[0, durW]] }],
        span: durW,
        notes: 1,
      };
      laneFree = [unitEnd];
    }
    flush();
    return out;
  };

  let dispatches: Dispatch[] = [];
  let dispatchIdx = 0;
  /**
   * Per-song cancellation (1.0.4, C-M16): submitDispatch hands
   * its host calls this signal, so starting a new song or
   * stopping aborts the previous song's in-flight calls. The
   * service's own signal still aborts everything on shutdown —
   * submitDispatch combines the two. Declared here (not beside
   * lastCmdReadAt / lastBannerCheckAt): the patch script
   * (scripts/engine/patch-sky-piano.py) anchors on those three
   * lines being consecutive, and anything between them breaks
   * its banner-check edit.
   */
  let songAbort = new AbortController();

  // Send one dispatch. A single press goes out as a tap; anything
  // else is one touch() with one finger per lane. Every finger's
  // samples sit on its own key the whole call (positions never
  // change mid-call), so the host's 20 ms frames can only report
  // that key down or - between the lane's spans, once its track
  // ends - up. Wait: a track must span the whole call (all fingers
  // share the call's final T), so a lane with two presses holds
  // through the gap between them: the two presses read as one
  // longer press. Planning accepts that trade only inside
  // MERGE_SPAN_MS, where the pair is a flam/echo figure; distinct
  // articulations beyond that ride separate calls.
  // -----------------------------------------------------------------
  // Submission pipeline (0.2.6). The 0.2.5 loop awaited every call,
  // so each call's real start was gated by the previous call's full
  // round trip (host preamble + play length + a command-file read):
  // in dense passages the starts random-walked away from the sheet
  // by tens of ms - the residual stutter Grace still heard. The
  // host side supports better: play() paces its 20 ms frames on an
  // absolute clock once a call starts, and input calls queue in
  // submission order behind a per-connection grant. So calls are
  // now SUBMITTED, not awaited: the scheduler predicts each call's
  // start as max(now + preambleEstimate, hostFreeAt), submits just
  // early enough for that prediction to land on the due time, and
  // tracks hostFreeAt as the queue's drain moment. The preamble
  // estimate is learned online from round trips of calls that did
  // not have to queue. If a predicted start still slips past
  // SAG_MS (the passage is denser than the queue can drain), the
  // song anchor shifts forward by the slip: the song breathes
  // slower for a moment instead of jittering note by note.
  // Offline simulation of this scheduler against the shipped
  // library's worst sheets (BOCA / Fire / Senbonzakura / Bee),
  // across host preambles of 20/35/60 ms, put the mean rhythm
  // error at 5-7 ms with p95 under 20 ms, versus 34-157 ms mean
  // for the awaited model. The planner above is unchanged from
  // 0.2.5, so articulation is identical; only delivery moves.
  // -----------------------------------------------------------------
  let hostFreeAt = 0;
  let preEst = PREAMBLE_INIT_MS;
  let lastCmdReadAt = 0;

  // --- Spec item 26: notification watch --------------------------------
  // While playing, a low-frequency check (every ~3 s) reads the
  // foreground app and the SpringBoard accessibility tree. Leaving
  // Sky, or a notification banner sitting in the top zone, freezes
  // playback exactly like a manual pause; nothing ever auto-resumes
  // unless the auto-swipe setting is on AND a banner was positively
  // identified (a full-screen call UI never counts as a banner).
  let lastBannerCheckAt = 0;
  let bannerStrikes = 0;

  const freezePlayback = () => {
    pausedSongPosMs =
      dispatchIdx < dispatches.length
        ? dispatches[dispatchIdx].t
        : dispatches.length > 0
          ? dispatches[dispatches.length - 1].t
          : 0;
    status.state = "paused";
  };

  const bannerPresent = async (): Promise<boolean> => {
    try {
      const snap = await accessibility.snapshot({
        scope: "springBoard",
        signal,
      });
      let found = false;
      const visit = (el: accessibility.AccessibilityElement) => {
        if (found) {
          return;
        }
        const label = el.label ?? "";
        if (
          el.frame &&
          el.frame[1] < 130 &&
          (label.includes("通知") ||
            label.toLowerCase().includes("notification"))
        ) {
          found = true;
          return;
        }
        for (const child of el.children) {
          visit(child);
        }
      };
      visit(snap.root);
      return found;
    } catch {
      return false;
    }
  };

  // How long a dispatch occupies the host input queue: a tap is a
  // bare set + 1 ms + lift; a touch plays whole 20 ms frames until
  // its span elapses.
  const playDurOf = (dispatch: Dispatch): number => {
    const presses = dispatch.lanes.reduce(
      (sum, lane) => sum + lane.spans.length,
      0,
    );
    if (dispatch.lanes.length === 1 && presses === 1) {
      return 6;
    }
    return (Math.floor(dispatch.span / 20) + 1) * 20;
  };

  // Fire one dispatch without awaiting it. queueFree says whether
  // the call was predicted to start without queueing; its round
  // trip then exposes the host preamble, which refines preEst.
  const submitDispatch = (dispatch: Dispatch, queueFree: boolean) => {
    const activeCal = cal;
    if (!activeCal || dispatch.lanes.length === 0) {
      return;
    }
    // 1.0.4 (C-M16): the call dies with the song — a new song
    // or a stop aborts the song signal, a service shutdown
    // aborts the service signal; either one ends the call.
    const callSignal = AbortSignal.any([signal, songAbort.signal]);
    const sentAt = Date.now();
    const dur = playDurOf(dispatch);
    const done = (async () => {
      const totalPresses = dispatch.lanes.reduce(
        (sum, lane) => sum + lane.spans.length,
        0,
      );
      if (dispatch.lanes.length === 1 && totalPresses === 1) {
        await input.tap(keyPoint(activeCal, dispatch.lanes[0].key), {
          signal: callSignal,
        });
        return;
      }
      const fingers = dispatch.lanes.map((lane) => {
        const [x, y] = keyPoint(activeCal, lane.key);
        const samples: [number, number, number][] = lane.spans.map(
          ([off]) => [x, y, off] as [number, number, number],
        );
        if (samples[samples.length - 1][2] < dispatch.span) {
          samples.push([x, y, dispatch.span]);
        }
        return samples;
      });
      await input.touch(fingers, { signal: callSignal });
    })();
    done
      .then(() => {
        if (queueFree) {
          const sample = Date.now() - sentAt - dur;
          if (sample >= 0 && sample < 400) {
            preEst = Math.min(preEst, Math.max(8, sample + 8));
          }
        }
      })
      .catch(() => undefined);
  };

  /**
   * Walk forward past 0-note songs (1.0.4, C-M11): advance()
   * alone stops at the first empty song and reports the queue
   * as finished. Bounded by the queue length, so a queue of
   * nothing but empty songs ends after one pass.
   */
  const advanceToPlayable = async (): Promise<boolean> => {
    for (let n = 0; n < queue.length; n++) {
      if (await advance()) {
        return true;
      }
    }
    return false;
  };

  /**
   * Checkpoint (1.0.4, C-L22): the play branches below await
   * device.info / loadCalibration / ensureSkyForeground — up to
   * two launch waits when the game is cold — while the loop is
   * parked inside them and stop/pause cannot be read. After
   * each such await the branch asks whether a newer command
   * arrived meanwhile; if one did, the branch skips starting
   * the song and the loop picks that command up on the next
   * pass instead of playing a song the user already stopped.
   * The check never bypasses ensureSkyForeground — it runs
   * after it returns, and a superseded branch still leaves the
   * game in front.
   */
  const commandSuperseded = async (seenSeq: number): Promise<boolean> => {
    const latest = await readCommand().catch(() => null);
    return latest !== null && latest.seq !== seenSeq;
  };

  while (!signal.aborted) {
    try {
      // While playing, re-reading the command file on every
      // scheduler pass would park file IO between note submissions;
      // commands (pause/next/stop) tolerate a 40 ms cadence.
      const nowTop = Date.now();
      const throttled =
        status.state === "playing" &&
        nowTop - lastCmdReadAt < CMD_POLL_PLAYING_MS;
      const command = throttled ? null : await readCommand();
      if (!throttled) {
        lastCmdReadAt = nowTop;
      }
      if (command && command.seq !== lastSeq) {
        lastSeq = command.seq;
        status.lastCmd = `${command.cmd}#${command.seq}`;
        if (command.cmd === "play" && status.state === "idle") {
          queue = await readQueue();
          // Shuffle queues store references, not notes: resolve
          // them here, once, so startSong and the engine below
          // only ever see inline notes.
          await resolveQueueRefs(queue);
          playMode = await readQueueMode();
          bag = playMode === "shuffle" ? shuffledIndices(queue.length) : [];
          bagPos = 0;
          bannerStrikes = 0;
          const playSettings = await readSettings();
          if (!playSettings.dndReminded) {
            await writeSettings({ ...playSettings, dndReminded: true });
            await appendLog(
              `${stamp()} 提醒（只提醒这一次）：弹琴前先开专注模式/勿扰，免得通知横幅挡住琴键、点错跳出游戏`,
            );
          }
          if (queue.length === 0) {
            await appendLog(`${stamp()} 开始播放：队列是空的`);
          } else {
            const size = landscapeSize(await device.info({ signal }));
            cal = await loadCalibration(size.width, size.height);
            await ensureSkyForeground(signal);
            const first = playMode === "shuffle" && bag.length > 0 ? bag[0] : 0;
            // 1.0.4 (C-L22): a stop/next that arrived during the
            // awaits above wins — do not start a song the user
            // already stopped. The loop reads it next pass.
            if (await commandSuperseded(command.seq)) {
              await appendLog(
                `${stamp()} 开始播放前收到新命令，这次不播（等新命令处理）`,
              );
            } else if (await startNextPlayable(first)) {
              await appendLog(
                `${stamp()} 开始播放：《${status.song}》（第 ${status.queueIndex}/${queue.length} 首，${status.speed}×）`,
              );
            } else {
              await appendLog(`${stamp()} 队列里没有能弹的歌（全是空谱）`);
            }
          }
        } else if (command.cmd === "pause" && status.state === "playing") {
          // Freeze at the first UNSUBMITTED dispatch; calls already
          // in the host queue (at most PIPELINE_AHEAD_MS of music)
          // still sound, then silence. The position stays exact:
          // resume re-anchors from this dispatch.
          freezePlayback();
        } else if (
          command.cmd === "resume" &&
          (status.state as string) === "paused"
        ) {
          // 1.0.3(3): resume re-starts note submission, so it
          // gets the same front check — a pause is exactly when
          // the game can lose the front to another app. The
          // re-anchor below is computed after this returns, so
          // the +300 ms head start is not eaten by the check.
          await ensureSkyForeground(signal);
          // 1.0.4 (C-L22): a stop that arrived during the check
          // wins — stay paused and let the loop handle it.
          if (await commandSuperseded(command.seq)) {
            await appendLog(
              `${stamp()} 继续播放前收到新命令，这次不继续（等新命令处理）`,
            );
          } else {
            songStartAt = Date.now() + 300 - pausedSongPosMs / status.speed;
            status.state = "playing";
          }
        } else if (command.cmd === "next") {
          if (
            status.state === "playing" ||
            (status.state as string) === "paused"
          ) {
            // 1.0.3(3): mid-playback next had no front check —
            // the next song's touches went out even when another
            // app was in front. Bring the game forward first.
            await ensureSkyForeground(signal);
            // 1.0.4 (C-L22): a newer command (e.g. stop) that
            // arrived during the check wins — do not advance.
            if (await commandSuperseded(command.seq)) {
              await appendLog(
                `${stamp()} 下一首前收到新命令，这次不切（等新命令处理）`,
              );
            } else if (await advanceToPlayable()) {
              await appendLog(
                `${stamp()} 下一首：《${status.song}》（第 ${status.queueIndex}/${queue.length} 首）`,
              );
            } else {
              await appendLog(`${stamp()} 已是队列最后一首`);
              await finishToIdle();
            }
          } else if (status.state === "idle") {
            // Manual switch after a song ended (Grace,
            // 2026-12-10): the tail check stops at idle instead
            // of auto-advancing, and 下一首 continues from the
            // finished song — finishToIdle keeps queuePos, and
            // advance() in shuffle mode re-deals the bag itself.
            // 1.0.4 (C-M14): the disk queue is ALWAYS re-read
            // here, like play/playindex do — the old code only
            // re-read when the in-memory queue was empty, so a
            // queue cleared or edited on disk after the song
            // ended still played its stale in-memory songs.
            // queuePos is re-anchored onto the finished song's
            // identity (C-L21's sameQueueEntry): if that song is
            // gone from disk, anchor is -1 and advance() starts
            // from the top of the new queue instead of playing
            // a deleted song or skipping one by index shift.
            const finishedEntry = queue[queuePos];
            queue = await readQueue();
            await resolveQueueRefs(queue);
            playMode = await readQueueMode();
            const anchor = finishedEntry
              ? queue.findIndex((entry) => sameQueueEntry(entry, finishedEntry))
              : -1;
            if (playMode === "shuffle") {
              bag = shuffledIndices(queue.length);
              bagPos = anchor >= 0 ? bag.indexOf(anchor) : -1;
            } else {
              bag = [];
              bagPos = 0;
            }
            queuePos = anchor;
            if (queue.length === 0) {
              await appendLog(`${stamp()} 播放列表是空的`);
            } else {
              const size = landscapeSize(await device.info({ signal }));
              cal = await loadCalibration(size.width, size.height);
              await ensureSkyForeground(signal);
              // 1.0.4 (C-L22): checkpoint after the awaits.
              if (await commandSuperseded(command.seq)) {
                await appendLog(
                  `${stamp()} 下一首前收到新命令，这次不切（等新命令处理）`,
                );
              } else if (await advanceToPlayable()) {
                await appendLog(
                  `${stamp()} 下一首：《${status.song}》（第 ${status.queueIndex}/${queue.length} 首）`,
                );
              } else {
                await appendLog(`${stamp()} 已是队列最后一首`);
              }
            }
          }
        } else if (command.cmd === "playindex") {
          // Tap-to-play (0.4.7): the tapped entry becomes the
          // current song now. From idle this is a full play start
          // aimed at the tapped entry; mid-playback it just
          // re-aims. In shuffle mode the bag re-deals around the
          // tapped song so it plays first and the rest follow
          // randomly.
          const target = command.index ?? -1;
          if (status.state === "idle") {
            queue = await readQueue();
            await resolveQueueRefs(queue);
            bannerStrikes = 0;
            if (target >= 0 && target < queue.length) {
              playMode = await readQueueMode();
              if (playMode === "shuffle") {
                bag = [
                  target,
                  ...shuffledIndices(queue.length).filter((i) => i !== target),
                ];
                bagPos = 0;
              } else {
                bag = [];
                bagPos = 0;
              }
              const playSettings = await readSettings();
              if (!playSettings.dndReminded) {
                await writeSettings({ ...playSettings, dndReminded: true });
                await appendLog(
                  `${stamp()} 提醒（只提醒这一次）：弹琴前先开专注模式/勿扰，免得通知横幅挡住琴键、点错跳出游戏`,
                );
              }
              const size = landscapeSize(await device.info({ signal }));
              cal = await loadCalibration(size.width, size.height);
              await ensureSkyForeground(signal);
              // 1.0.4 (C-L22): checkpoint after the awaits.
              if (await commandSuperseded(command.seq)) {
                await appendLog(
                  `${stamp()} 点播前收到新命令，这次不播（等新命令处理）`,
                );
              } else if (await startSong(target)) {
                await appendLog(
                  `${stamp()} 点播：《${status.song}》（第 ${target + 1}/${queue.length} 首，${status.speed}×）`,
                );
              }
            }
          } else if (target >= 0 && target < queue.length) {
            if (playMode === "shuffle") {
              bag = [
                target,
                ...shuffledIndices(queue.length).filter((i) => i !== target),
              ];
              bagPos = 0;
            }
            // 1.0.3(3): mid-playback tap-to-play had no front
            // check either — same shape as the next gap above.
            await ensureSkyForeground(signal);
            // 1.0.4 (C-L22): checkpoint after the check.
            if (await commandSuperseded(command.seq)) {
              await appendLog(
                `${stamp()} 点播前收到新命令，这次不播（等新命令处理）`,
              );
            } else if (await startSong(target)) {
              await appendLog(
                `${stamp()} 点播：《${status.song}》（第 ${target + 1}/${queue.length} 首）`,
              );
            }
          }
        } else if (command.cmd === "stop") {
          if (status.state !== "idle") {
            await appendLog(`${stamp()} 已停止《${status.song}》`);
          }
          await finishToIdle();
        } else if (command.cmd === "remode" || command.cmd === "reshuffle") {
          // Mode switch (0.4.7 semantics): the queue file keeps
          // its alphabetical order either way; the service only
          // re-aims how it picks the next song. ("reshuffle" is
          // the pre-0.4.7 name for this command and lands here
          // too.) Mid-playback, a switch to shuffle anchors the
          // bag at the current song; a switch back drops the bag.
          playMode = await readQueueMode();
          if (
            (status.state === "playing" ||
              (status.state as string) === "paused") &&
            playMode === "shuffle"
          ) {
            bag = [
              queuePos,
              ...shuffledIndices(queue.length).filter((i) => i !== queuePos),
            ];
            bagPos = 0;
          } else {
            bag = [];
            bagPos = 0;
          }
          status.nextIndex = peekNextIndex();
          await appendLog(
            playMode === "shuffle"
              ? `${stamp()} 随机模式：列表顺序不变，接下来随机挑`
              : `${stamp()} 顺序模式：按列表顺序播放`,
          );
        } else if (command.cmd === "reloadqueue") {
          // Per-song gear edit (0.4.5): merge only the gear
          // fields from the on-disk queue into the in-memory
          // one. 1.0.4 (C-L21): matched by identity
          // (sameQueueEntry), not by index — the old index
          // merge put a gear on the wrong song whenever a song
          // had been deleted and another added (same length,
          // shifted positions). Order, notes and queuePos stay
          // untouched, and the current song keeps the speed it
          // started with. A disk entry with no gear clears the
          // in-memory gear back to "follow the global speed".
          const disk = await readQueue();
          for (const diskEntry of disk) {
            const target = queue.find((entry) =>
              sameQueueEntry(entry, diskEntry),
            );
            if (target) {
              if (diskEntry.gear === undefined) {
                delete target.gear;
              } else {
                target.gear = diskEntry.gear;
              }
            }
          }
        } else {
          // 1.0.4 (C-M12/K2): a command that matches no branch
          // for the current state used to vanish silently while
          // its sender had already been told "已发送". Log the
          // drop — every command now either executes or leaves
          // a line saying why it did not.
          await appendLog(
            `${stamp()} 「${command.cmd}」当前是${status.state}态，没执行（#${command.seq}）`,
          );
        }
        await persist();
      }

      // Notification watch (spec item 26): runs before the feed
      // block so a freeze takes effect in the same iteration.
      if (
        status.state === "playing" &&
        Date.now() - lastBannerCheckAt > 3000
      ) {
        lastBannerCheckAt = Date.now();
        try {
          const fg = (await device.foregroundApplication.get({ signal })) ?? "";
          // 1.0.4 (C-M15/K5): the same exact-equality standard
          // as ensureSkyForeground (1.0.3(3)) — the foreground
          // bundle id must EQUAL the installed Sky bundle id.
          // The old test (`fg` non-empty and no "sky"
          // substring) froze nothing when the foreground could
          // not be read (fg === "") and treated Bluesky (whose
          // bundle id contains "sky") as the game. An unreadable
          // foreground now counts as "not in the game" and
          // freezes, and so does any app that merely contains
          // "sky" in its id. findSkyBundleId never throws (it
          // returns null), so a null here also freezes.
          const skyId = await findSkyBundleId(signal);
          const away = skyId === null || fg !== skyId;
          const banner = away ? false : await bannerPresent();
          if (away || banner) {
            freezePlayback();
            const watchSettings = await readSettings();
            if (
              banner &&
              watchSettings.autoSwipeBanner &&
              bannerStrikes < 3
            ) {
              bannerStrikes += 1;
              const size = landscapeSize(await device.info({ signal }));
              await input
                .swipe([size.width / 2, 44], [size.width / 2, 6], {
                  durationMs: 180,
                  signal,
                })
                .catch(() => undefined);
              await sleep(600, { signal }).catch(() => undefined);
              if (!(await bannerPresent())) {
                songStartAt =
                  Date.now() + 300 - pausedSongPosMs / status.speed;
                status.state = "playing";
                await appendLog(
                  `${stamp()} 通知横幅已滑掉，继续播放《${status.song}》`,
                );
              } else {
                await appendLog(
                  `${stamp()} 通知横幅还在，已暂停《${status.song}》——手动处理后来本页点继续`,
                );
              }
            } else {
              await appendLog(
                away
                  ? `${stamp()} 已离开光遇（前台是 ${fg || "查不到前台"}），已暂停《${status.song}》——回游戏后来本页点继续`
                  : `${stamp()} 检测到通知横幅，已暂停《${status.song}》——处理掉后来本页点继续`,
              );
            }
            await persist();
          }
        } catch {
          // A failed check must never disturb playback.
        }
      }

      if (status.state === "playing" && cal) {
        // Feed the host queue: submit every dispatch whose
        // predicted start (later of now + preamble estimate and
        // the queue's drain moment) has come into the submit
        // window. Submissions never await, so neither the host
        // preamble nor a status write can slip the timeline.
        let submittedAny = false;
        while (dispatchIdx < dispatches.length) {
          const d = dispatches[dispatchIdx];
          const due = songStartAt + d.t / status.speed;
          const now = Date.now();
          const submitAt = due - preEst - SUBMIT_MARGIN_MS;
          const queueBusy =
            hostFreeAt >= due - preEst && due - now <= PIPELINE_AHEAD_MS;
          if (now < submitAt && !queueBusy) {
            break;
          }
          const queueFree = hostFreeAt <= now + preEst;
          submitDispatch(d, queueFree);
          let start = Math.max(now + preEst, hostFreeAt);
          if (start - due > SAG_MS) {
            // The queue cannot drain this passage at tempo: shift
            // the whole song by the slip instead of letting every
            // following note jitter late by a different amount.
            songStartAt += start - due;
            start = due + (start - due);
          }
          hostFreeAt = start + playDurOf(d);
          dispatchIdx += 1;
          status.notesPlayed += d.notes;
          submittedAny = true;
        }
        if (submittedAny) {
          await persistSoon();
        }
        if (dispatchIdx >= dispatches.length && dispatches.length > 0) {
          // Song finished once the queue has drained past the tail.
          // No auto-advance (Grace, 2026-12-10): playback stops
          // here and waits — the user switches to the next song
          // manually with 下一首, which works from idle now.
          const last = dispatches[dispatches.length - 1];
          const tailEnds = Math.max(
            hostFreeAt + 40,
            songStartAt + (last.t + TAP_HOLD_MS) / status.speed + 80,
          );
          if (Date.now() >= tailEnds) {
            await appendLog(`${stamp()} 队列播放完毕`);
            await finishToIdle();
            await persist();
          }
        }
      }
    } catch (error) {
      // 1.0.4 (C-H1/K2): the old empty catch swallowed every
      // failure in the loop — a damaged queue file made the play
      // command vanish with no playback, no dialog and no log
      // line, and only hand-editing the file recovered it. The
      // loop still never dies on an error, but the error is now
      // written to the shared log with the command it hit, so a
      // failed command is visible and retryable instead of
      // silently lost. (The seq was already consumed when the
      // command was read, so a failed command is consumed-but-
      // reported, never silently dropped; a fixable cause such
      // as a malformed queue entry is handled where it arises
      // — resolveQueueRefs no longer throws on it.)
      try {
        await appendLog(
          `${stamp()} 服务循环出错：${String(error)}（命令 ${status.lastCmd || "无"}，状态 ${status.state}）`,
        );
      } catch {
        // Even the log write failed; the loop still continues.
      }
    }
    // Adaptive wait: coarse poll while idle; a fine wait once the
    // next submission moment is close, so submissions land on their
    // predicted start instead of on the next coarse tick.
    let waitMs = POLL_MS;
    if (status.state === "playing") {
      if (dispatchIdx < dispatches.length) {
        const submitAt =
          songStartAt +
          dispatches[dispatchIdx].t / status.speed -
          preEst -
          SUBMIT_MARGIN_MS;
        const untilSubmit = submitAt - Date.now();
        if (untilSubmit <= FINE_WINDOW_MS) {
          waitMs = Math.max(1, Math.min(FINE_TICK_MS, untilSubmit));
        } else {
          waitMs = Math.min(POLL_MS, untilSubmit);
        }
      } else if (dispatches.length > 0) {
        waitMs = FINE_TICK_MS;
      }
    }
    await sleep(waitMs, { signal }).catch(() => undefined);
    if (Date.now() - status.heartbeat > 5000) {
      await persist();
    }
  }
};

// ---------------------------------------------------------------------------
// Update checks: Grace's fixed source order (see ghSources above).
// ---------------------------------------------------------------------------

const remoteFeedVersion = async (
  signal: AbortSignal,
): Promise<string | null> => {
  const http = new Client();
  for (const url of FEED_SOURCES) {
    try {
      const response = await http.fetch(url, { signal });
      if (!response.ok) {
        continue;
      }
      const feed = (await response.json()) as {
        swiplets?: { id?: string; version?: string }[];
      };
      const entry = (feed.swiplets ?? []).find((s) => s.id === "sky-piano");
      if (entry?.version) {
        return entry.version;
      }
    } catch {
      // Try the next source.
    }
  }
  return null;
};

const newerThan = (remote: string, local: string): boolean => {
  const parse = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
  const r = parse(remote);
  const l = parse(local);
  for (let i = 0; i < Math.max(r.length, l.length); i++) {
    if ((r[i] ?? 0) !== (l[i] ?? 0)) {
      return (r[i] ?? 0) > (l[i] ?? 0);
    }
  }
  return false;
};

// ---------------------------------------------------------------------------
// Actions.
// ---------------------------------------------------------------------------

/**
 * Which states a control command may run in (1.0.4, C-M12):
 * play only from idle, pause only while playing, resume only
 * while paused; next and stop are valid in any state. A command
 * sent in the wrong state used to be silently dropped by the
 * service while this action still replied "已发送" — the exact
 * "failed but reported as success" shape behind the no-error
 * next-song failure. Wrong-state calls are now refused here,
 * before sendCommand, with the real state in the reply; the
 * service also logs any drop that still slips through a race
 * (see the trailing else in the command dispatch).
 */
const CONTROL_STATES: Record<string, readonly string[]> = {
  play: ["idle"],
  pause: ["playing"],
  resume: ["paused"],
  next: ["idle", "playing", "paused"],
  stop: ["idle", "playing", "paused"],
};

const STATE_TEXT: Record<string, string> = {
  idle: "待机",
  playing: "播放中",
  paused: "已暂停",
};

const control = (
  cmd: "play" | "pause" | "resume" | "next" | "stop",
  title: string,
  expose: boolean,
) =>
  defineAction({
    title,
    ...(expose ? { expose: ["shortcuts"] as const } : {}),
    output: report,
    run: async (_input, { caller }) => {
      const current = await readStatus();
      const state = current?.state ?? "idle";
      if (!CONTROL_STATES[cmd].includes(state)) {
        const line = `当前是${STATE_TEXT[state] ?? state}态，「${cmd}」没发（${cmd === "play" ? "待机时才能开始播放" : cmd === "pause" ? "播放中才能暂停" : "已暂停时才能继续"}）`;
        await appendLog(`${stamp()} 收到「${cmd}」（来自 ${caller}）但${line}`);
        return line;
      }
      const seq = await sendCommand(cmd);
      await appendLog(`${stamp()} 收到「${cmd}」（来自 ${caller}，#${seq}）`);
      return `已发送 ${cmd}（#${seq}，来自 ${caller}）`;
    },
  });

const queueViewOf = async (): Promise<QueueView> => {
  const queue = await readQueue();
  const status = await readStatus();
  return {
    entries: queue.map((entry) => ({
      name: entry.name,
      meta: `${(entry.noteCount ?? entry.notes.length / 2)} 音`,
      gear: gearOf(entry) ?? 0,
    })),
    state: status?.state ?? "idle",
    song: status?.song ?? "",
    mode: await readQueueMode(),
  };
};

export default defineExtension({
  run: async ({ signal }) => {
    await runService(signal);
  },

  actions: {
    ping: defineAction({
      title: "Ping: plain call, no device access",
      output: report,
      run: async () => "pong",
    }),

    status: defineAction({
      title: "Player status, calibration and latest remote version",
      output: statusViewSchema,
      run: async (_, { signal }) => {
        const current = await readStatus();
        const settings = await readSettings();
        const feedVersion = await remoteFeedVersion(signal);
        const size = landscapeSize(await device.info({ signal }));
        const saved = await readCalibrationRecord();
        const calibrated =
          saved !== null && isPlausibleCalibration(saved, size.width, size.height);
        // Completeness of the saved calibration (0.4.5): only a
        // record written by savecal 0.4.5+ carries foundKeys.
        let calFound: number | null = null;
        let calMissing: number[] = [];
        if (calibrated && saved && saved.foundKeys !== undefined) {
          const found = [...new Set(saved.foundKeys.filter(
            (key) => Number.isInteger(key) && key >= 1 && key <= 15,
          ))].sort((a, b) => a - b);
          calFound = found.length;
          calMissing = [];
          for (let key = 1; key <= 15; key++) {
            if (!found.includes(key)) {
              calMissing.push(key);
            }
          }
        }
        return {
          state: current?.state ?? "idle",
          song: current?.song ?? "",
          queueIndex: current?.queueIndex ?? 0,
          queueTotal: current?.queueTotal ?? 0,
          notesPlayed: current?.notesPlayed ?? 0,
          speed: settings.speed,
          feedVersion,
          heartbeatAge: current ? Date.now() - current.heartbeat : null,
          calibrated,
          calText: calibrated
            ? `${saved.x0}/${saved.y0}/${saved.dx}/${saved.dy}`
            : "未识别（用默认位置）",
          calFound,
          calMissing,
          log: current?.log ?? [],
        };
      },
    }),

    checkupdate: defineAction({
      title: "Check GitHub for a newer version",
      output: report,
      run: async (_, { signal }) => {
        if (await dataFileExists("APP_EDITION")) {
          return "这是独立 App 版，插件仓库的版本跟它无关；有没有新版 App 看首页的「检测更新」。";
        }
        const remote = await remoteFeedVersion(signal);
        if (!remote) {
          return "检测更新失败：直连和国内镜像都没拉到订阅（检查网络后重试）";
        }
        return newerThan(remote, VERSION)
          ? `有新版 ${remote}（当前 ${VERSION}），去 Swipt 的仓库更新`
          : `已是最新版（当前 ${VERSION}，仓库 ${remote}）`;
      },
    }),

    checklibupdate: defineAction({
      title: "Check whether the built-in library has an update",
      output: report,
      run: async (_, { signal }) => {
        if (await dataFileExists("APP_EDITION")) {
          return "App 版的曲库随 App 一起更新，点首页的「检测更新」看有没有新版 App。";
        }
        const remote = await remoteFeedVersion(signal);
        if (!remote) {
          return "检测曲库更新失败：直连和国内镜像都没拉到订阅（检查网络后重试）";
        }
        const index = await readBuiltinIndex().catch(() => [] as LibraryEntry[]);
        return newerThan(remote, VERSION)
          ? `曲库有更新，随新版 ${remote} 一起（当前内置 ${index.length} 首），去 Swipt 的仓库更新`
          : `曲库已是最新（内置 ${index.length} 首）`;
      },
    }),

    recognize: defineAction({
      title: "Auto-recognize the key grid from the game screen",
      output: RecognizeResultSchema,
      run: (_, { signal }) => runDetect(signal),
    }),

    savecal: defineAction({
      title: "Save a calibration confirmed by the user",
      input: SaveCalibrationSchema,
      output: report,
      run: (cal, { signal }) => saveCalibration(cal, signal),
    }),

    searchbuiltin: defineAction({
      title: "Search the built-in library",
      input: searchInputSchema,
      output: songListSchema,
      run: async ({ query, limit }) => {
        const index = await readBuiltinIndex();
        const q = query.trim().toLowerCase();
        // App edition (spec item 18): an empty query returns the whole
        // library in one payload, sorted by the precomputed sort key
        // (pinyin for Chinese titles) and stamped with A-Z section
        // letters; the page re-filters locally as the user types. The
        // plugin edition keeps the capped search behaviour; both share
        // this action, the page decides how to ask.
        const full = !q && limit >= index.length;
        const hits = q
          ? index.filter(
              (entry) =>
                entry.n.toLowerCase().includes(q) ||
                entry.a.toLowerCase().includes(q),
            )
          : index;
        const sorted = full
          ? [...hits].sort((x, y) => {
              const kx = x.s ?? x.n.toLowerCase();
              const ky = y.s ?? y.n.toLowerCase();
              return kx < ky ? -1 : kx > ky ? 1 : x.n < y.n ? -1 : 1;
            })
          : hits;
        return {
          total: hits.length,
          entries: sorted.slice(0, Math.max(1, limit)).map((entry) => ({
            id: `b${entry.i}`,
            name: entry.n,
            meta: `${entry.c} 音 · ${fmtDuration(entry.d)}`,
            ...(full
              ? {
                  section: ((entry.s ?? entry.n).charAt(0) || "#").toUpperCase(),
                }
              : {}),
          })),
          libtotal: index.length,
        };
      },
    }),

    listmine: defineAction({
      title: "List my imported songs",
      input: searchInputSchema,
      output: songListSchema,
      run: async ({ query, limit }) => {
        const mine = await readMySongs();
        const q = query.trim().toLowerCase();
        const hits = q
          ? mine.filter((song) => song.name.toLowerCase().includes(q))
          : mine;
        return {
          total: hits.length,
          entries: hits.slice(0, Math.max(1, limit)).map((song) => {
            const last = song.notes[song.notes.length - 2] ?? 0;
            return {
              id: song.id,
              name: song.name,
              meta: `${song.notes.length / 2} 音 · ${fmtDuration(last)}`,
            };
          }),
        };
      },
    }),

    queueadd: defineAction({
      title: "Add a song to the play queue",
      input: report,
      output: report,
      run: async (id) => {
        const queue = await readQueue();
        if (id.startsWith("b")) {
          const index = await readBuiltinIndex();
          const entry = index.find((e) => e.i === parseInt(id.slice(1), 10));
          if (!entry) {
            return "内置曲库里没找到这首";
          }
          const notes = await readBuiltinNotes(entry.i);
          if (notes.length === 0) {
            return `《${entry.n}》的谱面读不出来，没加进队列`;
          }
          queue.push({ name: entry.n, source: "builtin", notes });
          await writeQueue(queue);
          return `已加入队列：《${entry.n}》（队列共 ${queue.length} 首）`;
        }
        const mine = await readMySongs();
        const song = mine.find((s) => s.id === id);
        if (!song) {
          return "我的曲库里没找到这首";
        }
        // 1.0.4 (C-M11): the same empty-sheet guard the builtin
        // branch has — the mine branch used to queue a 0-note
        // song straight into a stuck "playing" state.
        if (!Array.isArray(song.notes) || song.notes.length === 0) {
          return `《${song.name}》的谱面是空的，没加进队列`;
        }
        queue.push({ name: song.name, source: "mine", notes: song.notes });
        await writeQueue(queue);
        return `已加入队列：《${song.name}》（队列共 ${queue.length} 首）`;
      },
    }),

    queueview: defineAction({
      title: "Show the play queue",
      output: queueSchema,
      run: async () => queueViewOf(),
    }),

    queueremove: defineAction({
      title: "Remove one song from the play queue",
      input: intSchema,
      output: queueSchema,
      run: async (index) => {
        const queue = await readQueue();
        if (index >= 0 && index < queue.length) {
          queue.splice(index, 1);
          await writeQueue(queue);
        }
        return queueViewOf();
      },
    }),

    queuemove: defineAction({
      title: "Move one song within the play queue",
      input: moveInputSchema,
      output: queueSchema,
      run: async ({ from, to }) => {
        const queue = await readQueue();
        if (
          from >= 0 &&
          from < queue.length &&
          to >= 0 &&
          to < queue.length &&
          from !== to
        ) {
          const [entry] = queue.splice(from, 1);
          queue.splice(to, 0, entry);
          await writeQueue(queue);
        }
        return queueViewOf();
      },
    }),

    queueclear: defineAction({
      title: "Clear the play queue",
      output: queueSchema,
      run: async () => {
        await writeQueue([]);
        return queueViewOf();
      },
    }),

    queuesetgear: defineAction({
      title: "Set one queued song's speed gear",
      input: gearInputSchema,
      output: queueSchema,
      run: async ({ index, gear }) => {
        const queue = await readQueue();
        if (index >= 0 && index < queue.length) {
          // Only the three presets stick; any other value
          // (0 from the page) clears the gear back to
          // "follow the global speed".
          if (gear === 0.8 || gear === 1 || gear === 1.25) {
            queue[index].gear = gear;
          } else {
            delete queue[index].gear;
          }
          await writeQueue(queue);
          await sendCommand("reloadqueue");
        }
        return queueViewOf();
      },
    }),

    shuffleplay: defineAction({
      // Kept as an alias of the mode switch so existing callers
      // land on the current semantics. Since 0.4.7 the switch
      // never reorders the queue: the list stays alphabetical
      // and the service picks the next song at random instead.
      title: "Switch to shuffle mode (the queue order does not change)",
      output: report,
      run: async () => {
        const queue = await readQueue();
        if (queue.length === 0) {
          return "播放列表是空的，先加几首歌再开随机";
        }
        await writeQueueMode("shuffle");
        await sendCommand("remode");
        return "已切到随机模式：列表顺序不变，播放时随机挑下一首";
      },
    }),

    setplaymode: defineAction({
      title: "Set the play mode (normal or shuffle)",
      input: report,
      output: queueSchema,
      run: async (mode) => {
        // 0.4.7: the mode is a playback state only — the queue
        // file keeps its alphabetical order either way; the
        // service re-aims its next-song pick on "remode".
        await writeQueueMode(mode === "shuffle" ? "shuffle" : "normal");
        await sendCommand("remode");
        return queueViewOf();
      },
    }),

    queueplay: defineAction({
      // Tap-to-play (0.4.7): the page's queue rows and the
      // native playlist both call this with the tapped entry's
      // position; the service makes it the current song (a full
      // play start when idle).
      title: "Play one queued song now",
      input: intSchema,
      output: report,
      run: async (index) => {
        const queue = await readQueue();
        if (index < 0 || index >= queue.length) {
          return "这一首不在播放列表里了";
        }
        await sendCommand("playindex", index);
        return `开始播放：《${queue[index].name}》`;
      },
    }),

    getqueuelist: defineAction({
      // Build 11 (Grace, 2026-12-10): the dot long-press IS this action —
      // one shortcut step, no chain. It shows the queue as a dialog and
      // plays the song she taps; cancelling leaves playback alone.
      title: "取播放列表",
      expose: ["shortcuts"],
      output: report,
      run: async () => {
        const queue = await readQueue();
        if (queue.length === 0) {
          return "播放列表是空的，先加几首歌";
        }
        try {
          // 1.0.4 (C-L20): duplicate names are told apart by
          // queue position — a name that occurs twice is shown
          // with its position ("《夜曲》（第 2 首）"), so tapping
          // the second one no longer plays the first. Unique
          // names display exactly as before.
          const nameCounts = new Map<string, number>();
          for (const entry of queue) {
            nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
          }
          const labels = queue.map((entry, i) =>
            (nameCounts.get(entry.name) ?? 0) > 1
              ? `${entry.name}（第 ${i + 1} 首）`
              : entry.name,
          );
          const chosen = await requestDisambiguation(
            labels,
            "选一首来弹",
          );
          const index = labels.findIndex((label) => label === chosen);
          if (index < 0) {
            return `播放列表里没有《${chosen}》`;
          }
          await sendCommand("playindex", index);
          return `开始播放：《${queue[index].name}》`;
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            return "没选歌，不换。";
          }
          throw error;
        }
      },
    }),

    playsong: defineAction({
      // Build 11 (Grace, 2026-12-10): no longer a Shortcuts action —
      // the picker dialog (getqueuelist) plays the tapped song itself.
      // The action stays for internal callers.
      title: "切换到指定歌曲",
      input: report,
      output: report,
      run: async (text) => {
        const queue = await readQueue();
        if (queue.length === 0) {
          return "播放列表是空的，先加几首歌再切歌";
        }
        const trimmed = (text ?? "").trim();
        const numbered = trimmed.match(/^(\d+)[\t.、\s]+/);
        let index = -1;
        if (numbered) {
          index = parseInt(numbered[1], 10) - 1;
        } else if (/^\d+$/.test(trimmed)) {
          index = parseInt(trimmed, 10) - 1;
        } else {
          // 1.0.4 (C-L20): a bare name that matches more than
          // one queued song is ambiguous — refuse it and name
          // the positions instead of silently playing the
          // first match. A numbered input ("2" / "2. ") or a
          // unique name still plays directly.
          const matches = queue
            .map((entry, i) => (entry.name === trimmed ? i : -1))
            .filter((i) => i >= 0);
          if (matches.length > 1) {
            return `《${trimmed}》在播放列表里有 ${matches.length} 首（第 ${matches.map((i) => i + 1).join("、")} 首），请用序号指定要弹哪一首`;
          }
          index = matches.length === 1 ? matches[0] : -1;
        }
        if (index < 0 || index >= queue.length) {
          return `播放列表里没有《${trimmed}》`;
        }
        await sendCommand("playindex", index);
        return `开始播放：《${queue[index].name}》`;
      },
    }),

    entergame: defineAction({
      // Build 12 (Grace, 2026-12-10): the Console's 进入游戏 button
      // jumps to Sky without starting playback. The app has no
      // bundle-ID launch API and Sky's URL scheme is unverified, so
      // this reuses the play path's own launchSky (host launches by
      // bundle ID). Not a Shortcuts action — the app calls it.
      title: "Switch to the Sky app without playing",
      output: report,
      run: async (_, { signal }) => {
        return await launchSky(signal);
      },
    }),

    gotoassistive: defineAction({
      title: "Open Settings and navigate to AssistiveTouch",
      output: report,
      run: async (_, { signal }) => {
        // Spec items 10/11/15: recognition-driven navigation. Every
        // step waits for its target element (bounded) and taps only
        // what it positively found; anything unrecognized stops the
        // walk and reports, so a Settings redesign degrades to the
        // manual path text instead of a blind mis-tap.
        const waitTap = async (
          selector: accessibility.AccessibilitySelector,
          what: string,
        ): Promise<boolean> => {
          const el = await accessibility
            .find(selector, { timeoutMs: 8000, signal })
            .catch(() => null);
          if (!el) {
            await appendLog(`${stamp()} 自动设置停在「${what}」：没认出这一屏`);
            return false;
          }
          await accessibility.tap(el, { signal }).catch(() => undefined);
          await sleep(900, { signal }).catch(() => undefined);
          return true;
        };
        await device.launchApplication("com.apple.Preferences", { signal });
        await sleep(1500, { signal }).catch(() => undefined);
        const search = await accessibility
          .find({ traits: ["searchField"] }, { timeoutMs: 8000, signal })
          .catch(() => null);
        if (!search) {
          return "没认出设置顶部的搜索框，已停下。手动走：设置 → 辅助功能 → 触控 → 辅助触控";
        }
        await accessibility
          .setText(search, "辅助触控", { signal })
          .catch(() => undefined);
        await sleep(1200, { signal }).catch(() => undefined);
        if (!(await waitTap({ label: "辅助触控" }, "搜索结果"))) {
          return "搜到了但没认出「辅助触控」这一行，已停下。手动点搜索结果里的「辅助触控」即可";
        }
        const toggle = await accessibility
          .find(
            (el) =>
              el.traits.includes("button") &&
              (el.label ?? "").includes("辅助触控"),
            { timeoutMs: 5000, signal },
          )
          .catch(() => null);
        return toggle
          ? "已到辅助触控页面：把最上面的开关打开，再往下把单点、轻点两下、长按分别绑到三个快捷指令"
          : "已到辅助触控附近：请确认最上面的「辅助触控」开关是打开的，再往下绑三个手势";
      },
    }),

    addshortcut: defineAction({
      title: "Open a pre-made shortcut import link",
      input: report,
      output: report,
      run: async (which) => {
        // Spec item 9: the three import links are captured on a real
        // device once the app exists; until then the constants below
        // stay empty and the page shows the manual instructions.
        const links: Record<string, string> = {
          pauseresume: "",
          next: "",
          stop: "",
          switchsong: "",
        };
        const url = links[which] ?? "";
        if (!url) {
          // Build 11: the song-picker shortcut is one step — the
          // 取播放列表 action itself shows the queue dialog and
          // plays the tapped song. No chain, no second action.
          if (which === "switchsong") {
            return (await dataFileExists("APP_EDITION"))
              ? "导入链接还没备好——先在「快捷指令」App 里手动建：只加一步，动作选「运行弹琴操作」再选「取播放列表」，长按小圆点时它会直接弹出播放队列，点一首就弹"
              : "导入链接还没备好——先在「快捷指令」App 里手动建：只加一步，动作选「运行 Swiplet 动作」再选「取播放列表」，长按小圆点时它会直接弹出播放队列，点一首就弹";
          }
          return (await dataFileExists("APP_EDITION"))
            ? "导入链接还没备好——先在「快捷指令」App 里手动建：动作选「运行弹琴操作」，再选对应的小圆点动作"
            : "导入链接还没备好——先在「快捷指令」App 里手动建：动作选「运行 Swiplet 动作」，再选对应的小圆点动作";
        }
        await device.launchApplication("com.apple.shortcuts", {});
        return `已打开快捷指令，请点开导入链接添加：${url}`;
      },
    }),

    fetchhot: defineAction({
      title: "Fetch the merged hot-songs chart",
      output: report,
      run: async (_, { signal }) => {
        const http = new Client();
        type Chart = {
          date?: string;
          songs?: { name: string; meta: string; bid: number }[];
        };
        const format = (chart: Chart) => {
          const rows = (chart.songs ?? [])
            .map(
              (song, i) =>
                `${i + 1}\t${song.name}\t${song.meta}\t${song.bid}`,
            )
            .join("\n");
          return `${chart.date ?? ""}\n${rows}`;
        };
        // The newest charts-* release carries the fresh chart; the
        // repo's "latest" release may be a version release instead.
        const chart = (await fetchReleaseJson(
          http,
          "soci-art/SkyAutoPianoApp",
          "charts",
          "hot.json",
          signal,
        ).catch(() => null)) as Chart | null;
        if (chart) {
          return format(chart);
        }
        for (const url of ghSources(HOT_URL)) {
          try {
            const response = await http.fetch(url, { signal });
            if (!response.ok) {
              continue;
            }
            return format((await response.json()) as Chart);
          } catch {
            // Try the next source.
          }
        }
        return "";
      },
    }),

    setautoswipe: defineAction({
      title: "Set the auto-swipe-banner switch",
      input: report,
      output: report,
      run: async (value) => {
        const settings = await readSettings();
        const on = value === "on";
        await writeSettings({ ...settings, autoSwipeBanner: on });
        return on
          ? "已开启：弹琴时来通知横幅，先暂停、把横幅滑掉、确认没了再继续弹"
          : "已关闭：弹琴时来通知只暂停，不自动滑";
      },
    }),

    getautoswipe: defineAction({
      title: "Read the auto-swipe-banner switch",
      output: report,
      run: async () => {
        const settings = await readSettings();
        return settings.autoSwipeBanner ? "on" : "off";
      },
    }),

    setspeed: defineAction({
      title: "Set the playback speed multiplier",
      input: report,
      output: report,
      run: async (text) => {
        const value = parseFloat(text);
        if (!Number.isFinite(value)) {
          const settings = await readSettings();
          return `当前速度 ${settings.speed}×`;
        }
        const clamped = Math.min(2, Math.max(0.5, Math.round(value * 20) / 20));
        await writeSettings({ speed: clamped });
        return `速度已设为 ${clamped}×（下一首开始生效，正在播的这首不变）`;
      },
    }),

    play: control("play", "Start playing the queue", false),

    pauseresume: defineAction({
      title: "暂停/继续",
      expose: ["shortcuts"],
      output: report,
      run: async (_input, { caller }) => {
        const current = await readStatus();
        // 1.0.4 (C-M12): idle has nothing to pause — the old
        // code sent "pause" anyway, the service dropped it, and
        // the shortcut still reported success. Refuse it here
        // with the real state instead.
        if (!current || current.state === "idle") {
          const line = "当前是待机，没有在播的歌，暂停/继续没发";
          await appendLog(`${stamp()} 收到「pauseresume」（来自 ${caller}）但${line}`);
          return line;
        }
        const cmd = current.state === "paused" ? "resume" : "pause";
        const seq = await sendCommand(cmd);
        await appendLog(`${stamp()} 收到「${cmd}」（来自 ${caller}，#${seq}）`);
        return `已发送 ${cmd}（#${seq}，来自 ${caller}）`;
      },
    }),

    next: control("next", "下一首", true),
    stop: control("stop", "停止播放", false),

    clipboard: defineAction({
      title: "Import a sheet from the pasteboard into my library",
      output: report,
      run: async (_, { signal }) => {
        const text = await device.pasteboard({ signal });
        if (!text) {
          return "剪贴板是空的——先在 Sky Studio 里复制一份 JSON 谱再回来点。";
        }
        let raw = text;
        let parsed = parseSheetText(raw);
        if (typeof parsed === "string") {
          raw = new TextDecoder("utf-16le").decode(
            new TextEncoder().encode(text),
          );
          parsed = parseSheetText(raw);
        }
        if (typeof parsed === "string") {
          return `剪贴板读到了（${text.length} 个字），但没收下：${parsed}。`;
        }
        const summary = await importSongs(parsed);
        return `已导入我的曲库：${summary}。`;
      },
    }),

    pickfile: defineAction({
      title: "Import a sheet file into my library",
      output: report,
      run: async () => {
        try {
          const file = await requestValue(
            "file",
            "选择一份 Sky Studio 的 JSON 乐谱",
          );
          const parsed = parseSheetText(decodeSheetBytes(file.bytes));
          if (typeof parsed === "string") {
            return `选中了「${file.name}」，但没收下：${parsed}。`;
          }
          const summary = await importSongs(parsed);
          return `已从「${file.name}」导入我的曲库：${summary}。`;
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            return "文件选择被取消了。";
          }
          throw error;
        }
      },
    }),

    importfile: defineAction({
      title: "Import sheet contents handed over by the app into my library",
      input: fileImportSchema,
      output: report,
      run: async ({ name, data }) => {
        let bytes: Uint8Array;
        try {
          bytes = base64ToBytes(data);
        } catch {
          return `「${name}」没收下：文件内容读不出来。`;
        }
        const parsed = parseSheetText(decodeSheetBytes(bytes));
        if (typeof parsed === "string") {
          return `选中了「${name}」，但没收下：${parsed}。`;
        }
        const summary = await importSongs(parsed);
        return `已从「${name}」导入我的曲库：${summary}。`;
      },
    }),

    deletemine: defineAction({
      title: "Delete one song from my library",
      input: report,
      output: songListSchema,
      run: async (id) => {
        const mine = await readMySongs();
        const kept = mine.filter((song) => song.id !== id);
        await writeMySongs(kept);
        return {
          total: kept.length,
          entries: kept.slice(0, 30).map((song) => {
            const last = song.notes[song.notes.length - 2] ?? 0;
            return {
              id: song.id,
              name: song.name,
              meta: `${song.notes.length / 2} 音 · ${fmtDuration(last)}`,
            };
          }),
        };
      },
    }),
  },
});
