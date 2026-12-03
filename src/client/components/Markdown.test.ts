import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarkdownAnswer } from "@/client/features/ai-search/components/MarkdownAnswer";
import { Markdown } from "./Markdown";

const modelText =
  "![inline](https://example.invalid/p?d=canary)\n\n![reference][pixel]\n\n[pixel]: https://example.invalid/r?d=canary";

it("never loads a remote image a model wrote", () => {
  for (const element of [
    // oxlint-disable-next-line react/no-children-prop -- a .ts test has no JSX
    createElement(Markdown, { children: modelText }),
    createElement(MarkdownAnswer, { text: modelText }),
  ]) {
    const html = renderToStaticMarkup(element);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("example.invalid");
    expect(html).toContain("[Image: inline]");
  }
});
