// oxlint-disable effecttsgo/node-builtin-import -- Windows path rules on every platform.
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveForkHome } from "./forkHome.ts";
import { clearStaleGpuCaches, resolveUserDataPath } from "./DesktopUserData.ts";

it.effect("keeps the packaged app's profile apart from every official one", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fork-profile-" });
    for (const official of ["t3code", "t3code-v2", "T3 Code (Alpha)"]) {
      yield* fs.makeDirectory(path.join(directory, official));
      yield* fs.writeFileString(path.join(directory, official, "Local State"), "official");
    }
    const profile = yield* resolveUserDataPath({
      appDataDirectory: directory,
      isDevelopment: false,
    });
    assert.equal(profile, path.join(directory, "ipanema-code"));
    assert.isFalse(yield* fs.exists(path.join(profile, "Local State")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.each([
  [undefined, "C:\\Users\\ana\\.ipanema-code"],
  ["c:\\users\\ana\\.T3\\", "C:\\Users\\ana\\.ipanema-code"],
  ["D:\\dados", "D:\\dados"],
])("never opens the official app's data folder (T3CODE_HOME %s)", (configured, expected) => {
  const path = NodePath.win32;
  assert.equal(resolveForkHome({ configured, homeDirectory: "C:\\Users\\ana", path }), expected);
});

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([{ profile: "written by Electron 44.10.0", marker: "44.10.0" }])(
  "clears GPU caches $profile once when Electron 44.10.1 starts",
  ({ marker }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
      for (const name of gpuCacheDirectories) {
        yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
        yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
      }
      yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
      yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
      if (marker !== undefined) {
        yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
      }

      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

      const survivingCaches: Array<string> = [];
      for (const name of gpuCacheDirectories) {
        if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
      }
      assert.deepStrictEqual(survivingCaches, []);
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
        "profile",
      );
      assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

      yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
      yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
        "44.10.1 shaders",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
