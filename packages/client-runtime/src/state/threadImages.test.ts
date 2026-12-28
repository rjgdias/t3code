import { expect, it } from "vite-plus/test";

import { threadImagesToLoad } from "./threadImages.ts";

const MB = 1024 * 1024;

it("keeps what a page downloads by itself within its budget, small images first", () => {
  const page = (sizes: number[]) =>
    sizes.map((sizeBytes, index) => ({ attachmentId: `${index}`, sizeBytes }));

  expect([...threadImagesToLoad(page([3 * MB, 200_000, MB + 1, 300_000]))]).toEqual(["1", "3"]);

  const heavy = page(Array.from({ length: 24 }, () => 0.9 * MB));
  expect(threadImagesToLoad(heavy).size).toBe(6);
  expect(threadImagesToLoad(page(Array.from({ length: 24 }, () => 200_000))).size).toBe(24);
});
