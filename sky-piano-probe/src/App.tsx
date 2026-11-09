import {
  Button,
  Host,
  List,
  NavigationStack,
  Section,
  Text,
} from "@expo/ui/swift-ui";
import { navigationTitle } from "@expo/ui/swift-ui/modifiers";
import { useState } from "react";
import { preferredLocalizations } from "@swipt/api/localization";
import { actions, exit } from "@swipt/api/swiplet";

import locales from "../locales.json";
import type extension from "./extension";
import { defaultCalibration, type Calibration } from "./keys";

const table: Record<string, Partial<typeof locales.en>> = locales;
const strings: typeof locales.en = Object.assign(
  {},
  locales.en,
  ...preferredLocalizations(Object.keys(locales))
    .map((localization) => table[localization])
    .reverse(),
);

const probe = actions<typeof extension>();

const VERSION = "0.4.0";
/** Her phone's logical size, read successfully by 0.2.1. */
const FALLBACK_SCREEN = { width: 932, height: 430 };
// Fallback calibration, used until the page learns the saved one (a
// successful auto-recognition stores it on device).
const CAL: Calibration = defaultCalibration(
  FALLBACK_SCREEN.width,
  FALLBACK_SCREEN.height,
);

export default function App() {
  // 0.3.5 minimal page. The crash report (Swipt-2026-11-09-162243.ips)
  // shows the host dying inside React Native's Fabric component
  // factory (createComponentViewWithComponentHandle) while mounting
  // this page — no extension call is involved. This build therefore
  // uses ONLY the components the official swiplets use (List, Section,
  // Text, Button, NavigationStack, Host): the TextFields, the Toolbar
  // back button, ProgressView and HStack/Spacer rows are all gone,
  // and opening the page still makes no call. That rule still holds
  // in 0.4.0. What changed: the manual-calibration section is deleted
  // (Grace found it too troublesome — auto-recognition is the only
  // calibration path now), and a notification section (two plain
  // Buttons and a hint) was added.
  const [cal, setCal] = useState<Calibration>(CAL);
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // A recognized grid waiting for Grace's confirmation:
  // the recognize action never saves by itself anymore.
  const [fit, setFit] = useState<Calibration | null>(null);

  const note = (line: string) => setLines((old) => [...old, line]);

  const step = (label: string, task: () => Promise<string>) => {
    if (busy) {
      return;
    }
    setBusy(true);
    task()
      .then(note)
      .catch((error: Error) => note(`${label}失败：${String(error)}`))
      .finally(() => setBusy(false));
  };

  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <List modifiers={[navigationTitle(strings.title)]}>
          <Section title={strings.selfcheck}>
            <Text>
              {strings.title} {VERSION}
            </Text>
            <Text>
              {strings.screen}: {FALLBACK_SCREEN.width} × {FALLBACK_SCREEN.height}
            </Text>
            {lines.map((line, index) => (
              <Text key={index}>{line}</Text>
            ))}
            <Button
              label={strings.stepPing}
              onPress={() =>
                step("测一", async () => {
                  const pong = await probe.ping();
                  return pong ? "1 普通调用：通" : "1 普通调用：空结果";
                })
              }
            />
            <Button
              label={strings.stepInfo}
              onPress={() =>
                step("测二", async () => {
                  const info = await probe.info();
                  if (!info) {
                    return "2 设备信息：空结果";
                  }
                  if (info.saved) {
                    setCal(info.saved);
                  }
                  return `2 设备信息：通（${info.width} × ${info.height}）${info.saved ? "，已载入保存的校准" : ""}${info.healed ? "；旧校准数值异常（疑似误识别），已自动恢复为实测默认值" : ""}`;
                })
              }
            />
            <Button
              label={strings.stepDefaults}
              onPress={() =>
                step("测三", async () => {
                  const next = await probe.defaults();
                  return next
                    ? `3 默认校准：通（${Math.round(next.x0)}/${Math.round(next.y0)}/${Math.round(next.dx)}/${Math.round(next.dy)}）`
                    : "3 默认校准：空结果";
                })
              }
            />
          </Section>
          <Section title={strings.probes}>
            <Button
              label={strings.recognize}
              onPress={() =>
                step("自动识别", async () => {
                  const result = await probe.recognize();
                  if (!result) {
                    return "自动识别：空结果";
                  }
                  if (result.fit) {
                    setFit(result.fit);
                  }
                  return result.text;
                })
              }
            />
            <Button
              label={strings.chord}
              onPress={() => step("探针一", () => probe.chord(cal))}
            />
            <Button
              label={strings.tempo}
              onPress={() => step("探针二", () => probe.tempo(cal))}
            />
            <Button
              label={strings.sustain}
              onPress={() => step("探针三", () => probe.sustain(cal))}
            />
          </Section>
          <Section title={strings.notify}>
            <Text>{strings.notifyHint}</Text>
            <Button
              label={strings.setNotify}
              onPress={() => step("设置通知", () => probe.setnotify())}
            />
            <Button
              label={strings.clearNotify}
              onPress={() => step("关闭通知", () => probe.clearnotify())}
            />
          </Section>
          {fit ? (
            <Section title={strings.fitSection}>
              <Text>
                {`x0 ${fit.x0} / y0 ${fit.y0} / dx ${fit.dx} / dy ${fit.dy}`}
              </Text>
              <Button
                label={strings.saveFit}
                onPress={() =>
                  step("保存识别坐标", async () => {
                    const text = await probe.savecal(fit);
                    setCal(fit);
                    setFit(null);
                    return text;
                  })
                }
              />
              <Button
                label={strings.discardFit}
                onPress={() => {
                  setFit(null);
                  note("已丢弃识别到的坐标，校准没变。");
                }}
              />
            </Section>
          ) : null}
          <Section title={strings.hint}>
            <Text>{strings.hintBody}</Text>
            <Button label={strings.back} onPress={exit} />
          </Section>
        </List>
      </NavigationStack>
    </Host>
  );
}
