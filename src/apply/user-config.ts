// Reading and writing ~/.config/skillset/config.json.

import { join } from "node:path";
import { parseUserConfig, USER_CONFIG_FILE, type UserConfig } from "../domain/user-config.ts";
import { readJsonObject, writeJson } from "./json-file.ts";

export async function readUserConfig(configDir: string): Promise<UserConfig> {
  try {
    return parseUserConfig(await readJsonObject(join(configDir, USER_CONFIG_FILE)));
  } catch {
    return {};
  }
}

export async function updateUserConfig(
  configDir: string,
  change: (config: UserConfig) => UserConfig,
): Promise<UserConfig> {
  const next = change(await readUserConfig(configDir));
  await writeJson(join(configDir, USER_CONFIG_FILE), next);
  return next;
}
