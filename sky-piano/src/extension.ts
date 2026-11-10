import * as device from "@swipt/api/device";
import { requestValue } from "@swipt/api/app-intents";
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
  CalibrationSchema,
  RecognizeResultSchema,
  runDetect,
  saveCalibration,
} from "./recognition";
import { landscapeSize, launchSky } from "./sky";
import {
  readBuiltinIndex,
  readBuiltinNotes,
  readCalibration,
  readCommand,
  readMySongs,
  readQueue,
  readSettings,
  readStatus,
  writeCalibration,
  writeCommand,
  writeMySongs,
  writeQueue,
  writeSettings,
  writeStatus,
  type LibraryEntry,
  type MySong,
  type PlayerStatus,
  type QueueEntry,
} from "./storage";

/**
 * Sky Piano 0.2.2 - playback smoothness pass (Grace felt stutter on
 * device): the player no longer discovers due notes on a coarse
 * 120 ms poll tick. While playing it fine-waits the last stretch
 * before each group, starts the send LEAD_MS early to absorb the
 * host's injection time, fires late groups back to back, and writes
 * the status file at most every 2 s instead of after every group.
 * Also adds queue reordering (queuemove) for the playlist page's
 * long-press drag, and a dense-passage dispatch mode: checked
 * against the host source (internal/device/phone_input.go), the
 * host quantizes every touch stream to 20 ms frames, tap() holds
 * only 1 ms, and each call is exactly two HID round trips - so
 * the entire song is pre-compiled into 20 ms frames and streamed
 * as 250 ms touch() windows, keeping per-second call volume flat
 * no matter how dense the sheet gets. Everything else is 0.2.1: built-in library
 * (1,623 songs in assets), my library, queue, resident player
 * service (absolute-timeline playback, chords of 1-2 together and
 * 3+ rolled at 30 ms, speed control), key recognition with the
 * confirm-before-save gate, dual update checks over the mirrors.
 */

const VERSION = "0.2.2";
const FEED_URL =
  "https://github.com/soci-art/Sky-Piano/releases/latest/download/swiplets.json";
const FEED_MIRRORS = [
  "https://ghfast.top/" + FEED_URL,
  "https://gh-proxy.com/" + FEED_URL,
];

const POLL_MS = 120;
/** A finger stays down this long for a plain tap group. */
const TAP_HOLD_MS = 90;
/** Gap between rolled notes when 3+ keys share one timestamp. */
const ROLL_MS = 30;
/** While a group is this close, the loop fine-waits instead of polling. */
const FINE_WINDOW_MS = 300;
/** Resolution of the fine wait while a group is imminent. */
const FINE_TICK_MS = 8;
/** Groups start sending this early, absorbing host injection time. */
const LEAD_MS = 250;
/** Smallest gap between two status-file writes during playback. */
const PERSIST_MIN_MS = 2000;
/** Backlog cap: groups fired while catching up; beyond it, re-anchor. */
const MAX_CATCHUP = 8;
/** Host touch frame quantum (phone_input.go touchFrame = 20 ms). */
const FRAME_MS = 20;
/**
 * Frame-stream window: playback is compiled into 20 ms frames and
 * streamed to the host in windows of this length, each a single
 * touch() call carrying every key event inside the window.
 */
const WINDOW_MS = 250;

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

const songEntryJsonSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    meta: { type: "string" },
  },
  required: ["id", "name", "meta"],
  additionalProperties: false,
};

const songListJsonSchema = {
  type: "object",
  properties: {
    total: { type: "number" },
    entries: { type: "array", items: songEntryJsonSchema },
  },
  required: ["total", "entries"],
  additionalProperties: false,
};

interface SongEntry {
  id: string;
  name: string;
  meta: string;
}

interface SongList {
  total: number;
  entries: SongEntry[];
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
        },
        required: ["name", "meta"],
        additionalProperties: false,
      },
    },
    state: { type: "string" },
    song: { type: "string" },
  },
  required: ["entries", "song", "state"],
  additionalProperties: false,
};

interface QueueView {
  entries: { name: string; meta: string }[];
  state: string;
  song: string;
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
  const status = (await readStatus()) ?? freshStatus();
  status.log = [...status.log.slice(-7), line];
  try {
    await writeStatus(status);
  } catch {
    // Logging must never break the caller.
  }
};

const sendCommand = async (
  cmd: "play" | "pause" | "resume" | "next" | "stop",
) => {
  const previous = await readCommand();
  const seq = (previous?.seq ?? 0) + 1;
  await writeCommand({ seq, cmd, at: Date.now() });
  return seq;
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

const parseSheetText = (text: string): ParsedSong[] | string => {
  let data: unknown;
  try {
    data = JSON.parse(text);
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

const decodeSheetBytes = (bytes: Uint8Array): string => {
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  try {
    JSON.parse(utf8);
    return utf8;
  } catch {
    return new TextDecoder("utf-16le").decode(bytes);
  }
};

/** Persist freshly imported songs into my library; returns a summary. */
const importSongs = async (parsed: ParsedSong[]): Promise<string> => {
  const mine = await readMySongs();
  const added: string[] = [];
  for (const song of parsed) {
    const existing = mine.findIndex((s) => s.name === song.name);
    const entry: MySong = {
      id: `m${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      name: song.name,
      notes: song.notes,
    };
    if (existing >= 0) {
      entry.id = mine[existing].id;
      mine[existing] = entry;
    } else {
      mine.push(entry);
    }
    added.push(`《${song.name}》${song.notes.length / 2} 音`);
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
  status.state = "idle";
  status.song = "";
  status.queueIndex = 0;
  status.notesPlayed = 0;
  let lastSeq = (await readCommand())?.seq ?? 0;

  let cal: Calibration | null = null;
  let queue: QueueEntry[] = [];
  let queuePos = 0;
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

  const startSong = async (index: number): Promise<boolean> => {
    const entry = queue[index];
    if (!entry) {
      return false;
    }
    const settings = await readSettings();
    status.speed = settings.speed;
    groups = groupNotes(entry.notes);
    groupIdx = 0;
    frames = buildFrames(groups);
    frameIdx = 0;
    status.song = entry.name;
    status.queueIndex = index + 1;
    status.queueTotal = queue.length;
    status.notesPlayed = 0;
    songStartAt = Date.now() + 400;
    status.state = "playing";
    return true;
  };

  const finishToIdle = async () => {
    status.state = "idle";
    status.song = "";
    status.queueIndex = 0;
    status.notesPlayed = 0;
    await persist();
  };

  const fireGroup = async (group: Group) => {
    const activeCal = cal;
    if (!activeCal) {
      return;
    }
    const keys = group.keys;
    if (keys.length === 1) {
      await input.tap(keyPoint(activeCal, keys[0]), { signal });
      return;
    }
    if (keys.length === 2) {
      await input.touch(
        keys.map((key) => {
          const [x, y] = keyPoint(activeCal, key);
          return [
            [x, y, 0],
            [x, y, TAP_HOLD_MS],
          ] as const;
        }),
        { signal },
      );
      return;
    }
    for (let i = 0; i < keys.length; i++) {
      if (i > 0) {
        await sleep(ROLL_MS, { signal }).catch(() => undefined);
      }
      await input.tap(keyPoint(activeCal, keys[i]), { signal });
    }
  };

  // -----------------------------------------------------------------
  // Dense-passage dispatch. The whole song is pre-compiled into
  // 20 ms frames (the host's own quantum). A frame carries at most
  // two presses (the host's per-call finger cap), reusing the
  // finger whose key lifted earliest; presses run TAP_HOLD_MS and
  // then lift. Playback streams the frames in WINDOW_MS windows:
  // each window is ONE touch() call whose samples mark, per finger,
  // every press and lift inside the window, so a window costs two
  // HID round trips whether it holds one note or twenty. Windows
  // are submitted ahead of their start so submission latency hides
  // inside the previous window, and the host's 20 ms frames pace
  // the events themselves - denser sheets cannot bunch up.
  // -----------------------------------------------------------------
  interface FramePress {
    key: number;
    liftAt: number;
  }
  interface Frame {
    songMs: number;
    presses: FramePress[];
  }

  const buildFrames = (songGroups: Group[]): Frame[] => {
    const frames: Frame[] = [];
    const fingerFreeAt = [0, 0];
    const fingerKey = [-1, -1];
    for (const group of songGroups) {
      // A key re-struck while still held must lift first, or the
      // game reads it as one long press: shift it one frame later.
      let t = Math.round(group.t / FRAME_MS) * FRAME_MS;
      for (const key of group.keys) {
        for (let f = 0; f < 2; f++) {
          if (fingerKey[f] === key && fingerFreeAt[f] > t) {
            t = fingerFreeAt[f];
          }
        }
      }
      for (const key of group.keys) {
        let f = fingerFreeAt[0] <= fingerFreeAt[1] ? 0 : 1;
        if (fingerKey[f] === key && fingerFreeAt[f] > t) {
          f = 1 - f;
        }
        const liftAt = t + TAP_HOLD_MS;
        let frame = frames[frames.length - 1];
        if (!frame || frame.songMs !== t) {
          frame = { songMs: t, presses: [] };
          frames.push(frame);
        }
        frame.presses.push({ key, liftAt });
        fingerFreeAt[f] = liftAt;
        fingerKey[f] = key;
      }
    }
    return frames;
  };

  let frames: Frame[] = [];
  let frameIdx = 0;

  // Stream every window whose start is due (minus the lead). Each
  // window is a single touch() call, awaited in submission order.
  const streamWindows = async () => {
    const activeCal = cal;
    if (!activeCal || frames.length === 0) {
      return;
    }
    const speed = status.speed;
    while (frameIdx < frames.length) {
      const windowStart = frames[frameIdx].songMs;
      const windowStartWall = songStartAt + windowStart / speed;
      if (Date.now() < windowStartWall - LEAD_MS) {
        return;
      }
      const windowEnd = windowStart + WINDOW_MS;
      interface FingerTrack {
        key: number;
        liftAt: number;
        samples: [number, number, number][];
        open: boolean;
      }
      const tracks: (FingerTrack | null)[] = [null, null];
      let lastFrameMs = windowStart;
      while (frameIdx < frames.length && frames[frameIdx].songMs < windowEnd) {
        const frame = frames[frameIdx];
        frameIdx += 1;
        lastFrameMs = frame.songMs;
        for (const press of frame.presses) {
          const at = Math.round((frame.songMs - windowStart) / speed);
          let f = -1;
          for (let i = 0; i < 2; i++) {
            const tr = tracks[i];
            if (!tr || !tr.open || tr.liftAt <= frame.songMs) {
              f = i;
              break;
            }
          }
          if (f < 0) {
            f =
              (tracks[0]?.liftAt ?? Infinity) <= (tracks[1]?.liftAt ?? Infinity)
                ? 0
                : 1;
          }
          let tr = tracks[f];
          if (tr && tr.open && tr.key !== press.key) {
            const [ox, oy] = keyPoint(activeCal, tr.key);
            tr.samples.push([ox, oy, at]);
            tr.open = false;
          }
          if (!tr) {
            tr = {
              key: press.key,
              liftAt: press.liftAt,
              samples: [],
              open: false,
            };
            tracks[f] = tr;
          }
          const [x, y] = keyPoint(activeCal, press.key);
          if (!tr.open || tr.key !== press.key) {
            tr.samples.push([x, y, at]);
            tr.key = press.key;
            tr.open = true;
          }
          tr.liftAt = press.liftAt;
        }
        status.notesPlayed += frame.presses.length;
      }
      // Close out each finger at its last scheduled lift inside the
      // streamed span (a press still held past the span is closed by
      // the next window reusing that finger, or by its final lift).
      const fingers: [number, number, number][][] = [];
      for (const tr of tracks) {
        if (!tr || tr.samples.length === 0) {
          continue;
        }
        const [x, y] = keyPoint(activeCal, tr.key);
        const liftWall = Math.round((tr.liftAt - windowStart) / speed);
        const spanEnd = Math.round((lastFrameMs - windowStart) / speed);
        const endAt = Math.max(tr.samples[tr.samples.length - 1][2], liftWall);
        if (tr.open) {
          tr.samples.push([x, y, Math.max(endAt, spanEnd)]);
        }
        if (tr.samples.length >= 2) {
          fingers.push(tr.samples);
        }
      }
      if (fingers.length > 0) {
        await input.touch(fingers, { signal });
        await persistSoon();
      }
    }
  };

  while (!signal.aborted) {
    try {
      const command = await readCommand();
      if (command && command.seq !== lastSeq) {
        lastSeq = command.seq;
        status.lastCmd = `${command.cmd}#${command.seq}`;
        if (command.cmd === "play" && status.state === "idle") {
          queue = await readQueue();
          queuePos = 0;
          if (queue.length === 0) {
            await appendLog(`${stamp()} 开始播放：队列是空的`);
          } else {
            const size = landscapeSize(await device.info({ signal }));
            cal = await loadCalibration(size.width, size.height);
            await launchSky(signal);
            if (await startSong(0)) {
              await appendLog(
                `${stamp()} 开始播放：《${status.song}》（第 1/${queue.length} 首，${status.speed}×）`,
              );
            }
          }
        } else if (command.cmd === "pause" && status.state === "playing") {
          pausedSongPosMs =
            frames.length > 0
              ? frameIdx < frames.length
                ? frames[frameIdx].songMs
                : frames[frames.length - 1].songMs
              : groupIdx < groups.length
                ? groups[groupIdx].t
                : groups.length > 0
                  ? groups[groups.length - 1].t
                  : 0;
          status.state = "paused";
        } else if (command.cmd === "resume" && status.state === "paused") {
          songStartAt = Date.now() + 300 - pausedSongPosMs / status.speed;
          if (frames.length > 0) {
            while (
              frameIdx < frames.length &&
              frames[frameIdx].songMs < pausedSongPosMs
            ) {
              frameIdx += 1;
            }
          }
          status.state = "playing";
        } else if (command.cmd === "next") {
          if (status.state === "playing" || status.state === "paused") {
            if (queuePos + 1 < queue.length) {
              queuePos += 1;
              await startSong(queuePos);
              await appendLog(
                `${stamp()} 下一首：《${status.song}》（第 ${queuePos + 1}/${queue.length} 首）`,
              );
            } else {
              await appendLog(`${stamp()} 已是队列最后一首`);
              await finishToIdle();
            }
          }
        } else if (command.cmd === "stop") {
          if (status.state !== "idle") {
            await appendLog(`${stamp()} 已停止《${status.song}》`);
          }
          await finishToIdle();
        }
        await persist();
      }

      if (status.state === "playing" && cal && frames.length > 0) {
        await streamWindows();
        if (frameIdx >= frames.length) {
          const last = frames[frames.length - 1];
          const tailEnds =
            songStartAt + (last.songMs + TAP_HOLD_MS) / status.speed;
          if (Date.now() >= tailEnds) {
            if (queuePos + 1 < queue.length) {
              queuePos += 1;
              await startSong(queuePos);
              await appendLog(
                `${stamp()} 自动下一首：《${status.song}》（第 ${queuePos + 1}/${queue.length} 首）`,
              );
            } else {
              await appendLog(`${stamp()} 队列播放完毕`);
              await finishToIdle();
            }
            await persist();
          }
        }
      } else if (status.state === "playing" && cal) {
        const due =
          groupIdx < groups.length
            ? songStartAt + groups[groupIdx].t / status.speed
            : Infinity;
        if (Date.now() >= due - LEAD_MS) {
          const group = groups[groupIdx];
          groupIdx += 1;
          status.notesPlayed += group.keys.length;
          await fireGroup(group);
          await persistSoon();
          // Catch-up: fire every group that came due while this one
          // was being sent, back to back with no polling gap. If the
          // backlog is absurd (long host stall), re-anchor the
          // remaining timeline to now instead of machine-gunning
          // dozens of stale groups at the game.
          let burst = 0;
          while (
            status.state === "playing" &&
            groupIdx < groups.length &&
            Date.now() >=
              songStartAt + groups[groupIdx].t / status.speed - LEAD_MS
          ) {
            burst += 1;
            if (burst > MAX_CATCHUP) {
              songStartAt =
                Date.now() - groups[groupIdx].t / status.speed + LEAD_MS;
              break;
            }
            const late = groups[groupIdx];
            groupIdx += 1;
            status.notesPlayed += late.keys.length;
            await fireGroup(late);
          }
          await persistSoon();
        } else if (groupIdx >= groups.length && groups.length > 0) {
          // Song finished: advance the queue or go idle.
          if (queuePos + 1 < queue.length) {
            queuePos += 1;
            await startSong(queuePos);
            await appendLog(
              `${stamp()} 自动下一首：《${status.song}》（第 ${queuePos + 1}/${queue.length} 首）`,
            );
          } else {
            await appendLog(`${stamp()} 队列播放完毕`);
            await finishToIdle();
          }
          await persist();
        }
      }
    } catch {
      // Transient device/file errors must not kill the loop either.
    }
    // Adaptive wait: coarse poll while idle or between distant
    // groups; a fine wait once the next group is close, so notes
    // land on their timeline point instead of on the next tick.
    let waitMs = POLL_MS;
    if (status.state === "playing") {
      const nextMs =
        frames.length > 0 && frameIdx < frames.length
          ? frames[frameIdx].songMs
          : groupIdx < groups.length
            ? groups[groupIdx].t
            : null;
      if (nextMs !== null) {
        const untilDue = songStartAt + nextMs / status.speed - Date.now();
        if (untilDue <= FINE_WINDOW_MS) {
          waitMs = Math.max(1, Math.min(FINE_TICK_MS, untilDue - LEAD_MS));
        }
      } else if (frames.length > 0) {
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
// Update checks: direct GitHub first, then the domestic mirrors.
// ---------------------------------------------------------------------------

const remoteFeedVersion = async (
  signal: AbortSignal,
): Promise<string | null> => {
  const http = new Client();
  for (const url of [FEED_URL, ...FEED_MIRRORS]) {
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
      meta: `${entry.notes.length / 2} 音`,
    })),
    state: status?.state ?? "idle",
    song: status?.song ?? "",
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
        const saved = await readCalibration();
        const calibrated =
          saved !== null && isPlausibleCalibration(saved, size.width, size.height);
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
          log: current?.log ?? [],
        };
      },
    }),

    checkupdate: defineAction({
      title: "Check GitHub for a newer version",
      output: report,
      run: async (_, { signal }) => {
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
      input: CalibrationSchema,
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
        const hits = q
          ? index.filter(
              (entry) =>
                entry.n.toLowerCase().includes(q) ||
                entry.a.toLowerCase().includes(q),
            )
          : index;
        return {
          total: hits.length,
          entries: hits.slice(0, Math.max(1, limit)).map((entry) => ({
            id: `b${entry.i}`,
            name: entry.n,
            meta: `${entry.c} 音 · ${fmtDuration(entry.d)}`,
          })),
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
      title: "Pause or resume playback",
      expose: ["shortcuts"],
      output: report,
      run: async (_input, { caller }) => {
        const current = await readStatus();
        const cmd = current?.state === "paused" ? "resume" : "pause";
        const seq = await sendCommand(cmd);
        await appendLog(`${stamp()} 收到「${cmd}」（来自 ${caller}，#${seq}）`);
        return `已发送 ${cmd}（#${seq}，来自 ${caller}）`;
      },
    }),

    next: control("next", "Skip to the next song in the queue", true),
    stop: control("stop", "Stop playback", true),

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
