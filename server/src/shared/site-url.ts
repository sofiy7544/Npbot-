/**
 * Сайт stanleybrand.com.ua працює лише по HTTPS (http редиректить).
 * Старі значення з http:// (збережені в CRM або змінних середовища) підвищуємо до https,
 * щоб боти, підказки ШІ, посилання в біо й фото завжди вели на https.
 */
const OWN_HTTP = /^http:\/\/((?:www\.)?stanleybrand\.com\.ua)(?=[/?#:]|$)/i;

export function httpsSite(url: string): string {
  return url.trim().replace(OWN_HTTP, "https://$1");
}
