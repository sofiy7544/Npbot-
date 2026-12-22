/**
 * Оплата після створення ТТН: скільки зайвого візьмуть на пошті. Аудит 22.12.2026.
 * Запуск: npx tsx src/domain/incoming-payment.test.ts
 */
import { codOverchargeAfterPayment } from "./incoming-payment.js";

let ok = 0;
let fail = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) ok++;
  else {
    fail++;
    console.error("❌", name, extra ?? "");
  }
}

const order = { total: 2800, shippingCost: 0 };
check("ТТН без наложки — зайвого немає", codOverchargeAfterPayment(order, 2800, null) === 0);
check("ТТН без наложки (0) — зайвого немає", codOverchargeAfterPayment(order, 200, 0) === 0);
check("ТТН на 2800, клієнт сплатив усе 2800 → зайві 2800", codOverchargeAfterPayment(order, 2800, 2800) === 2800);
check("ТТН на 2800, прийшла передоплата 200 → зайві 200", codOverchargeAfterPayment(order, 200, 2800) === 200);
check("ТТН на 2600 уже з урахуванням передоплати 200 → зайвого немає", codOverchargeAfterPayment(order, 200, 2600) === 0);
check("наложка менша за борг — зайвого немає", codOverchargeAfterPayment(order, 200, 2000) === 0);
check("переплата не дає від'ємного боргу", codOverchargeAfterPayment(order, 5000, 2600) === 2600);
// Доставка в сумі замовлення не входить у «товари».
check("сума з доставкою 120: товари 2680, сплачено 200, ТТН 2680 → зайві 200", codOverchargeAfterPayment({ total: 2800, shippingCost: 120 }, 200, 2680) === 200);

console.log(`incoming-payment: ${ok} passed, ${fail} failed`);
if (fail) process.exit(1);
