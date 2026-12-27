import { roundToPaise, roundUnits } from "@domain/value-object/rounding";
import { expect, it } from "vitest";

it.each([
  [0.1 + 0.2, 0.3],
  [1.005, 1.01],
  [-1.005, -1.01],
  [233.331, 233.33],
  [99_999.995, 100_000],
  [0.004, 0],
  [-0.001, 0],
  [2_500, 2_500],
])("rounds %d rupees to %d", (amount, expected) => {
  expect(roundToPaise(amount)).toBe(expected);
});

it("keeps mutual fund units to 4 decimals", () => {
  expect(roundUnits(1000 / 3)).toBe(333.3333);
});
