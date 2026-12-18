import { describe, expect, it } from "vitest";
import { SECRET_NAME, scrubSecrets } from "./secrets.js";

describe("scrubSecrets", () => {
  it("masks every occurrence, longest value first so overlapping values are masked whole", () => {
    const out = scrubSecrets("a=abcd1234 b=abcd1234xyz again abcd1234", { SHORT: "abcd1234", LONG: "abcd1234xyz" });
    expect(out).toBe("a=[secret SHORT] b=[secret LONG] again [secret SHORT]");
  });

  it("leaves values under 4 characters alone and handles regex characters literally", () => {
    expect(scrubSecrets("x=ab", { TINY: "ab" })).toBe("x=ab");
    expect(scrubSecrets("p=a.b*c(d)", { PASS: "a.b*c(d)" })).toBe("p=[secret PASS]");
    expect(scrubSecrets("p=aXbYcZd", { PASS: "a.b*c(d)" })).toBe("p=aXbYcZd");
  });

  it("is a no-op without secrets", () => {
    expect(scrubSecrets("hello", {})).toBe("hello");
  });
});

describe("SECRET_NAME", () => {
  it("accepts env-style upper-case names only", () => {
    for (const ok of ["A", "GITHUB_TOKEN", "K2_X"]) expect(SECRET_NAME.test(ok), ok).toBe(true);
    for (const bad of ["", "a", "1A", "A-B", "A B", `A${"B".repeat(64)}`]) expect(SECRET_NAME.test(bad), bad).toBe(false);
  });
});
