// oxlint-disable effecttsgo/node-builtin-import -- git's object ids are SHA-1, which Effect's Crypto does not offer synchronously
import * as NodeCrypto from "node:crypto";

/** The id git gives these bytes as a file, which says whether two versions are the same. */
export const gitBlobId = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
