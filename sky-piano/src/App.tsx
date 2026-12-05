import {
  Alert,
  Button,
  Host,
  HStack,
  LabeledContent,
  List,
  ListForEach,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Picker,
  Section,
  Spacer,
  Stepper,
  SwipeActions,
  Text,
  TextField,
  Toggle,
  VStack,
} from "@expo/ui/swift-ui";
import { useNativeState } from "@expo/ui/swift-ui";
import {
  background,
  buttonStyle,
  contentShape,
  font,
  foregroundStyle,
  frame,
  listRowBackground,
  listRowSeparator,
  navigationTitle,
  padding,
  pickerStyle,
  shapes,
  tag,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useRef, useState } from "react";
import { preferredLocalizations } from "@swipt/api/localization";
import { actions, exit, useService } from "@swipt/api/swiplet";
import { dataDirectory } from "@swipt/api/file-system";
import { Client } from "@swipt/api/http";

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

const VERSION = "0.4.6";
const LIST_LIMIT = 30;

// Grace's fixed source order for every GitHub request (set by her
// on 2026-11-12, locked on 2026-11-22, the same order the engine
// and her other projects use): her own accelerator domain first,
// gh-proxy.com second, direct GitHub only as the fallback.
const ghSources = (url: string): string[] => [
  "https://gh.86419753.xyz/" + url,
  "https://gh-proxy.com/" + url,
  url,
];

// Edition split (spec items 16/21): inside the standalone app the
// bundled package carries an APP_EDITION marker in its data
// directory (dropped by the fork build pipeline); the plugin
// edition served from SkyAutoPianoSub never has it. The two
// editions share this one source file.
const APP_FEED_URL =
  "https://github.com/soci-art/SkyAutoPianoApp/releases/latest/download/app-update.json";
const APP_FEED_SOURCES = ghSources(APP_FEED_URL);


interface SongEntry {
  id: string;
  name: string;
  meta: string;
  section?: string;
}

interface QueueRow {
  name: string;
  meta: string;
  /** Per-song speed gear from queueview: 0 = follow the global speed. */
  gear: number;
}

const stateText = (state: string) =>
  state === "playing" ? "播放中" : state === "paused" ? "已暂停" : "待机";

// Spec item 14 + the 0.3.2 UI rebuild (Grace 2026-11-14): every
// tappable control is a big filled block with rounded corners -
// primary actions blue with white bold text, secondary ones light
// gray with dark text. The fill is painted on the label itself with
// a rounded-rectangle shape, and the same shape is declared as the
// interaction content shape, so the WHOLE block is the tap target
// (0.3.1 painted a square fill on the button and only the text
// responded). The row separator is hidden for button rows so no
// lines cross the blocks, and a small vertical padding on the
// button keeps neighbouring blocks apart.
const BlockButton = ({
  label,
  primary = false,
  danger = false,
  onPress,
}: {
  label: string;
  primary?: boolean;
  danger?: boolean;
  onPress: () => void;
}) => (
  <Button
    onPress={onPress}
    modifiers={[
      buttonStyle("plain"),
      listRowSeparator("hidden"),
      padding({ vertical: 5 }),
      frame({ maxWidth: Infinity }),
    ]}
  >
    <Text
      modifiers={[
        frame({ maxWidth: Infinity }),
        padding({ vertical: 13 }),
        background(
          danger ? "#FF453A" : primary ? "#0A84FF" : "#E9E9EC",
          shapes.roundedRectangle({
            cornerRadius: 14,
            roundedCornerStyle: "continuous",
          }),
        ),
        contentShape(
          shapes.roundedRectangle({
            cornerRadius: 14,
            roundedCornerStyle: "continuous",
          }),
          "interaction",
        ),
        foregroundStyle(primary || danger ? "#FFFFFF" : "#1C1C1E"),
        font({ weight: "bold", size: 16 }),
      ]}
    >
      {label}
    </Text>
  </Button>
);

// 0.4.0 redesign (Grace 2026-12-05, Apple HIG pass): status rows
// pair a coloured dot with text (state never rides on colour
// alone), library entries use Settings-style icon squares, and
// song rows go two-line (title over a grey meta line) so long
// titles stop squeezing into one line.
const GRAY = "#8E8E93";
const GREEN = "#30D158";
const ORANGE = "#FF9F0A";
const RED = "#FF453A";

const StatusRow = ({
  dot,
  label,
  value,
}: {
  dot: string;
  label: string;
  value: string;
}) => (
  <HStack spacing={8}>
    <Text modifiers={[foregroundStyle(dot), font({ weight: "bold", size: 13 })]}>
      ●
    </Text>
    <Text>{label}</Text>
    <Spacer />
    <Text modifiers={[foregroundStyle(GRAY)]}>{value}</Text>
  </HStack>
);

const EntryRow = ({
  glyph,
  color,
  label,
  value,
}: {
  glyph: string;
  color: string;
  label: string;
  value?: string;
}) => (
  <HStack spacing={12}>
    <Text
      modifiers={[
        frame({ width: 30, height: 30 }),
        background(
          color,
          shapes.roundedRectangle({
            cornerRadius: 7,
            roundedCornerStyle: "continuous",
          }),
        ),
        foregroundStyle("#FFFFFF"),
        font({ weight: "bold", size: 15 }),
      ]}
    >
      {glyph}
    </Text>
    <Text>{label}</Text>
    <Spacer />
    {value ? (
      <Text modifiers={[foregroundStyle(GRAY)]}>{value}</Text>
    ) : null}
  </HStack>
);

// The app shell's floating tab bar overlays the bottom of the piano
// surface, so every list ends with this clear spacer row: the list
// frame itself stays full-height (the content extends to the bottom
// edge, like the Settings page) while the last real row can still
// scroll clear of the bar. A bottom padding on the List instead
// shrinks the list frame and leaves a dead strip at the bottom —
// the 1.0.1 build 1 bug.
const BottomSpacer = () => (
  <Section>
    <Text
      modifiers={[
        frame({ height: 84 }),
        listRowBackground("clear"),
        listRowSeparator("hidden"),
        foregroundStyle("clear"),
      ]}
    >
      {" "}
    </Text>
  </Section>
);

const songRow = (
  song: SongEntry,
  onAdd: (song: SongEntry) => void,
) => (
  <HStack key={song.id} spacing={10}>
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={[font({ weight: "semibold", size: 16 })]}>
        {song.name}
      </Text>
      <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>
        {song.meta}
      </Text>
    </VStack>
    <Spacer />
    <Button
      onPress={() => onAdd(song)}
      modifiers={[buttonStyle("plain")]}
    >
      <Text
        modifiers={[foregroundStyle("#0A84FF"), font({ weight: "bold", size: 24 })]}
      >
        ＋
      </Text>
    </Button>
  </HStack>
);

/** Dotted-numeric compare: is `a` a newer version than `b`? */
const versionNewer = (a: string, b: string): boolean => {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) {
      return x > y;
    }
  }
  return false;
};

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
  // 0.3.2: operation results are reported with a modal dialog
  // (Grace 2026-11-14) instead of log lines appended to the status
  // section, where they were easy to miss - the clipboard import's
  // result effectively never surfaced at all.
  const [dialog, setDialog] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedVersion, setFeedVersion] = useState<string | null>(null);
  const [calText, setCalText] = useState("");
  // Calibration completeness (engine 0.4.5 status fields): only a
  // calibration whose record says all 15 keys were truly measured
  // counts as "recognized"; older saves carry no record (null).
  const [calibratedFlag, setCalibratedFlag] = useState(false);
  const [calFound, setCalFound] = useState<number | null>(null);
  const [calMissing, setCalMissing] = useState<number[]>([]);
  const [pendingFit, setPendingFit] = useState<Calibration | null>(null);
  const [pendingFoundKeys, setPendingFoundKeys] = useState<number[]>([]);
  const [playerLine, setPlayerLine] = useState("");
  const [playState, setPlayState] = useState("idle");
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
  const [isApp, setIsApp] = useState(false);
  const [appFeed, setAppFeed] = useState("");
  const [appBuild, setAppBuild] = useState("");
  const [appLatest, setAppLatest] = useState("");
  const [fullLib, setFullLib] = useState<SongEntry[] | null>(null);
  const [pipOn, setPipOn] = useState(false);
  const [autoSwipe, setAutoSwipe] = useState(false);
  const [hot, setHot] = useState<{ date: string; rows: SongEntry[] } | null>(
    null,
  );
  const [hotLoaded, setHotLoaded] = useState(false);
  const builtinSearch = useNativeState("");
  const mySearch = useNativeState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const showDialog = (title: string, message: string) =>
    setDialog({ title, message: message || "完成。" });

  const step = (label: string, task: () => Promise<string>) => {
    if (busy) {
      return;
    }
    setBusy(true);
    task()
      .then((message) => {
        if (message) {
          showDialog(label, message);
        }
      })
      .catch((error: Error) => showDialog(label, `失败：${String(error)}`))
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

  // App edition only: fetch the full sorted library once (empty
  // query + a limit above the library size switches the action to
  // full-list mode); the page then filters locally while typing.
  const loadFullLib = () => {
    piano
      .searchbuiltin({ query: "", limit: 100000 })
      .then((list) => {
        if (list) {
          setFullLib(list.entries);
          if (list.libtotal) {
            setLibTotal(list.libtotal);
          }
        }
      })
      .catch(() => undefined);
  };

  const HOT_CACHE_KEY = "sky-piano-hot-cache";

  const parseHot = (payload: string) => {
    const payloadLines = payload.split("\n");
    const date = payloadLines[0] ?? "";
    const rows: SongEntry[] = [];
    for (const line of payloadLines.slice(1)) {
      const parts = line.split("\t");
      if (parts.length === 4) {
        rows.push({
          id: `b${parts[3]}`,
          name: `${parts[0]}. ${parts[1]}`,
          meta: parts[2],
        });
      }
    }
    return { date, rows };
  };

  const storeHot = (date: string, rows: SongEntry[]) => {
    setHot({ date, rows });
    try {
      localStorage.setItem(HOT_CACHE_KEY, JSON.stringify({ date, rows }));
    } catch {
      // Cache is best-effort.
    }
  };

  const loadHot = () => {
    try {
      const cached = localStorage.getItem(HOT_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as {
          date: string;
          rows: SongEntry[];
        };
        setHot(parsed);
      }
    } catch {
      // No cache yet.
    }
    piano
      .fetchhot()
      .then((payload) => {
        setHotLoaded(true);
        if (!payload) {
          return;
        }
        const { date, rows } = parseHot(payload);
        if (rows.length > 0) {
          storeHot(date, rows);
        }
      })
      .catch(() => setHotLoaded(true));
  };

  // Adding a song stays quiet on success (the queue entry row on
  // the main page shows the new count) so a modal never interrupts
  // browsing; failures still surface as a dialog.
  const addToQueue = (song: SongEntry) => {
    piano
      .queueadd(song.id)
      .then(() => loadQueue())
      .catch((error: Error) =>
        showDialog("加入播放列表", `失败：${String(error)}`),
      );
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

  // Edition probe: the host drops APP_EDITION / APP_FEED / APP_BUILD
  // into the data directory in the app build and never in the plugin
  // build. It runs on every refresh — including the first automatic
  // one when the page loads — so the page knows it is the app edition
  // right away. (Before 0.4.2 the probe only ran on a manual
  // 「刷新状态」 tap, so the app opened looking like the plugin
  // edition: no hot-songs entry, and the built-in library row showed
  // its song count.) The one-time app-edition loads (full library,
  // hot chart, auto-swipe setting) are guarded so the periodic
  // refresh does not refetch them.
  const editionLoaded = useRef(false);
  const probeEdition = async () => {
    try {
      const dir = dataDirectory;
      const names: string[] = [];
      for (const entry of await dir.list()) {
        names.push(entry.name);
      }
      const app = names.includes("APP_EDITION");
      setIsApp(app);
      if (!app) {
        return;
      }
      const feedFile = await dir
        .file("APP_FEED")
        .text()
        .catch(() => "");
      setAppFeed(feedFile.trim());
      const buildFile = await dir
        .file("APP_BUILD")
        .text()
        .catch(() => "");
      setAppBuild(buildFile.trim());
      if (!editionLoaded.current) {
        editionLoaded.current = true;
        loadFullLib();
        loadHot();
        piano
          .getautoswipe()
          .then((value) => setAutoSwipe(value === "on"))
          .catch(() => undefined);
      }
    } catch {
      // No readable data directory yet; the next refresh retries.
    }
  };

  const refreshStatus = (announce: boolean) => {
    void probeEdition();
    piano
      .status()
      .then((view) => {
        if (!view) {
          return;
        }
        setFeedVersion(view.feedVersion);
        setPlayState(view.state);
        setCalText(view.calText);
        setCalibratedFlag(view.calibrated);
        setCalFound(view.calFound);
        setCalMissing(view.calMissing ?? []);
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
          showDialog(
            "当前状态",
            `状态：${stateText(view.state)}，${playing}，${age}。\n键格校准：${view.calText}`,
          );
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

  // Spec item 16: in the app, "check for updates" reads the app
  // build's own app-update.json (version stamped by the fork CI),
  // trying the direct GitHub URL first, then the two mirrors.
  const checkAppUpdate = () =>
    step("检测更新", async () => {
      const fallback = "已是最新版";
      if (!appFeed) {
        return fallback;
      }
      const http = new Client();
      const readUpdate = async (url: string) => {
        const response = await http.fetch(url);
        if (!response.ok) {
          return null;
        }
        const data = (await response.json()) as {
          version?: string;
          build?: number | string;
        };
        if (!data.version) {
          return null;
        }
        return {
          version: data.version,
          build: data.build != null ? String(data.build) : null,
        };
      };
      const verdict = (update: { version: string; build: string | null }) => {
        setAppLatest(update.version);
        const remote = update.build
          ? `${update.version}(${update.build})`
          : update.version;
        const current = appBuild ? `${appFeed}(${appBuild})` : appFeed;
        // A higher version is an update; the same version with a
        // higher build is one too (same-version replacement builds).
        // Old releases whose app-update.json has no build field fall
        // back to the version-only comparison.
        const newer =
          versionNewer(update.version, appFeed) ||
          (update.version === appFeed &&
            update.build !== null &&
            appBuild !== "" &&
            (parseInt(update.build, 10) || 0) >
              (parseInt(appBuild, 10) || 0));
        return newer
          ? `有新版 App ${remote}（当前 ${current}），到 SkyAutoPianoApp 的发行版更新`
          : `已是最新版（App ${current}）`;
      };
      // The repo's newest release is usually a daily charts release,
      // which carries no app-update.json, so the plain
      // releases/latest shortcut misses it. Resolve the newest
      // version release through the API and read its file by tag;
      // fall back to the shortcut below.
      const apiUrls = ghSources(
        "https://api.github.com/repos/soci-art/SkyAutoPianoApp/releases?per_page=30",
      );
      for (const apiUrl of apiUrls) {
        try {
          const response = await http.fetch(apiUrl);
          if (!response.ok) {
            continue;
          }
          const releases = (await response.json()) as {
            tag_name?: string;
            assets?: { name?: string }[];
          }[];
          const target = (releases ?? []).find(
            (release) =>
              /^v\d/.test(release.tag_name ?? "") &&
              (release.assets ?? []).some(
                (asset) => asset.name === "app-update.json",
              ),
          );
          if (!target?.tag_name) {
            continue;
          }
          const base = `https://github.com/soci-art/SkyAutoPianoApp/releases/download/${target.tag_name}/app-update.json`;
          for (const url of ghSources(base)) {
            try {
              const update = await readUpdate(url);
              if (update) {
                return verdict(update);
              }
            } catch {
              // Try the next source.
            }
          }
        } catch {
          // Try the next API source.
        }
      }
      for (const url of APP_FEED_SOURCES) {
        try {
          const update = await readUpdate(url);
          if (update) {
            return verdict(update);
          }
        } catch {
          // Try the next source.
        }
      }
      return "检测更新失败：更新源暂时访问不了（检查网络后重试）";
    });

  // Spec item 25: the picture-in-picture switch is an empty shell -
  // tapping it explains the feature is still experimental and the
  // switch stays off (0.3.2: the explanation is a dialog).
  const pipTap = () => {
    setPipOn(false);
    showDialog("画中画", "画中画还在试验阶段，做好了会在更新里说明。");
  };

  const setSpeed = (value: number) => {
    if (busy) {
      return;
    }
    setBusy(true);
    piano
      .setspeed(value.toFixed(2))
      .then(() => {
        // 0.4.0: the segmented control / stepper already shows the
        // new speed, so success stays silent; failures still dialog.
        refreshStatus(false);
      })
      .catch((error: Error) => showDialog("变速", `失败：${String(error)}`))
      .finally(() => setBusy(false));
  };

  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <List
          modifiers={[navigationTitle(strings.title)]}
        >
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
            <StatusRow
              dot={
                service.status === "failed"
                  ? RED
                  : service.status === "running" || service.enabled
                    ? GREEN
                    : GRAY
              }
              label="服务状态"
              value={
                service.status === "running"
                  ? "运行中"
                  : service.status === "failed"
                    ? `启动失败${service.error ? `：${service.error}` : ""}`
                    : service.enabled
                      ? "已开启"
                      : "未开启"
              }
            />
            <Alert
              title={dialog?.title ?? ""}
              isPresented={dialog !== null}
              onIsPresentedChange={(presented) => {
                if (!presented) {
                  setDialog(null);
                }
              }}
            >
              <Alert.Trigger>
                <HStack spacing={8}>
                  <Text
                    modifiers={[
                      foregroundStyle(
                        playState === "playing"
                          ? GREEN
                          : playState === "paused"
                            ? ORANGE
                            : GRAY,
                      ),
                      font({ weight: "bold", size: 13 }),
                    ]}
                  >
                    ●
                  </Text>
                  <Text>{playerLine || "状态读取中…"}</Text>
                </HStack>
              </Alert.Trigger>
              <Alert.Actions>
                <Button
                  label="好"
                  role="cancel"
                  onPress={() => setDialog(null)}
                />
              </Alert.Actions>
              <Alert.Message>
                <Text>{dialog?.message ?? ""}</Text>
              </Alert.Message>
            </Alert>
            <StatusRow
              dot={
                calibratedFlag && calFound !== null && calFound >= 15
                  ? GREEN
                  : ORANGE
              }
              label="键格校准"
              value={
                !calText
                  ? "读取中…"
                  : !calibratedFlag
                    ? calText
                    : calFound === null
                      ? "已保存 · 完整度未验证"
                      : calFound >= 15
                        ? "已识别 · 15/15"
                        : `识别不完整 · 缺 ${calMissing.length} 个`
              }
            />
            {calibratedFlag && calFound === null ? (
              <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>
                这个校准是以前存的，没记完整度——重新识别一次并保存，就能确认是不是 15 个键全识别到了。
              </Text>
            ) : null}
            {calibratedFlag && calFound !== null && calFound < 15 ? (
              <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>
                {`没识别到：第 ${calMissing.join("、")} 键。重新识别一次可以补上。`}
              </Text>
            ) : null}
            <BlockButton
              primary
              label={strings.detect}
              onPress={() =>
                step("识别按键位置", async () => {
                  const result = await piano.recognize();
                  if (!result) {
                    return "识别失败，没有返回结果——先回游戏确认 15 个键完整显示在屏幕上，再回来重试。";
                  }
                  setPendingFit(result.fit);
                  setPendingFoundKeys(result.foundKeys ?? []);
                  return result.text;
                })
              }
            />
            {pendingFit ? (
              <BlockButton
                primary
                label={`保存识别到的坐标（${pendingFit.x0}/${pendingFit.y0}/${pendingFit.dx}/${pendingFit.dy}）`}
                onPress={() =>
                  step("保存校准", async () => {
                    // Carry the truly measured keys along so the
                    // saved record holds its completeness (0.4.5);
                    // without them the save stays "unverified".
                    const message = await piano.savecal({
                      ...pendingFit,
                      foundKeys: pendingFoundKeys,
                    });
                    setPendingFit(null);
                    setPendingFoundKeys([]);
                    refreshStatus(false);
                    return message ?? "已保存";
                  })
                }
              />
            ) : null}
            {pendingFit ? (
              <BlockButton
                label="丢弃这次识别"
                onPress={() => {
                  setPendingFit(null);
                  setPendingFoundKeys([]);
                  showDialog("识别按键位置", "已丢弃这次识别结果，坐标没改。");
                }}
              />
            ) : null}
            <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>
              {isApp
                ? appFeed
                  ? `${strings.currentVersion}：${appFeed}${appBuild ? `(${appBuild})` : ""}`
                  : `${strings.currentVersion}：读取中…`
                : `${strings.currentVersion}：${VERSION}`}
              {feedVersion && !isApp
                ? versionNewer(feedVersion, VERSION)
                  ? `（仓库有 ${feedVersion}，去 Swipt 的仓库更新）`
                  : feedVersion === VERSION
                    ? "（已是最新版）"
                    : ""
                : ""}
            </Text>
            <HStack spacing={10}>
              <BlockButton label="刷新状态" onPress={() => refreshStatus(true)} />
              {isApp ? (
                <BlockButton label={strings.update} onPress={checkAppUpdate} />
              ) : (
                <BlockButton
                  label={strings.update}
                  onPress={() => step("检测更新", () => piano.checkupdate())}
                />
              )}
            </HStack>
          </Section>

          <Section title={strings.importTitle}>
            <BlockButton
              primary
              label={strings.clipboard}
              onPress={() =>
                step("剪贴板导入", async () => {
                  const message = await piano.clipboard();
                  loadMine(mySearch.value);
                  return message ?? "";
                })
              }
            />
            <BlockButton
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
              <EntryRow
                glyph="乐"
                color="#0A84FF"
                label={strings.builtin}
                value={isApp ? undefined : `${libTotal || 1623} 首`}
              />
            </NavigationLink>
            {isApp ? (
              <NavigationLink value="hotpage">
                <EntryRow glyph="热" color="#FF375F" label="热门歌曲" />
              </NavigationLink>
            ) : null}
            <NavigationLink value="minelib">
              <EntryRow
                glyph="我"
                color="#BF5AF2"
                label={strings.library}
                value={`${mineTotal} 首`}
              />
            </NavigationLink>
            <BlockButton
              primary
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
              <EntryRow
                glyph="列"
                color="#30D158"
                label="播放列表"
                value={
                  nowPlaying
                    ? "播放中"
                    : queueMode === "shuffle"
                      ? "随机列表"
                      : `${queue.length} 首`
                }
              />
            </NavigationLink>
            <BlockButton
              primary
              label={strings.play}
              onPress={() => step("播放", () => piano.play())}
            />
            <BlockButton
              label="停止"
              onPress={() => step("停止", () => piano.stop())}
            />
            <BlockButton
              danger
              label="清除播放列表"
              onPress={() =>
                step("清除播放列表", async () => {
                  const view = await piano.queueclear();
                  if (view) {
                    setQueue(view.entries);
                    setQueueMode(view.mode ?? "normal");
                  }
                  return "播放列表已清空";
                })
              }
            />
          </Section>

          <Section title={strings.speed}>
            <Picker
              selection={
                speed === 0.8 ? 0 : speed === 1 ? 1 : speed === 1.25 ? 2 : null
              }
              onSelectionChange={(index) => {
                const value = [0.8, 1, 1.25][index as number];
                if (value) {
                  setSpeed(value);
                }
              }}
              modifiers={[pickerStyle("segmented")]}
            >
              <Text modifiers={[tag(0)]}>慢 0.8×</Text>
              <Text modifiers={[tag(1)]}>原速 1.0×</Text>
              <Text modifiers={[tag(2)]}>快 1.25×</Text>
            </Picker>
            <Stepper
              label={`自定义速度 ${speed.toFixed(2)}×`}
              value={Math.round(speed * 100)}
              step={5}
              min={50}
              max={200}
              onValueChange={(value) => setSpeed(value / 100)}
            />
            <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>
              速度从下一首开始生效。
            </Text>
          </Section>

          <Section title="画中画">
            <Toggle
              label="画中画"
              isOn={pipOn}
              onIsOnChange={(on) => {
                if (on) {
                  pipTap();
                } else {
                  setPipOn(false);
                }
              }}
            />
            <Text>
              弹琴时切到游戏，屏幕角落会留一个小窗，显示正在弹的歌名、进度和下一首。做好之前先放个开关在这里，点了会说明情况。
            </Text>
          </Section>

          <Section title="通知防误触">
            <Text>
              弹琴时如果来了通知横幅、或者切出了光遇，播放会立刻暂停，不会点错。第一次点开始播放时会提醒你先开专注模式（只提醒一次）。
            </Text>
            <Toggle
              label="自动滑掉通知并继续"
              isOn={autoSwipe}
              onIsOnChange={(on) => {
                setAutoSwipe(on);
                piano.setautoswipe(on ? "on" : "off").catch(() => undefined);
              }}
            />
          </Section>

          <Section title={strings.dot}>
            <Text>{strings.dotBody}</Text>
            {isApp ? (
              <>
                <BlockButton
                  primary
                  label="自动添加快捷指令（需已配对）"
                  onPress={() =>
                    step("自动添加", async () => {
                      const a = await piano.addshortcut("pauseresume");
                      const b = await piano.addshortcut("next");
                      const c = await piano.addshortcut("stop");
                      // While the import links are unready, all
                      // three replies are the same sentence — say
                      // it once, not three times (same fix as the
                      // native side).
                      return [...new Set([a, b, c].filter(Boolean))].join("；");
                    })
                  }
                />
                <BlockButton
                  label="添加「暂停/继续」"
                  onPress={() =>
                    step("添加快捷指令", () => piano.addshortcut("pauseresume"))
                  }
                />
                <BlockButton
                  label="添加「下一首」"
                  onPress={() =>
                    step("添加快捷指令", () => piano.addshortcut("next"))
                  }
                />
                <BlockButton
                  label="添加「停止播放」"
                  onPress={() =>
                    step("添加快捷指令", () => piano.addshortcut("stop"))
                  }
                />
                <Text>
                  绑定路径：设置 → 辅助功能 → 触控 → 辅助触控 → 自定义操作（单点＝暂停/继续、轻点两下＝下一首、长按＝停止）。
                </Text>
                <BlockButton
                  label="自动前往辅助触控（需已配对）"
                  onPress={() =>
                    step("自动设置", () => piano.gotoassistive())
                  }
                />
              </>
            ) : null}
            <BlockButton label={strings.back} onPress={exit} />
          </Section>
          <BottomSpacer />
        </List>

        <NavigationDestination value="tutorial">
          <List
            modifiers={[navigationTitle(strings.tutorial)]}
          >
            <Section title="准备">
              <Text>
                {isApp
                  ? "1. 打开 LocalDevVPN，确认已连接；回到本页打开「播放服务」开关。"
                  : "1. 打开 LocalDevVPN，确认 Swipt 已连接；回到本页打开「播放服务」开关。"}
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
                {isApp
                  ? "6. 先在「快捷指令」App 里建三个快捷指令：动作都选「运行弹琴操作」，分别选光遇弹琴的暂停/继续、下一首、停止。再去系统设置 → 辅助功能 → 触控 → 辅助触控：打开小圆点，把「单点」绑暂停/继续、「轻点两下」绑下一首、「长按」绑停止。"
                  : "6. 先在「快捷指令」App 里建三个快捷指令：动作都选「运行 Swiplet 动作」，分别选光遇弹琴的暂停/继续、下一首、停止。再去系统设置 → 辅助功能 → 触控 → 辅助触控：打开小圆点，把「单点」绑暂停/继续、「轻点两下」绑下一首、「长按」绑停止。"}
              </Text>
              <Text>
                7. 弹琴时把小圆点拖到屏幕角落，别压在琴键上。
              </Text>
            </Section>
            <Section title="更新">
              <Text>
                {isApp
                  ? "8. 状态区的「检测更新」会连 GitHub 检查有没有新版 App（带国内直连镜像兜底）；曲库随 App 一起更新。提示有新版时，按提示去发行版页面下载新版安装包。"
                  : "8. 状态区的「检测更新」和曲库的「检测曲库更新」都连 GitHub（带国内直连镜像兜底）；提示有新版时，去 Swipt 的仓库页刷新订阅即可更新。"}
              </Text>
            </Section>
            <BottomSpacer />
          </List>
        </NavigationDestination>

        <NavigationDestination value="builtinlib">
          {isApp ? (
            <List
              modifiers={[navigationTitle(strings.builtin)]}
            >
              <Section>
                <TextField
                  placeholder={`搜索歌名（共 ${libTotal || 1623} 首）`}
                  text={builtinSearch}
                />
                <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>
                  按歌名首字母排好了，上下滑就能翻完整曲库；搜索只是筛选。
                </Text>
              </Section>
              {fullLib === null ? (
                <Section>
                  <Text>曲库加载中…</Text>
                </Section>
              ) : (
                (() => {
                  const q = builtinSearch.value.trim().toLowerCase();
                  const shown = q
                    ? fullLib.filter((song) =>
                        song.name.toLowerCase().includes(q),
                      )
                    : fullLib;
                  if (shown.length === 0) {
                    return (
                      <Section>
                        <Text>没找到这首歌——换个歌名试试。</Text>
                      </Section>
                    );
                  }
                  const groups = new Map<string, SongEntry[]>();
                  for (const song of shown) {
                    const key = song.section ?? "#";
                    const bucket = groups.get(key);
                    if (bucket) {
                      bucket.push(song);
                    } else {
                      groups.set(key, [song]);
                    }
                  }
                  return [...groups.entries()].map(([letter, songs]) => (
                    <Section key={letter} title={letter}>
                      {songs.map((song) => songRow(song, addToQueue))}
                    </Section>
                  ));
                })()
              )}
              <Section>
                <Text modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}>{`全部 ${libTotal || 1623} 首 · 点右边的＋加入播放列表`}</Text>
              </Section>
              <Section>
                <BlockButton
                  label={strings.builtinCheck}
                  onPress={() =>
                    step("检测曲库更新", () => piano.checklibupdate())
                  }
                />
              </Section>
              <BottomSpacer />
            </List>
          ) : (
            <List
              modifiers={[navigationTitle(strings.builtin)]}
            >
              <Section>
                <TextField placeholder="搜索歌名或作者" text={builtinSearch} />
                <BlockButton
                  primary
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
                  {builtin.map((song) => songRow(song, addToQueue))}
                </Section>
              ) : null}
              <Section>
                <BlockButton
                  label={strings.builtinCheck}
                  onPress={() =>
                    step("检测曲库更新", () => piano.checklibupdate())
                  }
                />
              </Section>
              <BottomSpacer />
            </List>
          )}
        </NavigationDestination>

        <NavigationDestination value="minelib">
          <List
            modifiers={[navigationTitle(strings.library)]}
          >
            <Section title={`${strings.library} · ${mineTotal} 首`}>
              <TextField placeholder="搜索我的歌曲" text={mySearch} />
              <BlockButton
                primary
                label="搜索"
                onPress={() => loadMine(mySearch.value)}
              />
              {mine.length === 0 ? <Text>{strings.libraryEmpty}</Text> : null}
              {mine.map((song) => (
                <SwipeActions key={song.id}>
                  {songRow(song, addToQueue)}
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
            <BottomSpacer />
          </List>
        </NavigationDestination>

        <NavigationDestination value="hotpage">
          <List
            modifiers={[navigationTitle("热门歌曲")]}
          >
            <Section>
              <Text>网易云、QQ 音乐、酷狗、汽水四家的热歌榜合在一起，只留下曲库里有的歌。榜单每天更新。</Text>
              <BlockButton
                primary
                label="刷新榜单"
                onPress={() =>
                  step("热门歌曲", async () => {
                    const payload = await piano.fetchhot();
                    setHotLoaded(true);
                    if (!payload) {
                      return "榜单没拉到——检查网络后重试。";
                    }
                    const { date, rows } = parseHot(payload);
                    if (rows.length === 0) {
                      return "榜单拉到了，但曲库里暂时没有榜上的歌。";
                    }
                    storeHot(date, rows);
                    return `榜单已刷新：四榜整合，曲库里有 ${rows.length} 首${date ? `（榜单日期 ${date}）` : ""}。`;
                  })
                }
              />
            </Section>
            {hot ? (
              <Section
                title={`四榜整合 · 曲库里有 ${hot.rows.length} 首${hot.date ? ` · ${hot.date}` : ""}`}
              >
                {hot.rows.map((song) => songRow(song, addToQueue))}
              </Section>
            ) : (
              <Section>
                <Text>
                  {hotLoaded
                    ? "榜单还没拉到——检查网络后点上面的刷新。"
                    : "榜单加载中…"}
                </Text>
              </Section>
            )}
            <BottomSpacer />
          </List>
        </NavigationDestination>

        <NavigationDestination value="queuepage">
          <List
            modifiers={[navigationTitle("播放列表")]}
          >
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
                    <VStack alignment="leading" spacing={6}>
                      <HStack spacing={10}>
                        <Text
                          modifiers={[foregroundStyle(GRAY), font({ size: 14 })]}
                        >
                          {`${index + 1}`}
                        </Text>
                        <VStack alignment="leading" spacing={2}>
                          <Text modifiers={[font({ weight: "semibold", size: 16 })]}>
                            {song.name}
                          </Text>
                          <Text
                            modifiers={[foregroundStyle(GRAY), font({ size: 13 })]}
                          >
                            {song.meta}
                          </Text>
                        </VStack>
                        <Spacer />
                        {nowPlaying && queuePos === index + 1 ? (
                          <Text
                            modifiers={[
                              foregroundStyle(GREEN),
                              font({ weight: "bold", size: 13 }),
                            ]}
                          >
                            播放中
                          </Text>
                        ) : null}
                        <Text
                          modifiers={[foregroundStyle(GRAY), font({ size: 18 })]}
                        >
                          ≡
                        </Text>
                      </HStack>
                      <Picker
                        selection={
                          song.gear === 0.8
                            ? 1
                            : song.gear === 1
                              ? 2
                              : song.gear === 1.25
                                ? 3
                                : 0
                        }
                        onSelectionChange={(sel) => {
                          const gear = [0, 0.8, 1, 1.25][sel as number];
                          if (gear === undefined || gear === song.gear) {
                            return;
                          }
                          piano
                            .queuesetgear({ index, gear })
                            .then((view) => {
                              if (view) {
                                setQueue(view.entries);
                                setQueueMode(view.mode ?? "normal");
                              }
                            })
                            .catch(() => undefined);
                        }}
                        modifiers={[pickerStyle("segmented")]}
                      >
                        <Text modifiers={[tag(0)]}>全局</Text>
                        <Text modifiers={[tag(1)]}>慢</Text>
                        <Text modifiers={[tag(2)]}>原速</Text>
                        <Text modifiers={[tag(3)]}>快</Text>
                      </Picker>
                    </VStack>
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
            <BottomSpacer />
          </List>
        </NavigationDestination>
      </NavigationStack>
    </Host>
  );
}
