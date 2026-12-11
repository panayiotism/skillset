// The user's own skillset settings, kept per machine in
// ~/.config/skillset/config.json. Pure: the model and its parsing.

export const USER_CONFIG_FILE = "config.json";

export interface UserConfig {
  /** The registry `init` writes into new manifests and `import` adds to. */
  registry?: string;
  /** The user said no to setup; the session hook stops offering it. */
  setupDismissed?: boolean;
  /** Projects where the user said no to `init`; the session hook stops offering it there. */
  initDismissed?: string[];
}

export function parseUserConfig(raw: unknown): UserConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const config: UserConfig = {};
  if (typeof r["registry"] === "string") config.registry = r["registry"];
  if (r["setupDismissed"] === true) config.setupDismissed = true;
  if (Array.isArray(r["initDismissed"])) {
    config.initDismissed = r["initDismissed"].filter((p): p is string => typeof p === "string");
  }
  return config;
}

/** Setup is done once a registry is chosen. */
export function isSetUp(config: UserConfig): boolean {
  return config.registry !== undefined;
}
