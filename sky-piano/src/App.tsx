import {
  Button,
  Host,
  List,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Section,
  Text,
  TextField,
  Toggle,
} from "@expo/ui/swift-ui";
import { useNativeState } from "@expo/ui/swift-ui";
import { navigationTitle } from "@expo/ui/swift-ui/modifiers";
import { useEffect, useRef, useState } from "react";
import { preferredLocalizations } from "@swipt/api/localization";
import { actions, exit, useService } from "@swipt/api/swiplet";

import locales from "../locales.json";
import type extension from "./extension";

const table: Record<string, Partial<typeof locales.en>> = locales;
const strings: typeof locales.en = Object.assign(
  {},
  locales.en,
  ...preferredLocalizations(Object.keys(locales))
    .map((localization) => table[localization])
    .reverse(),
);

const piano = actions<typeof extension>();

const VERSION = "0.1.0";

const stateText = (state: string) =>
  state === "playing"
    ? "播放中"
    : state === "paused"
      ? "已暂停"
      : "待机";

export default function App() {
  // 0.1.0 channel-verification page for the formal version. The layout
  // already follows the approved design (tutorial entry on top, status,
  // import, built-in library, my library, queue, speed, AssistiveTouch),
  // but the risky components are rationed: exactly ONE Toggle (the
  // service switch, same as the official ad-skipper), ONE TextField
  // (the library search - the input-survival check), and ONE
  // NavigationLink into the tutorial page. Everything else is the
  // proven Host / NavigationStack / List / Section / Text / Button set.
  const service = useService<typeof extension>();
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedVersion, setFeedVersion] = useState<string | null>(null);
  const search = useNativeState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const note = (line: string) => setLines((old) => [...old.slice(-11), line]);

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

  const refresh = () => {
    piano
      .status()
      .then((view) => {
        if (!view) {
          return;
        }
        setFeedVersion(view.feedVersion);
        const age =
          view.heartbeatAge === null
            ? "无心跳"
            : `心跳 ${Math.round(view.heartbeatAge / 1000)} 秒前`;
        note(
          `状态：${stateText(view.state)}，已弹 ${view.noteIndex} 个音，${age}`,
        );
        for (const entry of view.log) {
          note(`记录：${entry}`);
        }
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    timer.current = setInterval(() => {
      piano
        .status()
        .then((view) => {
          if (view) {
            setFeedVersion(view.feedVersion);
          }
        })
        .catch(() => undefined);
    }, 15000);
    return () => {
      if (timer.current) {
        clearInterval(timer.current);
      }
    };
  }, []);

  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <List modifiers={[navigationTitle(strings.title)]}>
          <Section>
            <NavigationLink value="tutorial">
              <Text>{strings.tutorial}</Text>
            </NavigationLink>
          </Section>

          <Section title={strings.status}>
            <Toggle
              label={strings.player}
              isOn={service.enabled}
              onIsOnChange={(enabled) => service.setEnabled(enabled)}
            />
            <Text>
              {strings.player}：
              {service.status === "running"
                ? "运行中"
                : service.status === "failed"
                  ? `启动失败${service.error ? `：${service.error}` : ""}`
                  : service.enabled
                    ? "已开启"
                    : "未开启（先打开上面的开关）"}
            </Text>
            <Text>
              {strings.currentVersion}：{VERSION}
              {feedVersion
                ? feedVersion === VERSION
                  ? "（已是最新版）"
                  : `（仓库有 ${feedVersion}，去 Swipt 的仓库更新）`
                : ""}
            </Text>
            <Button label="刷新状态" onPress={refresh} />
            <Button
              label={strings.update}
              onPress={() => step("检测更新", () => piano.checkupdate())}
            />
            <Button
              label="自检：普通调用"
              onPress={() =>
                step("自检", async () => {
                  const pong = await piano.ping();
                  return pong ? "普通调用：通" : "普通调用：空结果";
                })
              }
            />
            {lines.map((line, index) => (
              <Text key={index}>{line}</Text>
            ))}
          </Section>

          <Section title="播放验证（内置小星星片段）">
            <Button
              label={strings.play}
              onPress={() => step("播放", () => piano.play())}
            />
            <Button
              label="暂停 / 继续"
              onPress={() => step("暂停/继续", () => piano.pauseresume())}
            />
            <Button
              label="下一首（本版＝从头重播）"
              onPress={() => step("下一首", () => piano.next())}
            />
            <Button
              label="停止"
              onPress={() => step("停止", () => piano.stop())}
            />
            <Text>{strings.recognizeLater}</Text>
          </Section>

          <Section title="导入曲谱（验通道）">
            <Button
              label={strings.clipboard}
              onPress={() => step("剪贴板导入", () => piano.clipboard())}
            />
            <Button
              label={strings.file}
              onPress={() => step("文件导入", () => piano.pickfile())}
            />
          </Section>

          <Section title={strings.builtin}>
            <Text>{strings.builtinCount}</Text>
            <Button
              label={strings.builtinCheck}
              onPress={() => step("检测曲库更新", () => piano.checkupdate())}
            />
          </Section>

          <Section title={strings.library}>
            <TextField placeholder={strings.search} text={search} />
            <Button
              label="回读输入框（验输入框存活）"
              onPress={() =>
                step("输入框回读", () => piano.checkfield(search.value))
              }
            />
            <Text>{strings.libraryEmpty}</Text>
          </Section>

          <Section title={strings.queue}>
            <Text>{strings.queueEmpty}</Text>
          </Section>

          <Section title={strings.speed}>
            <Text>变速在正式版装入（步进器组件单独验过再上）</Text>
          </Section>

          <Section title={strings.dot}>
            <Text>{strings.dotBody}</Text>
            <Button label={strings.back} onPress={exit} />
          </Section>
        </List>

        <NavigationDestination value="tutorial">
          <List modifiers={[navigationTitle(strings.tutorial)]}>
            <Section title="准备">
              <Text>
                1. 打开 LocalDevVPN，确认 Swipt 已连接；回到本页打开「播放服务」开关。
              </Text>
              <Text>
                2. 打开光遇，走到钢琴前拿出乐器，让 15 个键完整显示在屏幕上。
              </Text>
            </Section>
            <Section title="校准（第一次必做）">
              <Text>
                3. 回探针或本页点「识别按键位置」，识别完先看它逐个试弹 15
                个键，全对上了再保存坐标。正式版会把识别装回本页。
              </Text>
            </Section>
            <Section title="选歌与播放">
              <Text>
                4. 在内置曲库或我的曲库里点歌加入队列（本验证版先用内置的小星星片段验播放）。
              </Text>
              <Text>
                5. 点「开始播放」后切回光遇，服务会在游戏里自己弹，不用停在本页。
              </Text>
            </Section>
            <Section title="小圆点（游戏里控制）">
              <Text>
                6. 系统设置 → 辅助功能 → 触控 → 辅助触控：打开小圆点，把「单点」绑到暂停/继续的快捷指令、「双点」绑下一首、「长按」绑停止（快捷指令里选本插件对应的动作）。
              </Text>
              <Text>
                7. 弹琴时把小圆点拖到屏幕角落，别压在琴键上。
              </Text>
            </Section>
            <Section title="更新">
              <Text>
                8. 状态区的「检测更新」和曲库的「检测曲库更新」都连 GitHub（带国内直连镜像兜底）；提示有新版时，去 Swipt
                的仓库页刷新订阅即可更新。
              </Text>
            </Section>
          </List>
        </NavigationDestination>
      </NavigationStack>
    </Host>
  );
}
