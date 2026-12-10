import { expect, it } from "vitest";
import { restoredDisplayParts } from "./agent-display-name.ts";

it("restoredDisplayParts keeps a stored name and otherwise falls to the folder tier, never an address", () => {
  expect(restoredDisplayParts({ lastName: "修登录页", lastProjectName: "demo" })).toEqual({
    name: "修登录页",
    customName: null,
    defaultFolderName: null,
  });
  expect(restoredDisplayParts({ lastName: null, lastProjectName: "demo" })).toEqual({
    name: "demo",
    customName: null,
    defaultFolderName: "demo",
  });
  expect(restoredDisplayParts({ lastName: null, lastProjectName: null })).toEqual({
    name: "/",
    customName: null,
    defaultFolderName: "/",
  });
});
