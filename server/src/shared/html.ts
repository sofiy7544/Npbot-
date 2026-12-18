/**
 * Екранування тексту для Telegram parse_mode "HTML" (і будь-якого HTML без атрибутів): лише & < >.
 * Одне місце замість 17 однакових копій (рефакторинг 18.12.2026). Для атрибутів/XML (лапки) — НЕ підходить.
 */
export function esc(s: unknown): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
