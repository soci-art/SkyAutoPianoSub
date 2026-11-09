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
  readCalibration,
  readCommand,
  readStatus,
  writeCalibration,
  writeCommand,
  writeStatus,
  type PlayerStatus,
} from "./storage";

/**
 * Sky Piano 0.1.0 — channel verification build for the formal version.
 * The full player lands only after Grace's phone proves the five
 * channels this build exercises: the resident service plus its file
 * command round-trip, the pasteboard, the system file picker,
 * shortcut-invoked actions, and the page's text field / navigation.
 */

const VERSION = "0.1.0";
const FEED_URL =
  "https://github.com/soci-art/Sky-Piano/releases/latest/download/swiplets.json";
const FEED_MIRRORS = [
  "https://ghfast.top/" + FEED_URL,
  "https://gh-proxy.com/" + FEED_URL,
];

/** Verification melody: the first phrase of Twinkle Twinkle (keys 1-15). */
const MELODY = [0, 0, 4, 4, 5, 5, 4, 2, 2, 1, 1, 0, 0];
const NOTE_MS = 420;
const POLL_MS = 250;

const landscapeSize = (info: {
  screen: { width: number; height: number };
}) => {
  const { width, height } = info.screen;
  return { width: Math.max(width, height), height: Math.min(width, height) };
};

const skyBundleCandidates = [
  "com.netease.sky",
  "com.tgc.sky.ios",
  "com.tgc.sky",
];

const findSkyBundleId = async (
  signal: AbortSignal,
): Promise<string | null> => {
  try {
    const apps = await device.installedApplications({ signal });
    const bundleIds = new Set(apps.map((app) => app.bundleId));
    for (const candidate of skyBundleCandidates) {
      if (bundleIds.has(candidate)) {
        return candidate;
      }
    }
    const byName = apps.find(
      (app) =>
        app.bundleId.includes("sky") &&
        !app.bundleId.includes("skype") &&
        !app.bundleId.includes("skydrive"),
    );
    if (byName) {
      return byName.bundleId;
    }
    const named = apps.find((app) => app.name.includes("Sky"));
    return named ? named.bundleId : null;
  } catch {
    return null;
  }
};

const launchSky = async (signal: AbortSignal): Promise<void> => {
  const bundleId = await findSkyBundleId(signal);
  if (!bundleId) {
    return;
  }
  try {
    await device.launchApplication(bundleId, { signal });
    await sleep(800, { signal });
  } catch {
    // The melody still plays; being in the game is Grace's side of the test.
  }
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

const statusJsonSchema = {
  type: "object",
  properties: {
    state: { type: "string" },
    noteIndex: { type: "number" },
    feedVersion: { type: ["string", "null"] },
    heartbeatAge: { type: ["number", "null"] },
    log: { type: "array", items: { type: "string" } },
  },
  required: ["state", "noteIndex", "feedVersion", "heartbeatAge", "log"],
  additionalProperties: false,
};

interface StatusView {
  state: string;
  noteIndex: number;
  feedVersion: string | null;
  heartbeatAge: number | null;
  log: string[];
}

const statusView: Schema<StatusView> = {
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
// The resident service: polls the command file, plays the melody on an
// absolute timeline, and folds pause / next / stop commands into the
// schedule as they arrive.
// ---------------------------------------------------------------------------

const freshStatus = (): PlayerStatus => ({
  state: "idle",
  noteIndex: 0,
  lastCmd: "",
  heartbeat: Date.now(),
  log: [],
});

const runService = async (signal: AbortSignal): Promise<void> => {
  let status: PlayerStatus = (await readStatus()) ?? freshStatus();
  status.state = "idle";
  status.noteIndex = 0;
  let lastSeq = (await readCommand())?.seq ?? 0;
  let cal: Calibration | null = null;
  let nextNoteAt = 0;

  const persist = async () => {
    status.heartbeat = Date.now();
    try {
      await writeStatus(status);
    } catch {
      // A failed write must never kill the service loop.
    }
  };
  await persist();

  while (!signal.aborted) {
    try {
      const command = await readCommand();
      if (command && command.seq !== lastSeq) {
        lastSeq = command.seq;
        status.lastCmd = `${command.cmd}#${command.seq}`;
        if (command.cmd === "play" && status.state === "idle") {
          const size = landscapeSize(await device.info({ signal }));
          cal = await loadCalibration(size.width, size.height);
          await launchSky(signal);
          status.state = "playing";
          status.noteIndex = 0;
          nextNoteAt = Date.now() + 300;
        } else if (command.cmd === "pause" && status.state === "playing") {
          status.state = "paused";
        } else if (command.cmd === "resume" && status.state === "paused") {
          status.state = "playing";
          nextNoteAt = Date.now() + 300;
        } else if (command.cmd === "next") {
          status.noteIndex = 0;
          if (status.state === "paused") {
            status.state = "playing";
          }
          if (status.state === "playing") {
            nextNoteAt = Date.now() + 300;
          }
        } else if (command.cmd === "stop") {
          status.state = "idle";
          status.noteIndex = 0;
        }
        await persist();
      }

      if (status.state === "playing" && cal && Date.now() >= nextNoteAt) {
        const key = MELODY[status.noteIndex % MELODY.length];
        await input.tap(keyPoint(cal, key), { signal });
        status.noteIndex += 1;
        nextNoteAt += NOTE_MS;
        if (Date.now() - nextNoteAt > NOTE_MS) {
          nextNoteAt = Date.now() + NOTE_MS;
        }
        await persist();
      }
    } catch {
      // Transient device/file errors must not kill the loop either.
    }
    await sleep(POLL_MS, { signal }).catch(() => undefined);
    if (Date.now() - status.heartbeat > 5000) {
      await persist();
    }
  }
};

// ---------------------------------------------------------------------------
// Shared action helpers.
// ---------------------------------------------------------------------------

/** Read-modify-append the shared log inside the status file. */
const appendLog = async (line: string) => {
  const status = (await readStatus()) ?? freshStatus();
  status.log = [...status.log.slice(-7), line];
  await writeStatus(status);
};

const stamp = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
};

const sendCommand = async (cmd: "play" | "pause" | "resume" | "next" | "stop") => {
  const previous = await readCommand();
  const seq = (previous?.seq ?? 0) + 1;
  await writeCommand({ seq, cmd, at: Date.now() });
  return seq;
};

const remoteFeedVersion = async (signal: AbortSignal): Promise<string | null> => {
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
      // Try the next source (direct, then the domestic mirrors).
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
      title: "Player status and latest remote version",
      output: statusView,
      run: async (_, { signal }) => {
        const current = await readStatus();
        const feedVersion = await remoteFeedVersion(signal);
        return {
          state: current?.state ?? "idle",
          noteIndex: current?.noteIndex ?? 0,
          feedVersion,
          heartbeatAge: current ? Date.now() - current.heartbeat : null,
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

    play: control("play", "Play the verification melody", false),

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

    next: control("next", "Restart the current song", true),
    stop: control("stop", "Stop playback", true),

    clipboard: defineAction({
      title: "Read the pasteboard and parse it as a sheet",
      output: report,
      run: async (_, { signal }) => {
        const text = await device.pasteboard({ signal });
        if (!text) {
          return "剪贴板是空的——先在 Sky Studio 里复制一份 JSON 谱再回来点。";
        }
        const parse = (raw: string): unknown => {
          try {
            return JSON.parse(raw);
          } catch {
            return null;
          }
        };
        const data =
          parse(text) ??
          parse(new TextDecoder("utf-16le").decode(new TextEncoder().encode(text)));
        if (!data) {
          return `剪贴板读到了（${text.length} 个字），但不是能解析的 JSON。`;
        }
        const songs = Array.isArray(data) ? data : [data];
        const first = songs[0] as
          | { name?: string; isEncrypted?: boolean; songNotes?: unknown[] }
          | undefined;
        if (first?.isEncrypted) {
          return "剪贴板里的谱是加密谱（isEncrypted），正式版不收加密谱，请在 Sky Studio 导出时不要加密。";
        }
        const notes = Array.isArray(first?.songNotes) ? first.songNotes.length : 0;
        return `剪贴板读谱成功：《${first?.name ?? "（无名）"}》，${notes} 个音——剪贴板通道通了。`;
      },
    }),

    pickfile: defineAction({
      title: "Pick a sheet file with the system picker",
      output: report,
      run: async () => {
        try {
          const file = await requestValue("file", "选择一份 Sky Studio 的 JSON 乐谱");
          const text = new TextDecoder("utf-8").decode(file.bytes);
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            try {
              parsed = JSON.parse(new TextDecoder("utf-16le").decode(file.bytes));
            } catch {
              parsed = null;
            }
          }
          if (!parsed) {
            return `文件选择器通了，选中了「${file.name}」（${file.bytes.length} 字节），但内容不是能解析的 JSON。`;
          }
          const songs = Array.isArray(parsed) ? parsed : [parsed];
          const first = songs[0] as
            | { name?: string; songNotes?: unknown[] }
            | undefined;
          const notes = Array.isArray(first?.songNotes) ? first.songNotes.length : 0;
          return `文件导入成功：「${file.name}」→《${first?.name ?? "（无名）"}》，${notes} 个音——文件选择器通道通了。`;
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            return "文件选择被取消了（选择器本身是通的）。";
          }
          throw error;
        }
      },
    }),

    checkfield: defineAction({
      title: "Echo the search field text back",
      input: report,
      output: report,
      run: async (text) => `输入框回读成功，你写的是：「${text}」`,
    }),
  },
});
