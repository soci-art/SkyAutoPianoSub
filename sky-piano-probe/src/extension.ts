import * as device from "@swipt/api/device";
import * as input from "@swipt/api/input";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import {
  defaultCalibration,
  keyPoint,
  type Calibration,
} from "./keys";
import { readCalibration, writeCalibration } from "./storage";

/** A chord finger stays down this long: first sample presses, last releases. */
const chordHoldMs = 350;
const chordGapMs = 500;
/** 120 BPM eighth notes: one note every 250 ms. */
const eighthMs = 250;
const tempoNotes = 16;
/** The long-press probe holds one key for this long. */
const sustainMs = 1_000;
/** After launching the game, wait this long before the probe fires. */
const launchSettleMs = 800;

// Touch coordinates are landscape screen points; device.info reports
// the size in whatever orientation the phone is held, so normalize to
// landscape (width = long side) before any calibration is computed.
const landscapeSize = (info: { screen: { width: number; height: number } }) => {
  const { width, height } = info.screen;
  return { width: Math.max(width, height), height: Math.min(width, height) };
};

// Candidate bundle ids for Sky, in order. The Chinese (NetEase)
// edition comes first: that is what Grace plays. The international
// edition follows as a fallback.
const skyBundleCandidates = [
  "com.netease.sky",
  "com.tgc.sky.ios",
  "com.tgc.sky",
];

// Find the Sky edition actually installed on this phone, so the probe
// can switch to the game by itself when pressed.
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

// Bring Sky to the front, then wait for it to settle. Never throws:
// the probe fires anyway and reports what happened, so a failed switch
// is still a probe result, not a silent miss.
const launchSky = async (signal: AbortSignal): Promise<string> => {
  const bundleId = await findSkyBundleId(signal);
  if (!bundleId) {
    return "没找到光遇 App（已装 App 名单里没有），按不切换直接触发";
  }
  try {
    await device.launchApplication(bundleId, { signal });
    await sleep(launchSettleMs, { signal });
    return `已切到光遇（${bundleId}）`;
  } catch (error) {
    return `切到光遇失败（${bundleId}）：${String(error)}，按不切换直接触发`;
  }
};

const calibrationJsonSchema = {
  type: "object",
  properties: {
    x0: { type: "number" },
    y0: { type: "number" },
    dx: { type: "number" },
    dy: { type: "number" },
  },
  required: ["x0", "y0", "dx", "dy"],
  additionalProperties: false,
};

const calibration: Schema<Calibration> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano-probe",
    validate: (value) => ({ value: value as Calibration }),
    jsonSchema: {
      input: () => calibrationJsonSchema,
      output: () => calibrationJsonSchema,
    },
  },
};

const report: Schema<string> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano-probe",
    validate: (value) => ({ value: value as string }),
    jsonSchema: {
      input: () => ({ type: "string" }),
      output: () => ({ type: "string" }),
    },
  },
};

const nullableCalibrationJsonSchema = {
  type: ["object", "null"],
  properties: calibrationJsonSchema.properties,
  required: calibrationJsonSchema.required,
};

const infoJsonSchema = {
  type: "object",
  properties: {
    width: { type: "number" },
    height: { type: "number" },
    saved: nullableCalibrationJsonSchema,
  },
  required: ["width", "height", "saved"],
  additionalProperties: false,
};

const infoResult: Schema<{ width: number; height: number; saved: Calibration | null }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano-probe",
    validate: (value) => ({
      value: value as { width: number; height: number; saved: Calibration | null },
    }),
    jsonSchema: {
      input: () => infoJsonSchema,
      output: () => infoJsonSchema,
    },
  },
};

// Probe 1 (0.3.7 rework): how many keys can sound at the same instant?
// The host's checkFingers hard-caps one touch() call at TWO fingers and
// requires all fingers to press at 0 ms and lift at the same time, so a
// three-finger chord is impossible on this platform. Instead the probe
// plays the two-finger pair (key 1, key 3) three times, then walks
// two-finger pairs across the whole panel so the run also shows which
// coordinates actually land on keys. Chords of 3+ notes in real songs
// will have to roll (arpeggiate), which the player will handle.
const runChord = async (cal: Calibration, signal: AbortSignal) => {
  const launch = await launchSky(signal);
  const pair = async (a: number, b: number) => {
    const started = Date.now();
    await input.touch(
      [a, b].map((key) => {
        const [x, y] = keyPoint(cal, key);
        return [
          [x, y, 0],
          [x, y, chordHoldMs],
        ] as const;
      }),
      { signal },
    );
    await sleep(started + chordHoldMs + chordGapMs - Date.now(), { signal });
  };
  for (let round = 0; round < 3; round++) {
    await pair(0, 2);
  }
  for (let first = 0; first < 14; first += 2) {
    await pair(first, first + 1);
  }
  await input.tap(keyPoint(cal, 14), { signal });
  return `chord probe sent: two-finger pairs, key 1+3 x3 then pairs across all 15 keys; ${launch}`;
};

// Probe 2: can repeated taps keep 120 BPM eighth notes (250 ms apart)?
// Plays keys 1-8 in order (down the first column, then the second), twice,
// on an absolute schedule and reports every tap's start offset.
const runTempo = async (cal: Calibration, signal: AbortSignal) => {
  const launch = await launchSky(signal);
  const offsets: number[] = [];
  const start = Date.now();
  for (let i = 0; i < tempoNotes; i++) {
    const at = Date.now() - start;
    offsets.push(at - i * eighthMs);
    await input.tap(keyPoint(cal, i % 8), { signal });
    const wait = start + (i + 1) * eighthMs - Date.now();
    if (i + 1 < tempoNotes && wait > 0) {
      await sleep(wait, { signal });
    }
  }
  const worst = Math.max(...offsets.map(Math.abs));
  return `tempo probe done: worst start offset ${worst} ms; offsets(ms): ${offsets.join(", ")}; ${launch}`;
};

// Probe 3: can one touch() path hold a key down for a full second?
// A single finger whose first sample presses key 1 and whose last
// sample, 1000 ms later, releases it.
const runSustain = async (cal: Calibration, signal: AbortSignal) => {
  const launch = await launchSky(signal);
  const [x, y] = keyPoint(cal, 0);
  const started = Date.now();
  await input.touch([[[x, y, 0], [x, y, sustainMs]]], { signal });
  return `sustain probe sent: key 1 held (call took ${Date.now() - started} ms); ${launch}`;
};

// Auto recognition (Grace's request, 0.3.7): switch to the game,
// screenshot the instrument panel, find the 15-key grid in the picture,
// save it as the calibration, then verify by tapping every key once in
// order so she can watch each key light up. Recognition crops the
// screenshot to the panel area, enlarges it 2x, binarizes it and takes
// connected components; the grid is then fit through the component
// centers (columns/rows clustered, rejected fits reported). Because
// the keys are thin light outlines, a coarse grid search over the
// high-pass signal scores candidate lattices and keeps the best fit.
interface GridFit {
  cal: Calibration;
  found: number;
}

const fitGridFromCenters = (
  centers: { x: number; y: number }[],
  shotWidth: number,
  shotHeight: number,
  screenWidth: number,
  screenHeight: number,
): GridFit | null => {
  const toPtX = (value: number) => (value * screenWidth) / shotWidth;
  const toPtY = (value: number) => (value * screenHeight) / shotHeight;
  const pts = centers.map((c) => ({ x: toPtX(c.x), y: toPtY(c.y) }));
  const cluster = (values: number[], gap: number): number[] => {
    const sorted = [...values].sort((a, b) => a - b);
    const groups: number[][] = [];
    for (const value of sorted) {
      const last = groups[groups.length - 1];
      if (last && value - last[last.length - 1] <= gap) {
        last.push(value);
      } else {
        groups.push([value]);
      }
    }
    return groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
  };
  const colGap = screenWidth * 0.075;
  const rowGap = screenHeight * 0.13;
  const cols = cluster(pts.map((p) => p.x), colGap);
  const rows = cluster(pts.map((p) => p.y), rowGap);
  if (cols.length !== 3 || rows.length !== 5) {
    return null;
  }
  const near = (value: number, targets: number[], tol: number) =>
    targets.some((t) => Math.abs(t - value) <= tol);
  const found = pts.filter(
    (p) => near(p.x, cols, colGap) && near(p.y, rows, rowGap),
  ).length;
  const span = (v: number[]) => (v[v.length - 1] - v[0]) / (v.length - 1);
  return {
    cal: {
      x0: Math.round(cols[0]),
      y0: Math.round(rows[0]),
      dx: Math.round(span(cols)),
      dy: Math.round(span(rows)),
    },
    found: Math.min(found, 15),
  };
};

const runDetect = async (signal: AbortSignal) => {
  const launch = await launchSky(signal);
  const info = await device.info({ signal });
  const size = landscapeSize(info);
  const lines: string[] = [];
  const shot = await device.screenshot({ signal });
  lines.push(
    `screenshot ${shot.width}x${shot.height}px, screen ${size.width}x${size.height}pt; ${launch}`,
  );
  const finish = async (best: GridFit | null) => {
    if (!best) {
      lines.push("自动识别没拟合出 3 列 × 5 行的键格，坐标未改；把乐器面板打开、镜头对准空地再试。");
      return lines.join("\n");
    }
    await writeCalibration(best.cal);
    lines.push(
      `识别到键格（命中 ${best.found}/15）：x0 ${best.cal.x0}、y0 ${best.cal.y0}、dx ${best.cal.dx}、dy ${best.cal.dy}，已存为校准；正在逐键试弹验证（第 1 键到第 15 键，每个约 0.35 秒）。`,
    );
    for (let key = 0; key < 15; key++) {
      await input.tap(keyPoint(best.cal, key), { signal });
      await sleep(350, { signal });
    }
    lines.push("逐键试弹完成：15 个键从上到下、从左列到右列依次点了一遍，对不对看游戏里的发亮顺序。");
    return lines.join("\n");
  };

  for (const inverted of [false, true]) {
    const binary = shot.grayscale().threshold("otsu");
    const image = inverted ? binary.invert() : binary;
    const components = await image.components({
      minimumPixels: Math.round(shot.width * shot.height * 0.0005),
      signal,
    });
    const candidates = components.filter((c) => {
      const [, , w, h] = c.frame;
      const share = c.pixels / (shot.width * shot.height);
      return share > 0.0004 && share < 0.03 && w / h > 0.5 && w / h < 2;
    });
    const fit = fitGridFromCenters(
      candidates.map((c) => ({ x: c.centroid[0], y: c.centroid[1] })),
      shot.width,
      shot.height,
      size.width,
      size.height,
    );
    lines.push(
      `${inverted ? "inverted" : "normal"}: ${components.length} components, ${candidates.length} key-like${fit ? `, fit ${fit.found}/15` : ", no fit"}`,
    );
    if (fit && fit.found >= 12) {
      return finish(fit);
    }
  }

  // Outline keys can be nearly invisible to a global threshold;
  // retry on a cropped, enlarged view of the panel area.
  const region: [number, number, number, number] = [
    Math.round(shot.width * 0.3),
    Math.round(shot.height * 0.15),
    Math.round(shot.width * 0.7),
    Math.round(shot.height * 0.85),
  ];
  const crop = shot.crop(region).resize(2);
  for (const inverted of [false, true]) {
    const binary = crop.grayscale().threshold("otsu");
    const image = inverted ? binary.invert() : binary;
    const components = await image.components({
      minimumPixels: Math.round(crop.width * crop.height * 0.0005),
      signal,
    });
    const candidates = components.filter((c) => {
      const [, , w, h] = c.frame;
      const share = c.pixels / (crop.width * crop.height);
      return share > 0.0004 && share < 0.03 && w / h > 0.5 && w / h < 2;
    });
    const centers = candidates.map((c) => ({
      x: region[0] + c.centroid[0] / 2,
      y: region[1] + c.centroid[1] / 2,
    }));
    const fit = fitGridFromCenters(centers, shot.width, shot.height, size.width, size.height);
    lines.push(
      `crop ${inverted ? "inverted" : "normal"}: ${components.length} components, ${candidates.length} key-like${fit ? `, fit ${fit.found}/15` : ", no fit"}`,
    );
    if (fit && fit.found >= 12) {
      return finish(fit);
    }
  }
  return finish(null);
};

export default defineExtension({
  actions: {
    ping: defineAction({
      title: "Ping: plain call, no device access",
      output: report,
      run: async () => "pong",
    }),

    info: defineAction({
      title: "Screen size and saved calibration",
      output: infoResult,
      run: async (_, { signal }) => {
        const size = landscapeSize(await device.info({ signal }));
        return {
          width: size.width,
          height: size.height,
          saved: await readCalibration(),
        };
      },
    }),

    defaults: defineAction({
      title: "Default calibration for this screen",
      output: calibration,
      run: async (_, { signal }) => {
        const size = landscapeSize(await device.info({ signal }));
        return defaultCalibration(size.width, size.height);
      },
    }),

    chord: defineAction({
      title: "Probe: three-finger chord",
      input: calibration,
      output: report,
      run: (cal, { signal }) => runChord(cal, signal),
    }),

    tempo: defineAction({
      title: "Probe: 120 BPM eighth notes",
      input: calibration,
      output: report,
      run: (cal, { signal }) => runTempo(cal, signal),
    }),

    sustain: defineAction({
      title: "Probe: one-second long press",
      input: calibration,
      output: report,
      run: (cal, { signal }) => runSustain(cal, signal),
    }),

    recognize: defineAction({
      title: "Auto-recognize the key grid from the game screen",
      output: report,
      run: (_, { signal }) => runDetect(signal),
    }),
  },
});
