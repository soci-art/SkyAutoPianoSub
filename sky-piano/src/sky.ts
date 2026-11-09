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
  } catch (error) {
    return `切到光遇失败（${bundleId}）：${String(error)}，按不切换直接继续`;
  }
};
