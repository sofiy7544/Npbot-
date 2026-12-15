/**
 * Черга «по одному»: наступна задача стартує лише після завершення попередньої.
 * Сервер працює одним екземпляром (див. CLAUDE.md), тож цього досить, щоб два менеджери,
 * які одночасно оформлюють останній товар, не пройшли перевірку складу обидва.
 */
export function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return function run<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };
}
