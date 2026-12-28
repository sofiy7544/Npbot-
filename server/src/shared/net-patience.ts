/**
 * 28.12.2026: скільки чекати на одну спробу з'єднання.
 *
 * Node типово дає кожній адресі лише 250 мс («happy eyeballs»). Якщо перший пакет загубився, система
 * повторює його через 1 с і 3 с, але Node на той час уже повернув ETIMEDOUT — одна дрібна втрата в мережі
 * ставала помилкою. Саме так сервер магазину вранці 28.12 не міг достукатися до Telegram.
 * Діє на fetch, https і grammY: усі вони беруть це значення з net.
 */
import net from "node:net";

export const CONNECT_ATTEMPT_MS = 4_000;

export function patientConnect(ms = CONNECT_ATTEMPT_MS): void {
  net.setDefaultAutoSelectFamilyAttemptTimeout(ms);
}
