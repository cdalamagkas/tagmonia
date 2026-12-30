import { assertEquals } from "@std/assert";
import { compareFronts } from "../../server/covers/status.ts";

Deno.test("square tolerance is inclusive in both orientations and protects the best mapped front", () => {
  const square = { width: 800, height: 800 };
  const wide = { width: 1280, height: 720 };
  const scan = { width: 1000, height: 950 };
  const portrait = { width: 950, height: 1000 };
  for (const current of [scan, portrait]) {
    assertEquals(compareFronts(square, [current, wide])?.preferCurrent, true);
    assertEquals(compareFronts(square, [wide, current])?.preferCurrent, true);
    assertEquals(compareFronts(wide, [current])?.preferCurrent, true);
  }
  assertEquals(compareFronts(square, [{ width: 949, height: 1000 }]), undefined);
  assertEquals(compareFronts(square, [wide]), undefined);
  assertEquals(compareFronts(scan, [square]), undefined);
  assertEquals(compareFronts(wide, []), undefined);
  assertEquals(compareFronts(wide, [{ width: 1920, height: 1080 }])?.preferCurrent, true);
});
