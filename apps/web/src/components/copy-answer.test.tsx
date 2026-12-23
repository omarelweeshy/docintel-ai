import { describe, expect, it } from "vitest";
import { answerText } from "./copy-answer";

const cite = (
  filename: string,
  page_number: number | null,
  chunk_id = "c",
) => ({
  document_id: "d",
  filename,
  page_number,
  chunk_id,
  snippet: "",
});

describe("copy answer", () => {
  it("adds each source once, with its page", () => {
    expect(
      answerText("30 minutes.", [
        cite("handbook.pdf", 1, "a"),
        cite("handbook.pdf", 1, "b"),
        cite("policy.txt", null),
      ]),
    ).toBe("30 minutes.\n\nSources: handbook.pdf, page 1; policy.txt");
  });
  it("copies the answer alone when there is no source", () => {
    expect(answerText("I could not find this.", [])).toBe(
      "I could not find this.",
    );
  });
});
