import * as device from "@swipt/api/device";
import * as input from "@swipt/api/input";
import type { Rect } from "@swipt/api";
import type { RasterImage } from "@swipt/api/image";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import {
  defaultCalibration,
  isPlausibleCalibration,
  keyPoint,
  type Calibration,
} from "./keys";
import {
  readCalibration,
  readNotifyUrl,
  writeCalibration,
  writeNotifyUrl,
} from "./storage";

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

// Auto recognition (Grace's request), fourth algorithm (0.4.0).
// 0.3.7's clustering fit failed on noise. 0.3.8's lattice search was
// worse: it reported a false 15/15 on a bogus grid (x0 86, y0 80,
// dx 93, dy 44 — dy smaller than one key) and SAVED it. The causes
// were a loose occupancy test over hundreds of noise candidates, an
// unbounded least-squares refinement, a wrong "measured" geometry
// (the panel is a landscape 5x3 grid, ~76 pt pitch — see keys.ts),
// and no human confirmation. 0.3.9 rebuilt the search on the true
// geometry and added the guards that still stand: cross-round
// stability, exclusive matching (one candidate serves one cell),
// uniform matched sizes, refinement clamped to the plausible
// window, storage self-heal for implausible saved values, and the
// fit is NEVER saved by this action — Grace watches the
// verification taps and confirms with "save this grid". That build
// scored a genuine 15/15 on her phone (314/89/76/73).
// 0.4.0 changes, per Grace ("manual calibration is too much
// trouble, delete it; make recognition work on every device"):
// - panel first: the translucent panel backdrop is one huge dark
//   blob; finding it bounds the search region and yields a prior
//   lattice from the panel's own proportions;
// - dual feature: a real key is a frame ring with a smaller symbol
//   (circle/diamond) concentric inside it; candidates with such a
//   partner win fit ties;
// - two attempts: attempt 1 stays near the prior; if it does not
//   reach 13/15, attempt 2 retries with fresh screenshots, wider
//   windows and extra fixed thresholds (0.35/0.65);
// - all geometry is fractional (steps, windows, dedupe radius), so
//   other screen sizes and screenshot scales search identically,
//   and a portrait screenshot is rotated to landscape first;
// - on success a push notification goes out (see pushNotify):
//   Grace is in the game, not on this page, when recognition ends;
// - the manual calibration section and its tapkey action are gone.
interface GridFit {
  cal: Calibration;
  found: number;
  /** How many of the matched candidates carry an inner symbol. */
  paired: number;
}

interface PoolEntry {
  x: number;
  y: number;
  /** Component frame size in points (keys are near-square). */
  w: number;
  h: number;
  /** How many distinct processing rounds saw this center. */
  rounds: number;
  /**
   * True when another candidate sits concentrically inside this one
   * at 25-65% of its width — the key's inner symbol (0.4.0).
   */
  paired: boolean;
}

/** A rectangle in screen points, used to bound hypothesis search. */
interface PtBand {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Per-screenshot geometry for one recognition attempt. */
interface ShotCtx {
  toPtX: (value: number) => number;
  toPtY: (value: number) => number;
  /** Crop rect (screenshot px) of the panel region or the fallback band. */
  regionRect: [number, number, number, number];
  regionLabel: string;
  band?: PtBand;
  panelPrior?: Calibration;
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
  wide: boolean,
  band?: PtBand,
): GridFit | null => {
  if (pool.length < 10) {
    return null;
  }
  const tolX = width * 0.032;
  const tolY = height * 0.055;
  const distToPrior = (cal: Calibration) =>
    Math.abs(cal.x0 - prior.x0) + Math.abs(cal.y0 - prior.y0) +
    Math.abs(cal.dx - prior.dx) * 2 + Math.abs(cal.dy - prior.dy) * 2;
  const pairedCount = (matched: (PoolEntry | null)[]): number =>
    matched.reduce((n, entry) => n + (entry && entry.paired ? 1 : 0), 0);
  const state: { best: GridFit | null } = { best: null };
  const seen = new Set<string>();
  const consider = (rawCal: Calibration) => {
    const cal: Calibration = {
      x0: Math.round(rawCal.x0),
      y0: Math.round(rawCal.y0),
      dx: Math.round(rawCal.dx),
      dy: Math.round(rawCal.dy),
    };
    const dedupeKey = `${cal.x0},${cal.y0},${cal.dx},${cal.dy}`;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    const matched = matchCells(pool, cal, tolX, tolY);
    const found = countMatched(matched);
    if (found < 10) {
      return;
    }
    if (sizeConsistency(matched) < 0.8) {
      return;
    }
    // Ties break toward fits whose matched candidates carry the
    // inner-symbol signature, then toward the prior.
    const paired = pairedCount(matched);
    const current = state.best;
    if (
      !current ||
      found > current.found ||
      (found === current.found && paired > current.paired) ||
      (found === current.found &&
        paired === current.paired &&
        distToPrior(cal) < distToPrior(current.cal))
    ) {
      state.best = { cal, found, paired };
    }
  };
  // (a) local search around the prior. Steps and windows are screen
  // fractions, so other sizes and screenshot scales search the same
  // way; the wide attempt trades step density for reach.
  const stepMul = wide ? 2 : 1;
  const xStep = width * 0.0054 * stepMul;
  const yStep = height * 0.0116 * stepMul;
  const x0Lo = prior.x0 - (wide ? width * 0.12 : width * 0.043);
  const x0Hi = prior.x0 + (wide ? width * 0.12 : width * 0.043);
  const y0Lo = prior.y0 - (wide ? height * 0.1 : height * 0.07);
  const y0Hi = prior.y0 + (wide ? height * 0.1 : height * 0.07);
  const dxLo = Math.max(
    width * 0.055,
    prior.dx - (wide ? width * 0.027 : width * 0.016),
  );
  const dxHi = Math.min(
    width * 0.115,
    prior.dx + (wide ? width * 0.027 : width * 0.016),
  );
  const dyLo = Math.max(
    height * 0.11,
    prior.dy - (wide ? height * 0.058 : height * 0.035),
  );
  const dyHi = Math.min(
    height * 0.24,
    prior.dy + (wide ? height * 0.058 : height * 0.035),
  );
  for (let x0 = x0Lo; x0 <= x0Hi; x0 += xStep) {
    for (let dx = dxLo; dx <= dxHi; dx += xStep) {
      for (let y0 = y0Lo; y0 <= y0Hi; y0 += yStep) {
        for (let dy = dyLo; dy <= dyHi; dy += yStep) {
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
    const seenAxis = new Set<string>();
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
          if (seenAxis.has(key)) {
            continue;
          }
          seenAxis.add(key);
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
  const inBand = pool.filter((c) =>
    band
      ? c.x > band.x0 && c.x < band.x1 && c.y > band.y0 && c.y < band.y1
      : c.x > width * 0.12 && c.x < width * 0.9 && c.y > height * 0.02 && c.y < height * 0.8,
  );
  const xs = axisHypotheses(
    inBand.map((c) => c.x),
    width * (wide ? 0.055 : 0.06),
    width * 0.115,
    5,
    tolX,
  );
  const ys = axisHypotheses(
    inBand.map((c) => c.y),
    height * (wide ? 0.11 : 0.12),
    height * 0.24,
    3,
    tolY,
  );
  for (const hx of xs) {
    for (const hy of ys) {
      consider({
        x0: hx.start,
        y0: hy.start,
        dx: hx.step,
        dy: hy.step,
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
    return { cal: refined, found: refinedFound, paired: pairedCount(refinedMatched) };
  }
  return winner;
};

/**
 * Recognition-success push (0.4.0). The host API has no notification,
 * vibration or sound call, so the only way to reach Grace while she
 * is in the game is a push service: the extension sends to her
 * Bark/ntfy address and the service delivers a real iOS banner.
 * Never throws; returns a short status string for the result text.
 */
const pushNotify = async (title: string, body: string): Promise<string> => {
  try {
    const url = (await readNotifyUrl()).trim();
    if (!url) {
      return "未设置通知";
    }
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      host = "";
    }
    const options: RequestInit = {};
    if (
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
    ) {
      options.signal = AbortSignal.timeout(5000);
    }
    let response: Response;
    if (host.includes("ntfy")) {
      // ntfy: POST the text to the topic URL. Its Title header only
      // takes ASCII, so the title rides as the body's first line.
      response = await fetch(url, {
        ...options,
        method: "POST",
        body: `${title}\n${body}`,
      });
    } else {
      // Bark-style: GET <address>/<title>/<body>.
      response = await fetch(
        `${url}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`,
        options,
      );
    }
    return response.ok ? "通知已发送" : `通知发送失败（HTTP ${response.status}）`;
  } catch (error) {
    return `通知发送失败（${String(error)}）`;
  }
};

const runDetect = async (signal: AbortSignal): Promise<RecognizeResult> => {
  const launch = await launchSky(signal);
  await sleep(400, { signal });
  const info = await device.info({ signal });
  const size = landscapeSize(info);
  const { cal: loadedPrior, healed } = await loadCalibration(size.width, size.height);
  const lines: string[] = [];
  if (healed) {
    lines.push("注意：之前存下的校准数值不合键尺寸（疑似误识别），已自动恢复为实测默认值。");
  }
  lines.push(`屏幕 ${size.width}x${size.height}pt；${launch}`);

  const succeed = async (fit: GridFit): Promise<RecognizeResult> => {
    const note = await pushNotify(
      "光遇弹琴探针：识别到了",
      `命中 ${fit.found}/15，正在逐键试弹：x0 ${fit.cal.x0}、y0 ${fit.cal.y0}、dx ${fit.cal.dx}、dy ${fit.cal.dy}`,
    );
    lines.push(
      `识别到键格（命中 ${fit.found}/15）：x0 ${fit.cal.x0}、y0 ${fit.cal.y0}、dx ${fit.cal.dx}、dy ${fit.cal.dy}。正在逐键试弹（第 1 键到第 15 键，逐行从左到右，每个约 0.35 秒）——先看发亮顺序对不对，这组坐标还没保存；试弹对了，回到本页点「保存识别到的坐标」。`,
    );
    if (note !== "未设置通知") {
      lines.push(`（${note}）`);
    }
    for (let key = 0; key < 15; key++) {
      await input.tap(keyPoint(fit.cal, key), { signal });
      await sleep(350, { signal });
    }
    lines.push("逐键试弹完成。");
    return { text: lines.join("\n"), fit: fit.cal };
  };

  const runAttempt = async (
    wide: boolean,
    tag: string,
  ): Promise<GridFit | null> => {
    const pool: PoolEntry[] = [];
    const raw: PoolEntry[] = [];
    let prior: Calibration = loadedPrior;
    let band: PtBand | undefined;
    let ctxCache: { key: string; ctx: ShotCtx } | null = null;

    const addToPool = (entry: PoolEntry) => {
      // Dedupe radius is a screen fraction now (about 6 pt on
      // Grace's phone), so denser screenshots merge the same way.
      const radius = size.width * 0.0065;
      const near = pool.find(
        (o) => Math.abs(o.x - entry.x) < radius && Math.abs(o.y - entry.y) < radius,
      );
      if (near) {
        near.rounds += 1;
      } else {
        pool.push(entry);
      }
    };

    const buildCtx = async (shot: RasterImage): Promise<ShotCtx> => {
      const toPtX = (value: number) =>
        Math.round((value * size.width) / shot.width);
      const toPtY = (value: number) =>
        Math.round((value * size.height) / shot.height);
      // Panel first: the translucent backdrop is a single huge dark
      // blob, far more stable than any key. Try both otsu polarities
      // and keep the largest geometrically plausible blob.
      let bestPanel: { frame: Rect; area: number } | null = null;
      const otsu = shot.grayscale().threshold("otsu");
      for (const inverted of [false, true]) {
        const mask = inverted ? otsu.invert() : otsu;
        const blobs = await mask.components({
          minimumPixels: Math.round(shot.width * shot.height * 0.02),
          signal,
        });
        for (const blob of blobs) {
          const [fx, fy, fw, fh] = blob.frame;
          const wf = fw / shot.width;
          const hf = fh / shot.height;
          if (wf < 0.28 || wf > 0.65 || hf < 0.3 || hf > 0.65) {
            continue;
          }
          const aspect = fw / fh;
          if (aspect < 1.2 || aspect > 2.6) {
            continue;
          }
          const cx = (fx + fw / 2) / shot.width;
          const cy = (fy + fh / 2) / shot.height;
          if (cx < 0.3 || cx > 0.7 || cy < 0.15 || cy > 0.65) {
            continue;
          }
          const area = fw * fh;
          if (!bestPanel || area > bestPanel.area) {
            bestPanel = { frame: blob.frame, area };
          }
        }
      }
      if (bestPanel) {
        const [fx, fy, fw, fh] = bestPanel.frame;
        const ex = Math.max(0, Math.round(fx - fw * 0.02));
        const ey = Math.max(0, Math.round(fy - fh * 0.02));
        const regionRect: [number, number, number, number] = [
          ex,
          ey,
          Math.min(Math.round(fw * 1.04), shot.width - ex),
          Math.min(Math.round(fh * 1.04), shot.height - ey),
        ];
        const px = toPtX(fx);
        const py = toPtY(fy);
        const pw = toPtX(fw);
        const ph = toPtY(fh);
        // The lattice sits inside the panel with fixed fractional
        // margins: key 1's center is inset from the panel's top-left,
        // and the pitches are fixed shares of the panel's size.
        const panelPrior: Calibration = {
          x0: Math.round(px + pw * 0.077),
          y0: Math.round(py + ph * 0.115),
          dx: Math.round(pw * 0.211),
          dy: Math.round(ph * 0.295),
        };
        lines.push(
          `${tag} 面板定位：找到（x ${px}、y ${py}、宽 ${pw}、高 ${ph} pt），推算起点 x0 ${panelPrior.x0}、y0 ${panelPrior.y0}、dx ${panelPrior.dx}、dy ${panelPrior.dy}${isPlausibleCalibration(panelPrior, size.width, size.height) ? "。" : "（不合键尺寸，改用保存的校准当起点）。"}`,
        );
        return {
          toPtX,
          toPtY,
          regionRect,
          regionLabel: "panel",
          band: { x0: px, y0: py, x1: px + pw, y1: py + ph },
          panelPrior,
        };
      }
      lines.push(`${tag} 面板定位：没找到明显的面板，按全图＋面板带找键。`);
      return {
        toPtX,
        toPtY,
        regionRect: [
          Math.round(shot.width * 0.12),
          Math.round(shot.height * 0.02),
          Math.round(shot.width * 0.8),
          Math.round(shot.height * 0.8),
        ],
        regionLabel: "band",
      };
    };

    const collectFrom = async (
      label: string,
      base: RasterImage,
      offsetX: number,
      offsetY: number,
      withUpscale: boolean,
      ctx: ShotCtx,
    ) => {
      const levels: { img: RasterImage; back: number; suffix: string }[] = [
        { img: base, back: 1, suffix: "" },
      ];
      if (withUpscale) {
        levels.push({ img: base.resize(2), back: 0.5, suffix: "@2x" });
      }
      for (const { img, back, suffix } of levels) {
        const gray = img.grayscale();
        const thresholds: { level: number | "otsu"; name: string }[] = [
          { level: "otsu", name: "otsu" },
        ];
        if (wide) {
          thresholds.push(
            { level: 0.35, name: "0.35" },
            { level: 0.65, name: "0.65" },
          );
        }
        for (const { level, name } of thresholds) {
          const binary = gray.threshold(level);
          for (const inverted of [false, true]) {
            const oriented = inverted ? binary.invert() : binary;
            const variants: { img: RasterImage; suffix: string }[] =
              level === "otsu"
                ? [
                    { img: oriented, suffix: "" },
                    { img: oriented.dilate(1), suffix: "+dilate" },
                  ]
                : [{ img: oriented, suffix: "" }];
            for (const variant of variants) {
              const components = await variant.img.components({
                minimumPixels: Math.max(
                  4,
                  Math.round(img.width * img.height * 0.0002),
                ),
                signal,
              });
              let kept = 0;
              for (const c of components) {
                const [, , w, h] = c.frame;
                const share = c.pixels / (img.width * img.height);
                if (
                  share <= 0.0003 ||
                  share >= 0.05 ||
                  w / h <= 0.4 ||
                  w / h >= 2.5
                ) {
                  continue;
                }
                kept += 1;
                const entry: PoolEntry = {
                  x: ctx.toPtX(offsetX + c.centroid[0] * back),
                  y: ctx.toPtY(offsetY + c.centroid[1] * back),
                  w: ctx.toPtX(w * back),
                  h: ctx.toPtY(h * back),
                  rounds: 1,
                  paired: false,
                };
                raw.push(entry);
                addToPool(entry);
              }
              lines.push(
                `${tag} ${label}${suffix} ${name}${inverted ? " inverted" : ""}${variant.suffix}: ${components.length} components, ${kept} key-like`,
              );
            }
          }
        }
      }
    };

    for (let s = 0; s < 2; s++) {
      if (s > 0) {
        await sleep(600, { signal });
      }
      let shot = await device.screenshot({ signal });
      let rotated = false;
      if (shot.height > shot.width) {
        // Portrait screenshot of a landscape game: rotate it upright
        // so all geometry below works in landscape coordinates.
        shot = shot.rotate(90);
        rotated = true;
      }
      const dims = `${shot.width}x${shot.height}`;
      if (!ctxCache || ctxCache.key !== dims) {
        lines.push(`${tag} 截图 ${dims}px${rotated ? "（竖屏，已旋转 90°）" : ""}。`);
        const ctx = await buildCtx(shot);
        ctxCache = { key: dims, ctx };
      }
      const ctx = ctxCache.ctx;
      if (s === 0) {
        if (
          ctx.panelPrior &&
          isPlausibleCalibration(ctx.panelPrior, size.width, size.height)
        ) {
          prior = ctx.panelPrior;
        }
        band = ctx.band;
      }
      await collectFrom(
        ctx.regionLabel,
        shot.crop(ctx.regionRect),
        ctx.regionRect[0],
        ctx.regionRect[1],
        true,
        ctx,
      );
      await collectFrom("full", shot, 0, 0, false, ctx);
    }

    // Dual feature: a real key is a frame ring with a smaller symbol
    // (circle/diamond) concentric inside it. Mark pool entries that
    // have such a partner among all raw candidates.
    for (const entry of pool) {
      const tol = Math.max(2, entry.w * 0.18);
      for (const other of raw) {
        if (other === entry) {
          continue;
        }
        if (
          Math.abs(other.x - entry.x) > tol ||
          Math.abs(other.y - entry.y) > tol
        ) {
          continue;
        }
        if (other.w >= entry.w * 0.25 && other.w <= entry.w * 0.65) {
          entry.paired = true;
          break;
        }
      }
    }
    const stable = pool.filter((entry) => entry.rounds >= 2);
    const pairedCount = pool.filter((entry) => entry.paired).length;
    lines.push(
      `${tag} 候选池 ${pool.length} 个，其中 ${stable.length} 个在至少两轮里都出现（稳定候选），${pairedCount} 个带内符号。`,
    );
    // Regression guard from 0.3.9: prefer the cross-round-stable
    // subset; fall back to the full pool when it cannot lock.
    let fit: GridFit | null = null;
    if (stable.length >= 10) {
      fit = fitLattice(stable, size.width, size.height, prior, wide, band);
    }
    if (!fit || fit.found < 12) {
      const fullFit = fitLattice(pool, size.width, size.height, prior, wide, band);
      if (fullFit && (!fit || fullFit.found > fit.found)) {
        fit = fullFit;
      }
    }
    return fit;
  };

  const first = await runAttempt(false, "第一轮");
  if (first && first.found >= 13) {
    return succeed(first);
  }
  lines.push(
    `第一轮最佳命中 ${first ? first.found : 0}/15，没到 13，自动换参数再认一轮。`,
  );
  const second = await runAttempt(true, "第二轮");
  const best = second && (!first || second.found > first.found) ? second : first;
  if (best && best.found >= 12) {
    return succeed(best);
  }
  lines.push(
    `自动识别没锁定键格（最佳格点命中 ${best ? best.found : 0}/15），坐标没改。换个背景干净点的地方、把面板打开等一秒再试。`,
  );
  return { text: lines.join("\n"), fit: null };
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

    setnotify: defineAction({
      title: "Set the notification address from the clipboard (Bark/ntfy)",
      output: report,
      run: async (_, { signal }) => {
        const text = ((await device.pasteboard({ signal })) ?? "").trim();
        if (!text) {
          return "剪贴板是空的：先在 Bark 或 ntfy 里复制你的推送地址，再点这个按钮。";
        }
        let parsed: URL | null = null;
        try {
          parsed = new URL(text);
        } catch {
          parsed = null;
        }
        const accepted =
          parsed !== null &&
          parsed.protocol === "https:" &&
          (parsed.hostname === "api.day.app" ||
            parsed.hostname === "ntfy.sh" ||
            parsed.hostname.endsWith(".ntfy.sh") ||
            text.includes("day.app"));
        if (!parsed || !accepted) {
          return `剪贴板里的内容不像推送地址（要以 https:// 开头，Bark 或 ntfy 的地址）。读到的是：${text.slice(0, 60)}`;
        }
        await writeNotifyUrl(text.replace(/\/+$/, ""));
        const test = await pushNotify(
          "光遇弹琴探针",
          "通知设置好了：以后识别成功会像这样通知你。",
        );
        if (test === "通知已发送") {
          return "通知地址已保存：以后识别成功会发一条系统通知到这台手机。已发送测试通知，看手机顶部有没有横幅。";
        }
        return `通知地址已保存：以后识别成功会发一条系统通知到这台手机。发送失败：${test.replace(/^通知发送失败/, "")} — 地址先存下了。`;
      },
    }),

    clearnotify: defineAction({
      title: "Turn recognition notifications off",
      output: report,
      run: async () => {
        await writeNotifyUrl("");
        return "通知已关闭。";
      },
    }),
  },
});
