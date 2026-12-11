import { expect, it } from "vitest";
import { TerminalIdSchema } from "@orca-board/contract";
import { restoredDisplayParts } from "./agent-display-name.ts";

const terminalId = TerminalIdSchema.parse("m1:t2");

it("restoredDisplayParts keeps a stored name and otherwise falls to the folder tier, never an address", () => {
  expect(restoredDisplayParts({ terminalId, lastName: "修登录页", lastProjectName: "demo" })).toEqual({
    name: "修登录页",
    customName: null,
    defaultFolderName: null,
  });
  expect(restoredDisplayParts({ terminalId, lastName: null, lastProjectName: "demo" })).toEqual({
    name: "demo",
    customName: null,
    defaultFolderName: "demo",
  });
  expect(restoredDisplayParts({ terminalId, lastName: null, lastProjectName: null })).toEqual({
    name: "/",
    customName: null,
    defaultFolderName: "/",
  });
});

it.each(["t2", "t13p", "devbox/t2", "m1:t2", "  t2  "])(
  "restoredDisplayParts does not show the address %j that an older database stored as the name",
  (lastName) => {
    expect(restoredDisplayParts({ terminalId, lastName, lastProjectName: "demo" })).toEqual({
      name: "demo",
      customName: null,
      defaultFolderName: "demo",
    });
  },
);

it("restoredDisplayParts cleans a stored name the way a live one is cleaned", () => {
  const parts = restoredDisplayParts({ terminalId, lastName: " 修\u0007登录页 ", lastProjectName: "demo" });
  expect(parts.name).toBe("修 登录页");
});
