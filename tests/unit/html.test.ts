import { describe, it, expect } from "vitest";
import { stripThinkingTags, sanitizeTelegramHtml } from "../../src/util/html";

describe("stripThinkingTags", () => {
  it("removes a single <think>...</think> block", () => {
    expect(stripThinkingTags("<think>рассуждения</think>\nОтвет")).toBe("Ответ");
  });

  it("removes multi-line thinking block", () => {
    const input = "<think>\nшаг 1\nшаг 2\n</think>\n\nГотово.";
    expect(stripThinkingTags(input)).toBe("Готово.");
  });

  it("removes multiple thinking blocks", () => {
    const input = "<think>A</think> text <think>B</think> more";
    expect(stripThinkingTags(input)).toBe("text  more");
  });

  it("returns text unchanged when no thinking block present", () => {
    expect(stripThinkingTags("Просто ответ.")).toBe("Просто ответ.");
  });

  it("returns empty string when only a thinking block", () => {
    expect(stripThinkingTags("<think>only thinking</think>")).toBe("");
  });
});

describe("sanitizeTelegramHtml — thinking tags do not leak", () => {
  it("<think> tag content is not shown when stripThinkingTags is applied first", () => {
    const raw = "<think>секрет</think>\n<b>Ответ</b>";
    const result = sanitizeTelegramHtml(stripThinkingTags(raw));
    expect(result).not.toContain("секрет");
    expect(result).toContain("<b>Ответ</b>");
  });
});
