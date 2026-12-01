import { describe, expect, it } from "vitest";
import { initialHash, mailFilters, mailHref, messageNumber, parseSearch } from "./navigation";

describe("mail navigation", () => {
  it("keeps a bookmarked custom folder and its selected message", () => {
    expect(initialHash("#7/42")).toBe("#/7/42");
    expect(initialHash("")).toBe("#/inbox");
  });

  it("round-trips a search and a plus-address on a message link", () => {
    const filters = { q: "00123 & proof", recipient: "proofs+print@example.org", unread: true };
    const href = mailHref({ folder: "starred", messageId: 7, filters });
    const [path, query] = initialHash(href).split("?");
    expect(path).toBe("#/starred/7");
    expect(mailFilters(parseSearch(query))).toEqual(filters);
  });

  it("preserves a false-looking search term and omits an inactive unread filter", () => {
    expect(mailFilters(parseSearch("?q=false&unread=false"))).toEqual({ q: "false" });
  });

  it("doesn't open a different message when an ID exceeds integer precision", () => {
    expect(messageNumber("9007199254740993")).toBeUndefined();
    expect(messageNumber("12x")).toBeUndefined();
    expect(messageNumber("247")).toBe(247);
  });
});
