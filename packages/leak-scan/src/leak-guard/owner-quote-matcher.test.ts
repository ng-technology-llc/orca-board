import { describe, expect, it } from "vitest";
import {
  createOwnerQuoteMatcher,
  stripCodeForProse,
  tokenizeMixedUnits,
} from "./owner-quote-matcher.ts";

const OWNER_QUOTE_CHINESE =
  "所有往外发的代码和留言都必须先过前台的五类检查，绝不许跳过任何一关直接发出去";
const OWNER_QUOTE_ENGLISH =
  "Every outbound code push and pull request comment must pass the five category front gate check before leaving";

describe("owner-quote-matcher (ADR 0018 & review bypass regressions)", () => {
  it("matches edited Chinese/English quotes and catches parenthetical 4-char insertion", () => {
    const matcher = createOwnerQuoteMatcher();
    matcher.addOwnerMessage(OWNER_QUOTE_CHINESE);
    matcher.addOwnerMessage(OWNER_QUOTE_ENGLISH);

    const editedZh = "> 所有往外发的代码和留言都必须先经过前台的五类检查，绝不允许跳过任何一关直接发出去";
    expect(matcher.inspect(editedZh)).toMatchObject({ matched: true, mode: "prose" });
    expect(matcher.inspect(OWNER_QUOTE_ENGLISH)).toMatchObject({ matched: true, mode: "prose" });

    // Review regression: 4-char parenthetical insertion in the middle must not split below 20 units
    const inserted = "所有往外发的代码和留言都必须先过前台（补充说明）的五类检查，绝不许跳过任何一关直接发出去";
    expect(matcher.inspect(inserted).matched).toBe(true);

    // Paraphrased summary stays cleanly below threshold
    expect(matcher.inspect("结论：出站前统一做五类检查，不通过则拦截。").matched).toBe(false);
    expect(tokenizeMixedUnits("汉字abc").map((t) => t.weight)).toEqual([1, 1, 2]);
  });

  it("catches 20-35 unit Chinese quotes smuggled inside inline backticks or fenced code blocks", () => {
    const quote32 = "这条交办人原话一共三十二个汉字哪怕塞进反引号或者代码围栏里也一样要拦";
    const matcher = createOwnerQuoteMatcher({ unstrippedThresholdUnits: 36 });
    matcher.addOwnerMessage(quote32);

    expect(matcher.inspect(`说明：\`${quote32}\``).matched).toBe(true);
    expect(matcher.inspect(`\`\`\`txt\n${quote32}\n\`\`\``).matched).toBe(true);
    expect(matcher.inspect(`\`\`\`ts\n// ${quote32}\n\`\`\``).matched).toBe(true);
    // Genuine ASCII code fence is still stripped in prose pass
    expect(stripCodeForProse("```ts\nconst x = 1;\n```")).not.toContain("const x");
  });
});
