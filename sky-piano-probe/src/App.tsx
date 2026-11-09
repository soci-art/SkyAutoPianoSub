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
import { useEffect, useState } from "react";
import { preferredLocalizations } from "@swipt/api/localization";
import { actions, exit } from "@swipt/api/swiplet";

import locales from "../locales.json";
import type extension from "./extension";
import type { Calibration } from "./keys";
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
  const [fields, setFields] = useState<Fields>({ x0: "", y0: "", dx: "", dy: "" });
  const [screen, setScreen] = useState("");
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState("");

  useEffect(() => {
    probe
      .defaults()
      .then((fallback) => {
        if (!fallback) {
          return;
        }
        setFields((old) =>
          Object.values(old).some((value) => value !== "") ? old : toFields(fallback),
        );
      })
      .catch((error: Error) => setResult(String(error)));
    probe
      .info()
      .then((info) => {
        if (!info) {
          return;
        }
        setScreen(`${info.width} × ${info.height}`);
        if (info.saved) {
          setFields(toFields(info.saved));
        }
      })
      .catch((error: Error) => setResult(String(error)));
  }, []);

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

  // 0.3.1 diagnostic build: the probes call the extension actions
  // directly again (the 0.2.1 way, which opened and ran), but the
  // countdown is only 1 second and every step is mirrored into the
  // result area. The service run loop from 0.3.0 is removed.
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
            <Section header={<Text>{strings.hint}</Text>}>
              <Text>
                {strings.screen}: {screen}
              </Text>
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
