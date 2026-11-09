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
  Toggle,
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
import { actions, exit, useService } from "@swipt/api/swiplet";

import locales from "../locales.json";
import type extension from "./extension";
import type { Calibration } from "./keys";
import {
  readResult,
  writeCalibration,
  writeCommand,
  type ProbeKind,
} from "./storage";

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
  const service = useService<typeof extension>();
  const [fields, setFields] = useState<Fields>({ x0: "", y0: "", dx: "", dy: "" });
  const [screen, setScreen] = useState("");
  const [pending, setPending] = useState<number | null>(null);
  const [result, setResult] = useState("");

  useEffect(() => {
    probe
      .defaults()
      .then((fallback) => {
        setFields((old) =>
          Object.values(old).some((value) => value !== "") ? old : toFields(fallback),
        );
      })
      .catch((error: Error) => setResult(String(error)));
    probe
      .info()
      .then((info) => {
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

  // Poll for the service's result while a probe command is pending.
  useEffect(() => {
    if (pending === null) {
      return;
    }
    let active = true;
    const started = Date.now();
    const timer = setInterval(() => {
      readResult()
        .then((entry) => {
          if (!active) {
            return;
          }
          if (entry && entry.id === pending) {
            setResult(entry.text);
            setPending(null);
          } else if (Date.now() - started > 45_000) {
            setResult(strings.timeout);
            setPending(null);
          }
        })
        .catch(() => {});
    }, 600);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pending]);

  // Queue a probe for the background service: it fires 6 seconds from
  // now, giving the user time to switch to Sky first.
  const queue = (kind: ProbeKind) => {
    const id = Date.now();
    writeCommand({
      id,
      kind,
      cal: cal ?? { x0: 0, y0: 0, dx: 1, dy: 1 },
      fireAt: id + 6_000,
    })
      .then(() => {
        setPending(id);
        setResult(strings.running);
      })
      .catch((error: Error) => setResult(String(error)));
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

  const probeRow = (kind: ProbeKind, label: string, needsCal: boolean) => (
    <Button
      onPress={() => queue(kind)}
      modifiers={[
        disabled(
          pending !== null || !service.enabled || (needsCal && cal === null),
        ),
      ]}
    >
      <HStack>
        <Text>{label}</Text>
        <Spacer />
        {pending !== null ? <ProgressView /> : null}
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
            <Section
              header={<Text>{strings.service}</Text>}
              footer={
                service.status === "failed" ? (
                  <Text>{service.error}</Text>
                ) : undefined
              }
            >
              <Toggle
                label={strings.serviceToggle}
                isOn={service.enabled}
                onIsOnChange={(enabled) => service.setEnabled(enabled)}
              />
              {service.enabled ? null : <Text>{strings.serviceHint}</Text>}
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
              {probeRow("chord", strings.chord, true)}
              {probeRow("tempo", strings.tempo, true)}
              {probeRow("sustain", strings.sustain, true)}
              {probeRow("detect", strings.detect, false)}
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
