import * as device from "@swipt/api/device";
import * as input from "@swipt/api/input";
import { defineAction, defineExtension, type Schema } from "@swipt/api/swiplet";

import {
  defaultCalibration,
  keyPoint,
  type Calibration,
} from "./keys";
import { readCalibration } from "./storage";

/** Seconds the user gets to switch to Sky and open the instrument. */
const countdownMs = 6_000;
/** A chord finger stays down this long: first sample presses, last releases. */
const chordHoldMs = 350;
const chordGapMs = 700;
/** 120 BPM eighth notes: one note every 250 ms. */
const eighthMs = 250;
const tempoNotes = 16;
/** The long-press probe holds one key for this long. */
const sustainMs = 1_000;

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

const countdown = async (signal: AbortSignal) => {
  await sleep(countdownMs, { signal });
};

export default defineExtension({
  actions: {
    info: defineAction({
      title: "Screen size and saved calibration",
      output: infoResult,
      run: async (_, { signal }) => {
        const { screen } = await device.info({ signal });
        return {
          width: screen.width,
          height: screen.height,
          saved: await readCalibration(),
        };
      },
    }),

    defaults: defineAction({
      title: "Default calibration for this screen",
      output: calibration,
      run: async (_, { signal }) => {
        const { screen } = await device.info({ signal });
        return defaultCalibration(screen.width, screen.height);
      },
    }),

    // Probe 1: can one touch() call press several keys at the same instant?
    // Plays a 1-3-5 chord (keys 0, 2, 4) twice, each finger's path starts at
    // ms 0 (press) and ends at ms 350 (release).
    chord: defineAction({
      title: "Probe: three-finger chord",
      input: calibration,
      output: report,
      run: async (cal, { signal }) => {
        await countdown(signal);
        const keys = [0, 2, 4];
        for (let round = 0; round < 2; round++) {
          const started = Date.now();
          await input.touch(
            keys.map((key) => {
              const [x, y] = keyPoint(cal, key);
              return [
                [x, y, 0],
                [x, y, chordHoldMs],
              ] as const;
            }),
            { signal },
          );
          if (round === 0) {
            await sleep(started + chordHoldMs + chordGapMs - Date.now(), {
              signal,
            });
          }
        }
        return "chord probe sent: keys 1/3/5 together, twice";
      },
    }),

    // Probe 2: can repeated taps keep 120 BPM eighth notes (250 ms apart)?
    // Plays keys 1-8 ascending, twice, on an absolute schedule and reports
    // the measured start time of every tap against its ideal time.
    tempo: defineAction({
      title: "Probe: 120 BPM eighth notes",
      input: calibration,
      output: report,
      run: async (cal, { signal }) => {
        await countdown(signal);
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
        return `tempo probe done: worst start offset ${worst} ms; offsets(ms): ${offsets.join(", ")}`;
      },
    }),

    // Probe 4 (feasibility only): can the key grid be found automatically
    // from a screenshot? Takes a screenshot of whatever is on screen after
    // the countdown, binarizes it both ways, and reports the connected
    // components that look like keys (similar size, roughly square). It
    // never taps anything; the reported centroids show whether a real
    // auto-calibration could work on this device and instrument.
    detect: defineAction({
      title: "Probe: auto-detect keys from a screenshot",
      output: report,
      run: async (_, { signal }) => {
        await countdown(signal);
        const { screen } = await device.info({ signal });
        const shot = await device.screenshot({ signal });
        const toPoints = (value: number, axis: "x" | "y") =>
          Math.round(
            (value * (axis === "x" ? screen.width : screen.height)) /
              (axis === "x" ? shot.width : shot.height),
          );
        const area = shot.width * shot.height;
        const lines: string[] = [
          `screenshot ${shot.width}x${shot.height}px, screen ${screen.width}x${screen.height}pt`,
        ];
        for (const inverted of [false, true]) {
          const binary = shot.grayscale().threshold("otsu");
          const image = inverted ? binary.invert() : binary;
          const components = await image.components({
            minimumPixels: Math.round(area * 0.0005),
            signal,
          });
          const keys = components
            .filter((c) => {
              const [, , w, h] = c.frame;
              const share = c.pixels / area;
              return share > 0.001 && share < 0.03 && w / h > 0.5 && w / h < 2;
            })
            .sort((a, b) => a.centroid[1] - b.centroid[1] || a.centroid[0] - b.centroid[0]);
          lines.push(
            `${inverted ? "inverted" : "normal"}: ${components.length} components, ${keys.length} key-like`,
          );
          if (keys.length > 0 && keys.length <= 40) {
            lines.push(
              "centers(pt): " +
                keys
                  .map(
                    (c) =>
                      `${toPoints(c.centroid[0], "x")},${toPoints(c.centroid[1], "y")}`,
                  )
                  .join(" "),
            );
          }
        }
        return lines.join("\n");
      },
    }),

    // Probe 3: can one touch() path hold a key down for a full second?
    // A single finger whose first sample presses key 1 and whose last
    // sample, 1000 ms later, releases it.
    sustain: defineAction({
      title: "Probe: one-second long press",
      input: calibration,
      output: report,
      run: async (cal, { signal }) => {
        await countdown(signal);
        const [x, y] = keyPoint(cal, 0);
        const started = Date.now();
        await input.touch([[[x, y, 0], [x, y, sustainMs]]], { signal });
        return `sustain probe sent: key 1 held (call took ${Date.now() - started} ms)`;
      },
    }),
  },
});
