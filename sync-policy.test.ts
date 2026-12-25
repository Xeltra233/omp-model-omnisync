import { describe, expect, test } from "bun:test";
import { shouldApplyToRole } from "./sync-policy";

describe("OmniSync receiver role protection", () => {
  test("applies to the default role and sessions without a recorded role", () => {
    expect(shouldApplyToRole("default")).toBe(true);
    expect(shouldApplyToRole(undefined)).toBe(true);
  });

  test("preserves named roles such as slow and smol", () => {
    expect(shouldApplyToRole("slow")).toBe(false);
    expect(shouldApplyToRole("smol")).toBe(false);
  });
});
