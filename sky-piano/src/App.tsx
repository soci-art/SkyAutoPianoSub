import {
  Button,
  Host,
  LabeledContent,
  List,
  ListForEach,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Section,
  SwipeActions,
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
import type { Calibration } from "./keys";

const table: Record<string, Partial<typeof locales.en>> = locales;
const strings: typeof locales.en = Object.assign(
  {},
  locales.en,
  ...preferredLocalizations(Object.keys(locales))
    .map((localization) => table[localization])
    .reverse(),
);

const piano = actions<typeof extension>();

const VERSION = "0.2.8";
const LIST_LIMIT = 30;

interface SongEntry {
  id: string;
  name: string;
  meta: string;
}

interface QueueRow {
  name: string;
  meta: string;
}

const stateText = (state: string) =>
  state === "playing" ? "播放中" : state === "paused" ? "已暂停" : "待机";

export default function App() {
  // Formal version 0.2.2. Main page: status, import, library entry
  // rows, play entry row + transport buttons, speed, dot help. The
  // libraries and the full queue live on second-level pages
  // (NavigationLink/Destination, same pattern as the tutorial).
  // Built-in library page is search-only (no default listing);
  // deletions use the native SwipeActions component - the one new
  // component in this build, isolated to delete affordances so a
  // failure there cannot break playback. Lists stay capped
  // server-side because this List renders every row it is given.
  const service = useService<typeof extension>();
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedVersion, setFeedVersion] = useState<string | null>(null);
  const [calText, setCalText] = useState("");
  const [pendingFit, setPendingFit] = useState<Calibration | null>(null);
  const [playerLine, setPlayerLine] = useState("");
  const [speed, setSpeedState] = useState(1);
  const [builtin, setBuiltin] = useState<SongEntry[]>([]);
  const [builtinTotal, setBuiltinTotal] = useState(0);
  const [libTotal, setLibTotal] = useState(0);
  const [searched, setSearched] = useState("");
  const [nowPlaying, setNowPlaying] = useState("");
  const [queuePos, setQueuePos] = useState(0);
  const [mine, setMine] = useState<SongEntry[]>([]);
  const [mineTotal, setMineTotal] = useState(0);
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [queueMode, setQueueMode] = useState("normal");
  const builtinSearch = useNativeState("");
  const mySearch = useNativeState("");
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

  const loadBuiltin = (query: string) => {
    if (!query.trim()) {
      return;
    }
    piano
      .searchbuiltin({ query, limit: LIST_LIMIT })
      .then((list) => {
        if (list) {
          setSearched(query.trim());
          setBuiltin(list.entries);
          setBuiltinTotal(list.total);
          if (list.libtotal) {
            setLibTotal(list.libtotal);
          }
        }
      })
      .catch(() => undefined);
  };

  const loadMine = (query: string) => {
    piano
      .listmine({ query, limit: LIST_LIMIT })
      .then((list) => {
        if (list) {
          setMine(list.entries);
          setMineTotal(list.total);
        }
      })
      .catch(() => undefined);
  };

  const loadQueue = () => {
    piano
      .queueview()
      .then((view) => {
        if (view) {
          setQueue(view.entries);
          setQueueMode(view.mode ?? "normal");
        }
      })
      .catch(() => undefined);
  };

  const refreshStatus = (announce: boolean) => {
    piano
      .status()
      .then((view) => {
        if (!view) {
          return;
        }
        setFeedVersion(view.feedVersion);
        setCalText(view.calText);
        setSpeedState(view.speed);
        const active = view.state === "playing" || view.state === "paused";
        setNowPlaying(active ? view.song : "");
        setQueuePos(active ? view.queueIndex : 0);
        const playing = active
          ? `《${view.song}》（第 ${view.queueIndex}/${view.queueTotal} 首，已弹 ${view.notesPlayed} 音）`
          : "没有在播的歌";
        const age =
          view.heartbeatAge === null
            ? "播放服务无响应"
            : `服务心跳 ${Math.round(view.heartbeatAge / 1000)} 秒前`;
        setPlayerLine(`${stateText(view.state)} · ${playing} · ${age}`);
        if (announce) {
          note(`状态：${stateText(view.state)}，${playing}，${age}`);
          for (const entry of view.log) {
            note(`记录：${entry}`);
          }
        }
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    refreshStatus(false);
    loadMine("");
    loadQueue();
    timer.current = setInterval(() => refreshStatus(false), 15000);
    return () => {
      if (timer.current) {
        clearInterval(timer.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setSpeed = (value: number) => {
    if (busy) {
      return;
    }
    setBusy(true);
    piano
      .setspeed(value.toFixed(2))
      .then((message) => {
        if (message) {
          note(message);
        }
        refreshStatus(false);
      })
      .catch((error: Error) => note(`变速失败：${String(error)}`))
      .finally(() => setBusy(false));
  };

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
            <Text>{playerLine || "状态读取中…"}</Text>
            <Text>键格校准：{calText || "读取中…"}</Text>
            <Button
              label={strings.detect}
              onPress={() =>
                step("识别", async () => {
                  const result = await piano.recognize();
                  if (!result) {
                    return "识别失败，没有返回结果——先回游戏确认 15 个键完整显示在屏幕上，再回来重试。";
                  }
                  setPendingFit(result.fit);
                  return result.text;
                })
              }
            />
            {pendingFit ? (
              <Button
                label={`保存识别到的坐标（${pendingFit.x0}/${pendingFit.y0}/${pendingFit.dx}/${pendingFit.dy}）`}
                onPress={() =>
                  step("保存校准", async () => {
                    const message = await piano.savecal(pendingFit);
                    setPendingFit(null);
                    refreshStatus(false);
                    return message ?? "已保存";
                  })
                }
              />
            ) : null}
            {pendingFit ? (
              <Button
                label="丢弃这次识别"
                onPress={() => {
                  setPendingFit(null);
                  note("已丢弃这次识别结果，坐标没改。");
                }}
              />
            ) : null}
            <Text>
              {strings.currentVersion}：{VERSION}
              {feedVersion
                ? feedVersion === VERSION
                  ? "（已是最新版）"
                  : `（仓库有 ${feedVersion}，去 Swipt 的仓库更新）`
                : ""}
            </Text>
            <Button label="刷新状态" onPress={() => refreshStatus(true)} />
            <Button
              label={strings.update}
              onPress={() => step("检测更新", () => piano.checkupdate())}
            />
            {lines.map((line, index) => (
              <Text key={index}>{line}</Text>
            ))}
          </Section>

          <Section title={strings.importTitle}>
            <Button
              label={strings.clipboard}
              onPress={() =>
                step("剪贴板导入", async () => {
                  const message = await piano.clipboard();
                  loadMine(mySearch.value);
                  return message ?? "";
                })
              }
            />
            <Button
              label={strings.file}
              onPress={() =>
                step("文件导入", async () => {
                  const message = await piano.pickfile();
                  loadMine(mySearch.value);
                  return message ?? "";
                })
              }
            />
          </Section>

          <Section title={strings.library}>
            <NavigationLink value="builtinlib">
              <Text>
                {strings.builtin}（{libTotal || 1623} 首）
              </Text>
            </NavigationLink>
            <NavigationLink value="minelib">
              <Text>
                {strings.library}（{mineTotal} 首）
              </Text>
            </NavigationLink>
            <Button
              label={strings.shuffle}
              onPress={() =>
                step("随机播放", async () => {
                  const message = await piano.shuffleplay();
                  loadQueue();
                  refreshStatus(false);
                  return message ?? "";
                })
              }
            />
          </Section>

          <Section title="播放">
            <NavigationLink value="queuepage">
              <Text>
                {queueMode === "shuffle"
                  ? `播放列表（随机列表${nowPlaying ? ` · 播放中：《${nowPlaying}》` : ""}）`
                  : `播放列表（${queue.length} 首${nowPlaying ? ` · 播放中：《${nowPlaying}》` : ""}）`}
              </Text>
            </NavigationLink>
            <Button
              label={strings.play}
              onPress={() => step("播放", () => piano.play())}
            />
            <Button
              label="停止"
              onPress={() => step("停止", () => piano.stop())}
            />
          </Section>

          <Section title={strings.speed}>
            <Text>当前速度：{speed.toFixed(2)}×（下一首开始生效）</Text>
            <Button label="0.8×" onPress={() => setSpeed(0.8)} />
            <Button label="1.0×" onPress={() => setSpeed(1)} />
            <Button label="1.25×" onPress={() => setSpeed(1.25)} />
            <Button
              label="自定义 −0.05"
              onPress={() => setSpeed(Math.max(0.5, speed - 0.05))}
            />
            <Button
              label="自定义 +0.05"
              onPress={() => setSpeed(Math.min(2, speed + 0.05))}
            />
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
                3. 回到本页点「识别按键位置」，识别完先看它逐个试弹 15
                个键，全对上了再点「保存识别到的坐标」。
              </Text>
            </Section>
            <Section title="选歌与播放">
              <Text>
                4. 在内置曲库或我的曲库里点歌加入队列；自己的谱可用剪贴板或本地文件导入（只收未加密的
                Sky Studio JSON）。
              </Text>
              <Text>
                5. 点「开始播放」后切回光遇，服务会在游戏里自己弹，不用停在本页。
              </Text>
            </Section>
            <Section title="小圆点（游戏里控制）">
              <Text>
                6. 先在「快捷指令」App 里建三个快捷指令：动作都选「运行 Swiplet 动作」，分别选光遇弹琴的暂停/继续、下一首、停止。再去系统设置 → 辅助功能 → 触控 → 辅助触控：打开小圆点，把「单点」绑暂停/继续、「轻点两下」绑下一首、「长按」绑停止。
              </Text>
              <Text>
                7. 弹琴时把小圆点拖到屏幕角落，别压在琴键上。
              </Text>
            </Section>
            <Section title="更新">
              <Text>
                8. 状态区的「检测更新」和曲库的「检测曲库更新」都连
                GitHub（带国内直连镜像兜底）；提示有新版时，去 Swipt
                的仓库页刷新订阅即可更新。
              </Text>
            </Section>
          </List>
        </NavigationDestination>

        <NavigationDestination value="builtinlib">
          <List modifiers={[navigationTitle(strings.builtin)]}>
            <Section>
              <TextField placeholder="搜索歌名或作者" text={builtinSearch} />
              <Button
                label="搜索"
                onPress={() => loadBuiltin(builtinSearch.value)}
              />
              <Text>{strings.builtinHint}</Text>
            </Section>
            {searched ? (
              <Section title={`搜索「${searched}」 · 共 ${builtinTotal} 首`}>
                {builtin.length === 0 ? (
                  <Text>没搜到——换个歌名或作者试试。</Text>
                ) : null}
                {builtin.map((song) => (
                  <Button
                    key={song.id}
                    label={`《${song.name}》 ${song.meta}`}
                    onPress={() =>
                      step("加入队列", async () => {
                        const message = await piano.queueadd(song.id);
                        loadQueue();
                        return message ?? "";
                      })
                    }
                  />
                ))}
              </Section>
            ) : null}
            <Section>
              <Button
                label={strings.builtinCheck}
                onPress={() =>
                  step("检测曲库更新", () => piano.checklibupdate())
                }
              />
            </Section>
          </List>
        </NavigationDestination>

        <NavigationDestination value="minelib">
          <List modifiers={[navigationTitle(strings.library)]}>
            <Section title={`${strings.library} · ${mineTotal} 首`}>
              <TextField placeholder="搜索我的歌曲" text={mySearch} />
              <Button label="搜索" onPress={() => loadMine(mySearch.value)} />
              {mine.length === 0 ? <Text>{strings.libraryEmpty}</Text> : null}
              {mine.map((song) => (
                <SwipeActions key={song.id}>
                  <Button
                    label={`《${song.name}》 ${song.meta}（点＝加入队列）`}
                    onPress={() =>
                      step("加入队列", async () => {
                        const message = await piano.queueadd(song.id);
                        loadQueue();
                        return message ?? "";
                      })
                    }
                  />
                  <SwipeActions.Actions edge="trailing">
                    <Button
                      label="删除"
                      onPress={() =>
                        step("删除", async () => {
                          await piano.deletemine(song.id);
                          loadMine(mySearch.value);
                          return `已从我的曲库删除《${song.name}》`;
                        })
                      }
                    />
                  </SwipeActions.Actions>
                </SwipeActions>
              ))}
            </Section>
          </List>
        </NavigationDestination>

        <NavigationDestination value="queuepage">
          <List modifiers={[navigationTitle("播放列表")]}>
            <Section
              title={
                queueMode === "shuffle"
                  ? "随机列表 · 左划删除 · 长按拖动排序"
                  : `共 ${queue.length} 首 · 按顺序播放 · 左划删除 · 长按拖动排序`
              }
            >
              {queue.length === 0 ? <Text>{strings.queueEmpty}</Text> : null}
              <ListForEach
                data={queue}
                keyExtractor={(song, index) => `${index}:${song.name}`}
                onMove={(sources, destination) => {
                  const from = sources[0];
                  if (from === undefined) {
                    return;
                  }
                  const to =
                    destination > from ? destination - 1 : destination;
                  if (to === from) {
                    return;
                  }
                  const next = [...queue];
                  const [moved] = next.splice(from, 1);
                  next.splice(to, 0, moved);
                  setQueue(next);
                  piano
                    .queuemove({ from, to })
                    .then((view) => {
                      if (view) {
                        setQueue(view.entries);
                        setQueueMode(view.mode ?? "normal");
                      }
                    })
                    .catch(() => undefined);
                }}
              >
                {({ item: song, index }) => (
                  <SwipeActions>
                    <LabeledContent
                      label={`${index + 1}. 《${song.name}》 ${song.meta}${nowPlaying && queuePos === index + 1 ? " · 播放中" : ""}`}
                    >
                      <Text>≡</Text>
                    </LabeledContent>
                    <SwipeActions.Actions edge="trailing">
                      <Button
                        label="删除"
                        onPress={() =>
                          step("删除队列项", async () => {
                            const view = await piano.queueremove(index);
                            if (view) {
                              setQueue(view.entries);
                              setQueueMode(view.mode ?? "normal");
                            }
                            return `已从队列删除《${song.name}》`;
                          })
                        }
                      />
                    </SwipeActions.Actions>
                  </SwipeActions>
                )}
              </ListForEach>
            </Section>
            <Section>
              <Button
                label="清空队列"
                onPress={() =>
                  step("清空队列", async () => {
                    const view = await piano.queueclear();
                    if (view) {
                      setQueue(view.entries);
                      setQueueMode(view.mode ?? "normal");
                    }
                    return "队列已清空";
                  })
                }
              />
            </Section>
          </List>
        </NavigationDestination>
      </NavigationStack>
    </Host>
  );
}
