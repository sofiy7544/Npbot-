/**
 * Помічник StanSmay для соцмереж (запускається на комп'ютері менеджера, НЕ на сервері).
 *   npm run helper -- pair https://<адреса CRM>   — один раз: вставити токен з CRM (Соцмережі → Акаунти → «Підключити комп'ютер»)
 *   npm run helper                               — працювати (вікно терміналу тримати відкритим)
 */
import readline from "node:readline/promises";
import { CrmClient, HelperRunner, HELPER_VERSION } from "./runner.js";
import { ensureDirs, helperHome, readConfig, writeConfig } from "./store.js";

async function pair(url: string | undefined) {
  if (!url || !/^https?:\/\//.test(url)) throw new Error("Вкажіть адресу CRM: npm run helper -- pair https://…");
  const u = new URL(url);
  if (u.protocol !== "https:" && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) throw new Error("Адреса CRM має бути https");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const token = (await rl.question("Вставте токен помічника з CRM: ")).trim();
  rl.close();
  if (!token.startsWith("shp_")) throw new Error("Це не токен помічника (має починатися з shp_)");
  const crm = new CrmClient({ crmUrl: u.origin, token });
  await crm.call("GET", "/hello");
  await writeConfig({ crmUrl: u.origin, token });
  console.log(`✅ Під'єднано до ${u.origin}. Дані збережено в ${helperHome()} (лише на цьому комп'ютері).`);
}

async function run() {
  const c = await readConfig();
  if (!c) throw new Error("Спершу: npm run helper -- pair https://<адреса CRM>");
  await ensureDirs();
  const crm = new CrmClient(c);
  await crm.call("GET", "/hello");
  console.log(`StanSmay помічник ${HELPER_VERSION}: під'єднано до ${c.crmUrl}. Не закривайте це вікно. Ctrl+C — зупинити.`);
  const runner = new HelperRunner(crm);
  const stop = () => {
    console.log("Зупиняюсь, закриваю вікна браузера…");
    runner.stop();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await runner.run();
}

const [cmd, arg] = process.argv.slice(2);
(cmd === "pair" ? pair(arg) : run()).catch((e) => {
  console.error("❌", e instanceof Error ? e.message : e);
  process.exit(1);
});
