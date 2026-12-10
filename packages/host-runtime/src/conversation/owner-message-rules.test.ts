import { describe, expect, it } from "vitest";
import { cleanClaudeOwnerText, stripAgyUserWrappers } from "./owner-message-rules.ts";

describe("cleanClaudeOwnerText", () => {
  it("drops local-command wrapper blocks and strips system-reminder tags", () => {
    expect(
      cleanClaudeOwnerText(
        "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>",
      ),
    ).toBeNull();
    expect(
      cleanClaudeOwnerText("<local-command-stdout>output only</local-command-stdout>"),
    ).toBeNull();
    expect(
      cleanClaudeOwnerText("<system-reminder>system only</system-reminder>"),
    ).toBeNull();
    expect(
      cleanClaudeOwnerText("<system-reminder>\nignored\n</system-reminder>\n  keep this text  "),
    ).toBe("keep this text");
  });
});

describe("stripAgyUserWrappers", () => {
  it("extracts USER_REQUEST body or strips injected system tags", () => {
    expect(
      stripAgyUserWrappers(
        "<USER_REQUEST>\n  hello owner  \n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>",
      ),
    ).toBe("hello owner");
    expect(
      stripAgyUserWrappers(
        "<EPHEMERAL_MESSAGE>temp</EPHEMERAL_MESSAGE>\n<USER_SETTINGS_CHANGE>cfg</USER_SETTINGS_CHANGE><SYSTEM_MESSAGE>sys</SYSTEM_MESSAGE>actual prompt",
      ),
    ).toBe("actual prompt");
    expect(
      stripAgyUserWrappers("<ADDITIONAL_METADATA>meta only</ADDITIONAL_METADATA>"),
    ).toBe("");
    expect(stripAgyUserWrappers("  plain message  ")).toBe("plain message");
  });
});
