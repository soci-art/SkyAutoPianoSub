import * as device from "@swipt/api/device";

/**
 * Screen geometry and Sky discovery, shared by the player service
 * and the recognition module.
 */

/** Normalize a reported screen size to landscape (long side first). */
export const landscapeSize = (info: {
  screen: { width: number; height: number };
}) => {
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

/** Find the Sky edition actually installed on this phone. */
export const findSkyBundleId = async (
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

/** Bring Sky to the front, then wait for it to settle. Never throws. */
export const launchSky = async (signal: AbortSignal): Promise<string> => {
  const bundleId = await findSkyBundleId(signal);
  if (!bundleId) {
    return "没找到光遇 App（已装 App 名单里没有），按不切换直接继续";
  }
  try {
    await device.launchApplication(bundleId, { signal });
    await sleep(800, { signal });
    return `已切到光遇（${bundleId}）`;
  } catch {
    // 1.0.3(3): retry once. The device log (2026-12-11 00:56:42)
    // shows the first attempt failing because another app was
    // still in front after the wait, while Grace's own second tap
    // — the same launch issued again — succeeded twice (00:59:38,
    // 01:05:13). A failed first attempt is therefore worth one
    // re-issue before giving up; the retry costs nothing when the
    // first attempt succeeds. Worst case is two waits (see the
    // launchLimit note in the Go core), only when the game truly
    // cannot come to the front.
    try {
      await device.launchApplication(bundleId, { signal });
      await sleep(800, { signal });
      return `已切到光遇（${bundleId}）`;
    } catch (retryError) {
      return `切到光遇失败（${bundleId}）：${String(retryError)}，按不切换直接继续`;
    }
  }
};

/**
 * Make sure Sky is the frontmost app before notes are submitted,
 * and do nothing when it already is. The foreground read is cheap;
 * launchSky (launch + up to launchLimit wait, with one retry) runs
 * only when another app is in front, so the common case — the game
 * already front — costs one state read and no launch. Never throws:
 * a failed foreground read falls through to launchSky, and
 * launchSky itself never throws, so callers play on regardless.
 * 1.0.3(3): the next-song failure (Grace 2026-12-11 01:28) left no
 * Shortcuts error — the action ran, but its touches landed on
 * whatever app was in front instead of the game — so every
 * song-start face now goes through here.
 */
export const ensureSkyForeground = async (
  signal: AbortSignal,
): Promise<void> => {
  const bundleId = await findSkyBundleId(signal);
  if (bundleId) {
    try {
      const fg = (await device.foregroundApplication.get({ signal })) ?? "";
      if (fg === bundleId) {
        return;
      }
    } catch {
      // A failed foreground read must not block playback: fall
      // through to launchSky below.
    }
  }
  await launchSky(signal);
};
