import * as device from "@swipt/api/device";
import * as input from "@swipt/api/input";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import {
  defaultCalibration,
  isPlausibleCalibration,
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

const infoResult: Schema<{ width: number; height: number; saved: Calibration | null; healed?: boolean }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano-probe",
    validate: (value) => ({
      value: value as { width: number; height: number; saved: Calibration | null; healed?: boolean },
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
// Plays keys 1-8 in order (across the top row, then the middle row), twice,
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

// Auto recognition (Grace's request), third algorithm (0.3.9,
// plan A+B approved by Grace). 0.3.7's clustering fit failed on
// noise; 0.3.8's lattice search was worse: it reported a false
// 15/15 on a bogus grid (x0 86, y0 80, dx 93, dy 44) and SAVED it.
// Post-mortem, three stacked causes: (1) the "measured" geometry it
// searched around was itself wrong — the panel is a landscape 5x3
// grid with ~76 pt pitch (see keys.ts), outside 0.3.8's step ranges,
// so the true lattice was never in the search space; (2) with
// hundreds of pooled noise candidates and a loose occupancy test,
// some lattice always fills all 15 cells; (3) the least-squares
// refinement had no bounds and dragged dy to 44, and the result was
// written to storage with no human confirmation.
// 0.3.9 guards, per the approved plan:
// - search ranges rebuilt around the true key size;
// - a candidate center must be seen by at least two different
//   processing rounds to count (cross-round stability);
// - occupancy matching is exclusive: one candidate serves one cell;
// - matched candidates must agree on size (real keys are uniform);
// - refinement is clamped to the plausible window and near the
//   coarse fit;
// - the fit is NEVER saved by the action: it is returned to the page
//   and only the explicit "save this grid" button writes it, after
//   Grace has watched the verification taps.
// A plausible-window check also heals storage: a saved calibration
// outside the window (like the bogus 86/80/93/44) is replaced by the
// measured defaults the next time it is read through loadCalibration.
interface GridFit {
  cal: Calibration;
  found: number;
}

interface PoolEntry {
  x: number;
  y: number;
  /** Component frame size in points (keys are near-square). */
  w: number;
  h: number;
  /** How many distinct processing rounds saw this center. */
  rounds: number;
}

interface RecognizeResult {
  text: string;
  fit: Calibration | null;
}

const recognizeResultSchema: Schema<RecognizeResult> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano-probe",
    validate: (value) => ({ value: value as RecognizeResult }),
    jsonSchema: {
      input: () => ({ type: "string" }),
      output: () => ({
        type: "object",
        properties: {
          text: { type: "string" },
          fit: nullableCalibrationJsonSchema,
        },
        required: ["text", "fit"],
        additionalProperties: false,
      }),
    },
  },
};

const tapKeyJsonSchema = {
  type: "object",
  properties: {
    cal: calibrationJsonSchema,
    key: { type: "number" },
  },
  required: ["cal", "key"],
  additionalProperties: false,
};

const tapKeyInput: Schema<{ cal: Calibration; key: number }> = {
  "~standard": {
    version: 1,
    vendor: "sky-piano-probe",
    validate: (value) => ({ value: value as { cal: Calibration; key: number } }),
    jsonSchema: {
      input: () => tapKeyJsonSchema,
      output: () => tapKeyJsonSchema,
    },
  },
};

/** Read the saved calibration; heal it if it is implausible. */
const loadCalibration = async (
  width: number,
  height: number,
): Promise<{ cal: Calibration; healed: boolean }> => {
  const saved = await readCalibration();
  if (saved && isPlausibleCalibration(saved, width, height)) {
    return { cal: saved, healed: false };
  }
  const fallback = defaultCalibration(width, height);
  if (saved) {
    await writeCalibration(fallback);
    return { cal: fallback, healed: true };
  }
  return { cal: fallback, healed: false };
};

/**
 * Exclusive greedy matching: each grid cell claims the nearest
 * still-unused candidate within tolerance; a candidate can serve
 * only one cell. Returns the matched entries in key order (null for
 * unclaimed cells).
 */
const matchCells = (
  pool: PoolEntry[],
  cal: Calibration,
  tolX: number,
  tolY: number,
): (PoolEntry | null)[] => {
  const used = new Set<PoolEntry>();
  const matched: (PoolEntry | null)[] = [];
  for (let key = 0; key < 15; key++) {
    const [x, y] = keyPoint(cal, key);
    let bestEntry: PoolEntry | null = null;
    let bestDist = Infinity;
    for (const entry of pool) {
      if (used.has(entry)) {
        continue;
      }
      const dx = Math.abs(entry.x - x);
      const dy = Math.abs(entry.y - y);
      if (dx <= tolX && dy <= tolY) {
        const dist = dx * dx + dy * dy;
        if (dist < bestDist) {
          bestDist = dist;
          bestEntry = entry;
        }
      }
    }
    if (bestEntry) {
      used.add(bestEntry);
    }
    matched.push(bestEntry);
  }
  return matched;
};

const countMatched = (matched: (PoolEntry | null)[]): number =>
  matched.filter((entry) => entry !== null).length;

/** Real keys are all the same size; noise blobs are not. */
const sizeConsistency = (matched: (PoolEntry | null)[]): number => {
  const sizes = matched
    .filter((entry): entry is PoolEntry => entry !== null)
    .map((entry) => entry.w);
  if (sizes.length === 0) {
    return 0;
  }
  const sorted = [...sizes].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const consistent = sizes.filter(
    (w) => Math.abs(w - median) <= median * 0.35,
  ).length;
  return consistent / sizes.length;
};

const refineLattice = (
  matched: (PoolEntry | null)[],
  cal: Calibration,
  width: number,
  height: number,
): Calibration => {
  const axis = (
    values: { index: number; value: number }[],
    start: number,
    step: number,
    stepMin: number,
    stepMax: number,
  ): { start: number; step: number } => {
    const groups = new Map<number, number[]>();
    for (const v of values) {
      const list = groups.get(v.index) ?? [];
      list.push(v.value);
      groups.set(v.index, list);
    }
    const means = [...groups.entries()].map(([index, list]) => ({
      index,
      value: list.reduce((a, b) => a + b, 0) / list.length,
    }));
    if (means.length < 2) {
      return { start, step };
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
      return { start, step };
    }
    const rawStep = num / den;
    const clampedStep = Math.min(
      Math.max(rawStep, step * 0.88, stepMin),
      step * 1.12,
      stepMax,
    );
    return { start: meanV - clampedStep * meanI, step: clampedStep };
  };
  const colValues: { index: number; value: number }[] = [];
  const rowValues: { index: number; value: number }[] = [];
  matched.forEach((entry, key) => {
    if (!entry) {
      return;
    }
    colValues.push({ index: key % 5, value: entry.x });
    rowValues.push({ index: Math.floor(key / 5), value: entry.y });
  });
  const fx = axis(colValues, cal.x0, cal.dx, width * 0.055, width * 0.115);
  const fy = axis(rowValues, cal.y0, cal.dy, height * 0.11, height * 0.24);
  const refined: Calibration = {
    x0: Math.round(fx.start),
    y0: Math.round(fy.start),
    dx: Math.round(fx.step),
    dy: Math.round(fy.step),
  };
  return isPlausibleCalibration(refined, width, height) ? refined : cal;
};

const fitLattice = (
  pool: PoolEntry[],
  width: number,
  height: number,
  prior: Calibration,
): GridFit | null => {
  if (pool.length < 10) {
    return null;
  }
  const tolX = width * 0.032;
  const tolY = height * 0.055;
  const distToPrior = (cal: Calibration) =>
    Math.abs(cal.x0 - prior.x0) + Math.abs(cal.y0 - prior.y0) +
    Math.abs(cal.dx - prior.dx) * 2 + Math.abs(cal.dy - prior.dy) * 2;
  const state: { best: GridFit | null } = { best: null };
  const consider = (cal: Calibration) => {
    const matched = matchCells(pool, cal, tolX, tolY);
    const found = countMatched(matched);
    if (found < 10) {
      return;
    }
    if (sizeConsistency(matched) < 0.8) {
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
  // (a) local search around the prior, steps in the true size range
  for (let x0 = prior.x0 - 40; x0 <= prior.x0 + 40; x0 += 5) {
    for (let dx = Math.max(55, prior.dx - 15); dx <= prior.dx + 15; dx += 5) {
      for (let y0 = prior.y0 - 30; y0 <= prior.y0 + 30; y0 += 5) {
        for (let dy = Math.max(45, prior.dy - 15); dy <= prior.dy + 15; dy += 5) {
          consider({ x0, y0, dx, dy });
        }
      }
    }
  }
  // (b) global axis search from candidate pairs, same true ranges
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
        for (const divisor of [1, 2, 3, 4]) {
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
    return out.sort((a, b) => b.score - a.score).slice(0, 10);
  };
  const inBand = pool.filter(
    (c) => c.x > width * 0.12 && c.x < width * 0.9 && c.y > height * 0.02 && c.y < height * 0.8,
  );
  const xs = axisHypotheses(inBand.map((c) => c.x), width * 0.06, width * 0.11, 5, tolX);
  const ys = axisHypotheses(inBand.map((c) => c.y), height * 0.12, height * 0.23, 3, tolY);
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
    return winner;
  }
  const matched = matchCells(pool, winner.cal, tolX, tolY);
  const refined = refineLattice(matched, winner.cal, width, height);
  const refinedMatched = matchCells(pool, refined, tolX, tolY);
  const refinedFound = countMatched(refinedMatched);
  if (refinedFound >= winner.found && sizeConsistency(refinedMatched) >= 0.8) {
    return { cal: refined, found: refinedFound };
  }
  return winner;
};

const runDetect = async (signal: AbortSignal): Promise<RecognizeResult> => {
  const launch = await launchSky(signal);
  await sleep(400, { signal });
  const info = await device.info({ signal });
  const size = landscapeSize(info);
  const { cal: prior, healed } = await loadCalibration(size.width, size.height);
  const lines: string[] = [];
  if (healed) {
    lines.push("注意：之前存下的校准数值不合键尺寸（疑似误识别），已自动恢复为实测默认值。");
  }
  const shot = await device.screenshot({ signal });
  lines.push(
    `screenshot ${shot.width}x${shot.height}px, screen ${size.width}x${size.height}pt; ${launch}`,
  );
  const toPt = (value: number, axis: "x" | "y") =>
    Math.round(
      (value * (axis === "x" ? size.width : size.height)) /
        (axis === "x" ? shot.width : shot.height),
    );
  const pool: PoolEntry[] = [];
  const addToPool = (entry: PoolEntry) => {
    const near = pool.find(
      (o) => Math.abs(o.x - entry.x) < 6 && Math.abs(o.y - entry.y) < 6,
    );
    if (near) {
      near.rounds += 1;
    } else {
      pool.push(entry);
    }
  };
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
          const [, , w, h] = c.frame;
          addToPool({
            x: toPt(offsetX + c.centroid[0] * scaleBack, "x"),
            y: toPt(offsetY + c.centroid[1] * scaleBack, "y"),
            w: toPt(w * scaleBack, "x"),
            h: toPt(h * scaleBack, "y"),
            rounds: 1,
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
    Math.round(shot.width * 0.15),
    Math.round(shot.height * 0.02),
    Math.round(shot.width * 0.75),
    Math.round(shot.height * 0.78),
  ];
  const crop = shot.crop(region).resize(2);
  await collect("crop", crop, region[0], region[1], 0.5);

  const stable = pool.filter((entry) => entry.rounds >= 2);
  lines.push(`候选池 ${pool.length} 个，其中 ${stable.length} 个在至少两轮里都出现（稳定候选）。`);
  const fitPool = stable.length >= 10 ? stable : pool;
  const fit = fitLattice(fitPool, size.width, size.height, prior);
  if (!fit || fit.found < 12) {
    lines.push(
      `自动识别没锁定键格（最佳格点命中 ${fit ? fit.found : 0}/15），坐标未改。可以换个干净背景再试，或用下面的手动校准对准。`,
    );
    return { text: lines.join("\n"), fit: null };
  }
  lines.push(
    `识别到键格（命中 ${fit.found}/15）：x0 ${fit.cal.x0}、y0 ${fit.cal.y0}、dx ${fit.cal.dx}、dy ${fit.cal.dy}。正在逐键试弹（第 1 键到第 15 键，逐行从左到右，每个约 0.35 秒）——先看发亮顺序对不对，这组坐标还没保存；试弹对了，回到本页点「保存识别到的坐标」。`,
  );
  for (let key = 0; key < 15; key++) {
    await input.tap(keyPoint(fit.cal, key), { signal });
    await sleep(350, { signal });
  }
  lines.push("逐键试弹完成。");
  return { text: lines.join("\n"), fit: fit.cal };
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
        const { cal, healed } = await loadCalibration(size.width, size.height);
        return {
          width: size.width,
          height: size.height,
          saved: cal,
          healed,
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
      output: recognizeResultSchema,
      run: (_, { signal }) => runDetect(signal),
    }),

    tapkey: defineAction({
      title: "Tap one key with a given calibration (manual calibration)",
      input: tapKeyInput,
      output: report,
      run: async ({ cal, key }, { signal }) => {
        const launch = await launchSky(signal);
        const index = Math.min(14, Math.max(0, Math.round(key)));
        await input.tap(keyPoint(cal, index), { signal });
        return `已试弹第 ${index + 1} 键（坐标 ${keyPoint(cal, index).join(", ")}）；${launch}`;
      },
    }),

    savecal: defineAction({
      title: "Save a calibration confirmed by the user",
      input: calibration,
      output: report,
      run: async (cal, { signal }) => {
        const size = landscapeSize(await device.info({ signal }));
        if (!isPlausibleCalibration(cal, size.width, size.height)) {
          return `这组数值不合键尺寸，没保存：x0 ${cal.x0}、y0 ${cal.y0}、dx ${cal.dx}、dy ${cal.dy}`;
        }
        const clean: Calibration = {
          x0: Math.round(cal.x0),
          y0: Math.round(cal.y0),
          dx: Math.round(cal.dx),
          dy: Math.round(cal.dy),
        };
        await writeCalibration(clean);
        return `校准已保存：x0 ${clean.x0}、y0 ${clean.y0}、dx ${clean.dx}、dy ${clean.dy}`;
      },
    }),
  },
});
