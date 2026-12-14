/** Run: npx tsx src/domain/order-status.test.ts */
import { npCodeToShipmentStatus, shipmentToOrderStatus, syncedOrderStatus, formatOrderNumber } from "./order-status.js";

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

// NP tracking code → shipment status
eq(npCodeToShipmentStatus("1"), "CREATED", "1 created");
eq(npCodeToShipmentStatus(2), "CANCELLED", "2 deleted");
eq(npCodeToShipmentStatus("3"), null, "3 not found → leave as is");
for (const c of ["4", "41", "5", "6", "101", "104", "111", "112"]) eq(npCodeToShipmentStatus(c), "IN_TRANSIT", `${c} in transit`);
eq(npCodeToShipmentStatus("7"), "ARRIVED", "7 at branch");
eq(npCodeToShipmentStatus("8"), "ARRIVED", "8 at postomat");
for (const c of ["9", "10", "11", "106"]) eq(npCodeToShipmentStatus(c), "RECEIVED", `${c} received`);
for (const c of ["102", "103", "108"]) eq(npCodeToShipmentStatus(c), "REFUSED", `${c} refused`);
eq(npCodeToShipmentStatus("105"), "RETURNED", "105 storage stopped");
eq(npCodeToShipmentStatus("999"), null, "unknown code");

// shipment status → order funnel
eq(shipmentToOrderStatus("ARRIVED"), "SHIPPED", "arrived keeps SHIPPED");
eq(shipmentToOrderStatus("RECEIVED"), "DELIVERED", "received → DELIVERED");
eq(shipmentToOrderStatus("REFUSED"), "REFUSED", "refused → REFUSED");
eq(shipmentToOrderStatus("RETURNED"), "RETURNED", "returned → RETURNED");
eq(shipmentToOrderStatus("CANCELLED"), null, "cancelled TTN does not move the order");

// sync never reopens an order the manager already closed (QA: returned order became SHIPPED, stock deducted twice)
eq(syncedOrderStatus("CONFIRMED", "IN_TRANSIT"), "SHIPPED", "sync: confirmed → shipped");
eq(syncedOrderStatus("SHIPPED", "RECEIVED"), "DELIVERED", "sync: shipped → delivered");
eq(syncedOrderStatus("SHIPPED", "ARRIVED"), null, "sync: shipped stays");
eq(syncedOrderStatus("SHIPPED", "REFUSED"), "REFUSED", "sync: shipped → refused");
for (const c of ["DELIVERED", "RETURNED", "CANCELLED", "REFUSED"] as const)
  for (const sh of ["CREATED", "IN_TRANSIT", "ARRIVED", "RECEIVED", "REFUSED", "RETURNED"] as const)
    eq(syncedOrderStatus(c, sh), null, `sync: closed ${c} not changed by ${sh}`);

eq(formatOrderNumber("SB", 1n), "SB-1001", "order number");
eq(formatOrderNumber("SB", 42n), "SB-1042", "order number 42");

console.log(`${failed === 0 ? "✅" : "❌"} order-status: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
