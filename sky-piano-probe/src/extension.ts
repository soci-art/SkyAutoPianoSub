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

// Auto recognition (Grace's request). 0.3.7 shipped a clustering fit
// that demanded the candidate centers group into exactly 3 columns and
// 5 rows; on her device the candidates were there (up to 63 key-like)
// but scene noise chained the groups together and every round failed.
// 0.3.8 replaces it with a lattice search: candidate centers from all
// rounds (normal / inverted / dilated / cropped) are pooled, then the
// best 3x5 lattice is found by (a) a local search around the prior
// calibration (the measured defaults, or the last saved one) and (b) a
// global axis search from candidate pairs. A lattice wins only when at
// least 12 of its 15 cells have a candidate center nearby; the winner
// is refined against the assigned centers, saved as the calibration,
// and verified by tapping all 15 keys in order.
interface GridFit {
  cal: Calibration;
  found: number;
}

type Center = { x: number; y: number };

const dedupeCenters = (centers: Center[], minDist: number): Center[] => {
  const out: Center[] = [];
  for (const c of centers) {
    if (!out.some((o) => Math.abs(o.x - c.x) < minDist && Math.abs(o.y - c.y) < minDist)) {
      out.push(c);
    }
  }
  return out;
};

const occupiedCells = (
  centers: Center[],
  cal: Calibration,
  tolX: number,
  tolY: number,
): number => {
  let found = 0;
  for (let key = 0; key < 15; key++) {
    const [x, y] = keyPoint(cal, key);
    if (centers.some((c) => Math.abs(c.x - x) <= tolX && Math.abs(c.y - y) <= tolY)) {
      found++;
    }
  }
  return found;
};

const refineLattice = (centers: Center[], cal: Calibration, tolX: number, tolY: number): Calibration => {
  const fitAxis = (
    assigned: { index: number; value: number }[],
    fallbackStart: number,
    fallbackStep: number,
  ): { start: number; step: number } => {
    const groups = new Map<number, number[]>();
    for (const a of assigned) {
      const list = groups.get(a.index) ?? [];
      list.push(a.value);
      groups.set(a.index, list);
    }
    const means = [...groups.entries()].map(([index, values]) => ({
      index,
      value: values.reduce((a, b) => a + b, 0) / values.length,
    }));
    if (means.length < 2) {
      return { start: fallbackStart, step: fallbackStep };
    }
    const n = means.length;
    const meanI = means.reduce((a, m) => a + m.index, 0) / n;
    const meanV = means.reduce((a, m) => a + m.value, 0) / n;
    let num = 0;
    let den = 0;
    for (const m of means) {
      num += (m.index - meanI) * (m.value - meanV);
      den += (m.index - meanI) * (m.index - meanI);
    }
    if (den === 0) {
      return { start: fallbackStart, step: fallbackStep };
    }
    const step = num / den;
    return { start: meanV - step * meanI, step };
  };
  const colAssigned: { index: number; value: number }[] = [];
  const rowAssigned: { index: number; value: number }[] = [];
  for (const c of centers) {
    const col = Math.round((c.x - cal.x0) / cal.dx);
    const row = Math.round((c.y - cal.y0) / cal.dy);
    if (col < 0 || col > 2 || row < 0 || row > 4) {
      continue;
    }
    if (Math.abs(c.x - (cal.x0 + col * cal.dx)) <= tolX) {
      colAssigned.push({ index: col, value: c.x });
    }
    if (Math.abs(c.y - (cal.y0 + row * cal.dy)) <= tolY) {
      rowAssigned.push({ index: row, value: c.y });
    }
  }
  const fx = fitAxis(colAssigned, cal.x0, cal.dx);
  const fy = fitAxis(rowAssigned, cal.y0, cal.dy);
  return {
    x0: Math.round(fx.start),
    y0: Math.round(fy.start),
    dx: Math.round(fx.step),
    dy: Math.round(fy.step),
  };
};

const fitLattice = (
  rawCenters: Center[],
  width: number,
  height: number,
  prior: Calibration,
): GridFit | null => {
  const centers = dedupeCenters(rawCenters, 6);
  if (centers.length < 10) {
    return null;
  }
  const tolX = width * 0.035;
  const tolY = height * 0.06;
  const distToPrior = (cal: Calibration) =>
    Math.abs(cal.x0 - prior.x0) + Math.abs(cal.y0 - prior.y0) +
    Math.abs(cal.dx - prior.dx) * 2 + Math.abs(cal.dy - prior.dy) * 2;
  const state: { best: GridFit | null } = { best: null };
  const consider = (cal: Calibration) => {
    const found = occupiedCells(centers, cal, tolX, tolY);
    if (found < 10) {
      return;
    }
    const current = state.best;
    if (
      !current ||
      found > current.found ||
      (found === current.found && distToPrior(cal) < distToPrior(current.cal))
    ) {
      state.best = { cal, found };
    }
  };
  // (a) local search around the prior
  for (let x0 = prior.x0 - 36; x0 <= prior.x0 + 36; x0 += 6) {
    for (let dx = prior.dx - 18; dx <= prior.dx + 18; dx += 6) {
      for (let y0 = prior.y0 - 36; y0 <= prior.y0 + 36; y0 += 6) {
        for (let dy = prior.dy - 18; dy <= prior.dy + 18; dy += 6) {
          consider({ x0, y0, dx, dy });
        }
      }
    }
  }
  // (b) global axis search: hypothesize (start, step) pairs from
  // candidate values on each axis, score by covered candidates, then
  // combine the best hypotheses into full lattices.
  const axisHypotheses = (
    values: number[],
    stepMin: number,
    stepMax: number,
    count: number,
    tol: number,
  ): { start: number; step: number; score: number }[] => {
    const out: { start: number; step: number; score: number }[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < values.length; i++) {
      for (let j = 0; j < values.length; j++) {
        if (i === j) {
          continue;
        }
        for (const divisor of [1, 2]) {
          const step = (values[j] - values[i]) / divisor;
          if (step < stepMin || step > stepMax) {
            continue;
          }
          const start = values[i];
          const key = `${Math.round(start)},${Math.round(step)}`;
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          let score = 0;
          for (const v of values) {
            const idx = Math.round((v - start) / step);
            if (idx >= 0 && idx < count && Math.abs(v - (start + idx * step)) <= tol) {
              score++;
            }
          }
          out.push({ start, step, score });
        }
      }
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 12);
  };
  const inBand = centers.filter(
    (c) => c.x > width * 0.3 && c.y > height * 0.2 && c.y < height * 1.15,
  );
  const xs = axisHypotheses(inBand.map((c) => c.x), width * 0.1, width * 0.2, 3, tolX);
  const ys = axisHypotheses(inBand.map((c) => c.y), height * 0.18, height * 0.32, 5, tolY);
  for (const hx of xs) {
    for (const hy of ys) {
      consider({
        x0: Math.round(hx.start),
        y0: Math.round(hy.start),
        dx: Math.round(hx.step),
        dy: Math.round(hy.step),
      });
    }
  }
  const winner = state.best;
  if (!winner) {
    return null;
  }
  if (winner.found < 12) {
    // Report the best effort so the caller can show the hit count;
    // the caller decides whether it is good enough to save.
    return winner;
  }
  const refined = refineLattice(centers, winner.cal, tolX, tolY);
  const refinedFound = occupiedCells(centers, refined, tolX, tolY);
  return refinedFound >= winner.found ? { cal: refined, found: refinedFound } : winner;
};

const runDetect = async (signal: AbortSignal) => {
  const launch = await launchSky(signal);
  await sleep(400, { signal });
  const info = await device.info({ signal });
  const size = landscapeSize(info);
  const prior = (await readCalibration()) ?? defaultCalibration(size.width, size.height);
  const lines: string[] = [];
  const shot = await device.screenshot({ signal });
  lines.push(
    `screenshot ${shot.width}x${shot.height}px, screen ${size.width}x${size.height}pt; ${launch}`,
  );
  const toPt = (value: number, axis: "x" | "y") =>
    Math.round(
      (value * (axis === "x" ? size.width : size.height)) /
        (axis === "x" ? shot.width : shot.height),
    );
  const pool: Center[] = [];
  const collect = async (
    label: string,
    image: Awaited<ReturnType<typeof device.screenshot>>,
    offsetX: number,
    offsetY: number,
    scaleBack: number,
  ) => {
    for (const inverted of [false, true]) {
      const binary = image.grayscale().threshold("otsu");
      const variants: [string, typeof binary][] = [
        ["plain", inverted ? binary.invert() : binary],
        ["dilated", (inverted ? binary.invert() : binary).dilate(1)],
      ];
      for (const [variantName, variant] of variants) {
        const components = await variant.components({
          minimumPixels: Math.round(image.width * image.height * 0.0002),
          signal,
        });
        const candidates = components.filter((c) => {
          const [, , w, h] = c.frame;
          const share = c.pixels / (image.width * image.height);
          return share > 0.0003 && share < 0.05 && w / h > 0.4 && w / h < 2.5;
        });
        for (const c of candidates) {
          pool.push({
            x: toPt(offsetX + c.centroid[0] * scaleBack, "x"),
            y: toPt(offsetY + c.centroid[1] * scaleBack, "y"),
          });
        }
        lines.push(
          `${label} ${inverted ? "inverted" : "normal"}${variantName === "dilated" ? "+dilate" : ""}: ${components.length} components, ${candidates.length} key-like`,
        );
      }
    }
  };
  await collect("full", shot, 0, 0, 1);
  const region: [number, number, number, number] = [
    Math.round(shot.width * 0.3),
    Math.round(shot.height * 0.15),
    Math.round(shot.width * 0.7),
    Math.round(shot.height * 0.85),
  ];
  const crop = shot.crop(region).resize(2);
  await collect("crop", crop, region[0], region[1], 0.5);

  const fit = fitLattice(pool, size.width, size.height, prior);
  if (!fit || fit.found < 12) {
    lines.push(
      `自动识别仍没锁定键格（候选池 ${pool.length} 个，最佳格点命中 ${fit ? fit.found : 0}/15），坐标未改。把面板打开、找纯色背景再试；或把这几行数字发我。`,
    );
    return lines.join("\n");
  }
  await writeCalibration(fit.cal);
  lines.push(
    `识别到键格（命中 ${fit.found}/15）：x0 ${fit.cal.x0}、y0 ${fit.cal.y0}、dx ${fit.cal.dx}、dy ${fit.cal.dy}，已存为校准；正在逐键试弹验证（第 1 键到第 15 键，每个约 0.35 秒）。`,
  );
  for (let key = 0; key < 15; key++) {
    await input.tap(keyPoint(fit.cal, key), { signal });
    await sleep(350, { signal });
  }
  lines.push("逐键试弹完成：15 个键从左列最上面往下、逐列点了一遍，对不对看游戏里的发亮顺序。");
  return lines.join("\n");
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
