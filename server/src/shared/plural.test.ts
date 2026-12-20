import assert from "node:assert/strict";
import { pluralUk } from "./plural.js";

const f = (n: number) => pluralUk(n, "позиція", "позиції", "позицій");
for (const [n, w] of [[1, "позиція"], [2, "позиції"], [4, "позиції"], [5, "позицій"], [11, "позицій"], [12, "позицій"], [14, "позицій"], [21, "позиція"], [22, "позиції"], [25, "позицій"], [0, "позицій"], [111, "позицій"], [101, "позиція"]] as const) {
  assert.equal(f(n), w, `pluralUk(${n})`);
}
console.log("✅ plural: 13 passed");
