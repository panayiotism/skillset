// skillset's own version, from its package.json.

import { readFileSync } from "node:fs";

export const SKILLSET_VERSION: string = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
).version;
