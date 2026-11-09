import {
  Button,
  Form,
  HStack,
  Host,
  NavigationStack,
  ProgressView,
  Section,
  Spacer,
  Text,
  TextField,
  Toolbar,
  ToolbarItem,
} from "@expo/ui/swift-ui";
import {
  disabled,
  keyboardType,
  navigationTitle,
} from "@expo/ui/swift-ui/modifiers";
import { useState } from "react";
import { preferredLocalizations } from "@swipt/api/localization";
import { actions, exit } from "@swipt/api/swiplet";

import locales from "../locales.json";
import type extension from "./extension";
import { defaultCalibration, type Calibration } from "./keys";
import { writeCalibration } from "./storage";

const table: Record<string, Partial<typeof locales.en>> = locales;
const strings: typeof locales.en = Object.assign(
  {},
  locales.en,
  ...preferredLocalizations(Object.keys(locales))
    .map((localization) => table[localization])
    .reverse(),
);

const probe = actions<typeof extension>();

const VERSION = "0.3.4";
/** Her phone's logical size, read successfully by 0.2.1. */
const FALLBACK_SCREEN = { width: 932, height: 430 };

const logError = (error: Error) => console.error(error);

type Fields = Record<"x0" | "y0" | "dx" | "dy", string>;

const toFields = (cal: Calibration): Fields => ({
  x0: String(Math.round(cal.x0)),
  y0: String(Math.round(cal.y0)),
  dx: String(Math.round(cal.dx)),
  dy: String(Math.round(cal.dy)),
});

const parse = (fields: Fields): Calibration | null => {
  const cal = {
    x0: Number(fields.x0),
    y0: Number(fields.y0),
    dx: Number(fields.dx),
    dy: Number(fields.dy),
  };
  return Object.values(cal).every((value) => Number.isFinite(value) && value > 0)
    ? cal
    : null;
};

export default function App() {
  // 0.3.4 zero-call build: opening the page makes NO extension call at
  // all, and the fields start pre-filled with the known-good fallback
  // calibration so the probes are usable immediately. The three calls
  // that used to run automatically are now three separate buttons under
  // the self-check section: press them one at a time, note each result.
  const [fields, setFields] = useState<Fields>(() =>
    toFields(defaultCalibration(FALLBACK_SCREEN.width, FALLBACK_SCREEN.height)),
  );
  const [screen, setScreen] = useState(
    `${FALLBACK_SCREEN.width} × ${FALLBACK_SCREEN.height}（兜底）`,
  );
  const [checks, setChecks] = useState<string[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState("");

  const note = (line: string) => setChecks((old) => [...old, line]);

  const checkPing = async () => {
    try {
      const pong = await probe.ping();
      note(pong ? "1 普通调用：通" : "1 普通调用：空结果");
    } catch (error) {
      note(`1 普通调用失败：${String(error)}`);
    }
  };

  const checkInfo = async () => {
    try {
      const info = await probe.info();
      if (info) {
        setScreen(`${info.width} × ${info.height}`);
        if (info.saved) {
          setFields(toFields(info.saved));
        }
        note("2 设备信息：通");
      } else {
        note("2 设备信息：空结果");
      }
    } catch (error) {
      note(`2 设备信息失败：${String(error)}`);
    }
  };

  const checkDefaults = async () => {
    try {
      const next = await probe.defaults();
      if (next) {
        setFields(toFields(next));
        note("3 默认校准：通");
      } else {
        note("3 默认校准：空结果");
      }
    } catch (error) {
      note(`3 默认校准失败：${String(error)}`);
    }
  };

  const stepRow = (
    name: string,
    label: string,
    task: () => Promise<void>,
  ) => (
    <Button
      onPress={() => {
        setRunning(name);
        task().finally(() => setRunning(null));
      }}
      modifiers={[disabled(running !== null)]}
    >
      <HStack>
        <Text>{label}</Text>
        <Spacer />
        {running === name ? <ProgressView /> : null}
      </HStack>
    </Button>
  );

  const cal = parse(fields);
  const set = (key: keyof Fields) => (value: string) =>
    setFields((old) => ({ ...old, [key]: value }));

  const save = () => {
    if (cal) {
      writeCalibration(cal)
        .then(() => setResult(strings.saved))
        .catch(logError);
    }
  };

  const useDefaults = () => {
    probe.defaults().then((next) => setFields(toFields(next))).catch(logError);
  };

  const run = (name: string, task: (cal: Calibration) => Promise<string>) => {
    if (!cal) {
      return;
    }
    setRunning(name);
    setResult(strings.running);
    task(cal)
      .then(setResult)
      .catch((error: Error) => setResult(String(error)))
      .finally(() => setRunning(null));
  };

  const field = (key: keyof Fields, label: string) => (
    <TextField
      placeholder={label}
      onTextChange={set(key)}
      modifiers={[keyboardType("decimal-pad")]}
    >
      {fields[key]}
    </TextField>
  );

  const probeRow = (
    name: string,
    label: string,
    task: (cal: Calibration) => Promise<string>,
  ) => (
    <Button
      onPress={() => run(name, task)}
      modifiers={[disabled(running !== null || cal === null)]}
    >
      <HStack>
        <Text>{label}</Text>
        <Spacer />
        {running === name ? <ProgressView /> : null}
      </HStack>
    </Button>
  );

  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <Toolbar modifiers={[navigationTitle(strings.title)]}>
          <Form>
            <Section header={<Text>{strings.selfcheck}</Text>}>
              <Text>
                {strings.title} {VERSION}
              </Text>
              {checks.map((line, index) => (
                <Text key={index}>{line}</Text>
              ))}
              <Text>
                {strings.screen}: {screen}
              </Text>
              {stepRow("ping", strings.stepPing, checkPing)}
              {stepRow("info", strings.stepInfo, checkInfo)}
              {stepRow("defaults", strings.stepDefaults, checkDefaults)}
            </Section>
            <Section header={<Text>{strings.hint}</Text>}>
              <Text>{strings.hintBody}</Text>
            </Section>
            <Section header={<Text>{strings.calibration}</Text>}>
              {field("x0", strings.x0)}
              {field("y0", strings.y0)}
              {field("dx", strings.dx)}
              {field("dy", strings.dy)}
              <Button onPress={save} modifiers={[disabled(cal === null)]}>
                <Text>{strings.save}</Text>
              </Button>
              <Button onPress={useDefaults}>
                <Text>{strings.defaults}</Text>
              </Button>
            </Section>
            <Section header={<Text>{strings.probes}</Text>}>
              {probeRow("chord", strings.chord, (c) => probe.chord(c))}
              {probeRow("tempo", strings.tempo, (c) => probe.tempo(c))}
              {probeRow("sustain", strings.sustain, (c) => probe.sustain(c))}
              <Button
                onPress={() => {
                  if (!cal) {
                    return;
                  }
                  setRunning("detect");
                  setResult(strings.running);
                  probe
                    .detect(cal)
                    .then(setResult)
                    .catch((error: Error) => setResult(String(error)))
                    .finally(() => setRunning(null));
                }}
                modifiers={[disabled(running !== null || cal === null)]}
              >
                <HStack>
                  <Text>{strings.detect}</Text>
                  <Spacer />
                  {running === "detect" ? <ProgressView /> : null}
                </HStack>
              </Button>
            </Section>
            {result ? (
              <Section header={<Text>{strings.result}</Text>}>
                <Text>{result}</Text>
              </Section>
            ) : null}
          </Form>
          <Toolbar.Content>
            <ToolbarItem placement="topBarLeading">
              <Button
                label={strings.back}
                systemImage="chevron.left"
                onPress={exit}
              />
            </ToolbarItem>
          </Toolbar.Content>
        </Toolbar>
      </NavigationStack>
    </Host>
  );
}
