// oxlint-disable effecttsgo/node-builtin-import -- picks the data folder before any module reads it
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Electron from "electron";

import { resolveForkHome } from "./app/forkHome.ts";

if (Electron.app.isPackaged) {
  process.env.T3CODE_HOME = resolveForkHome({
    configured: process.env.T3CODE_HOME,
    homeDirectory: NodeOS.homedir(),
    path: NodePath,
  });
}

require("./compileCache.cjs");
require("./main.cjs");
