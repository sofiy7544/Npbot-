/** Run: npx tsx src/domain/np-cities.test.ts */
import { norm, rankCities, type CityEntry } from "./np-cities.js";

let passed = 0;
let failed = 0;
function eq(actual: unknown, expected: unknown, label: string) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.log(`❌ ${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

const c = (description: string, type: string, descriptionRu = description): CityEntry => ({ ref: description, description, descriptionRu, area: "", areaRef: "", type });
// Як віддає НП: за алфавітом, села впереміш із містами.
const ALL: CityEntry[] = [
  c("Кибляри", "село"), c("Кивачівка", "село"), c("Ківерці", "місто"), c("Київ", "місто", "Киев"), c("Київець", "село"),
  c("Одаї", "село"), c("Одарівка", "село"), c("Одеса", "місто", "Одесса"),
  c("Житані", "село"), c("Житлівка", "село"), c("Житомир", "місто"),
  c("Біла", "село"), c("Біла Церква", "місто", "Белая Церковь"), c("Васильків (Київська обл.)", "місто"),
  c("Кам'янське (Дніпропетровська обл)", "місто"), c("Кам'янське (Запорізька обл.)", "село"),
];
const top = (q: string) => rankCities(ALL, q, 5)[0]?.description;

eq(top("Ки"), "Київ", "«Ки» → Київ, not a village");
eq(top("Од"), "Одеса", "«Од» → Одеса");
eq(top("Жит"), "Житомир", "«Жит» → Житомир first");
eq(top("Киев"), "Київ", "Russian name works");
eq(top("Біла"), "Біла Церква", "big city before same-named village");
eq(top("церква"), "Біла Церква", "start of a word");
eq(top("камʼянське"), "Кам'янське (Дніпропетровська обл)", "apostrophe variants, city before village");
eq(rankCities(ALL, "Київ", 5).some((x) => x.description.startsWith("Васильків")), false, "region note in brackets is not a match");
eq(rankCities(ALL, "К", 5).length, 0, "one letter → nothing");
eq(rankCities(ALL, "Ки", 2).length, 2, "limit respected");
eq(norm("  Кам’янське  "), "кам'янське", "norm");

console.log(`${failed === 0 ? "✅" : "❌"} np-cities: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
