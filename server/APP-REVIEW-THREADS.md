# Threads App Review — `threads_keyword_search` і `threads_manage_mentions`

Що подати в Meta App Review для двох дозволів. Тексти для форми — **англійською** (їх можна копіювати як є).
Відео — за сценарієм нижче (екранний запис CRM, 2–4 хв на кожен дозвіл, англійські підписи або озвучка).

## URL-и для форми (App settings → Basic і Use case → Access the Threads API → Settings)

| Поле | Значення |
|---|---|
| Privacy Policy URL | `https://stanleybrand.com.ua/privacy.html` |
| User data deletion — instructions URL | `https://stanleybrand.com.ua/privacy.html#delete` |
| Data deletion callback URL | `https://npbot-production.up.railway.app/api/integrations/threads/callback` |
| Uninstall callback URL | `https://npbot-production.up.railway.app/api/integrations/threads/callback` |
| Redirect callback URL (OAuth) | `https://npbot-production.up.railway.app/api/integrations/threads/callback` |
| Deletion status page (повертається Meta в полі `url`) | `https://npbot-production.up.railway.app/api/integrations/threads/deletion?code=<confirmation_code>` |
| Website | `https://stanleybrand.com.ua` |

Callback приймає `POST` з `signed_request` (HMAC-SHA256, ключ — Threads App Secret), видаляє токен і всі дані
Threads і відповідає `{ "url": "…/deletion?code=…", "confirmation_code": "…" }`. Невірний підпис → 400.

## Перед записом відео

1. Use cases → Access the Threads API → **Permissions**: додати `threads_keyword_search` і `threads_manage_mentions`
   (standard access вже працює для тестувальників застосунку).
2. App roles → **Threads Tester**: @krismasdeyson і другий тестовий акаунт (з нього будуть «чужі» пости й згадки).
3. CRM → Налаштування → Threads → поставити галочку **«+ дозволи для App Review»** → «Підключити Threads».
   Вікно Threads має показати всі дозволи, зокрема два нові, — це перший кадр відео.
4. CRM → Маркетинг → Threads → «Спостерігач»: теми (напр. `stanley cup`, `термокухоль`), режим «З підтвердженням», ліміт 10.
5. З тестового акаунта: опублікувати пост зі словом `stanley cup` і пост зі згадкою `@krismasdeyson`.

---

## 1. `threads_keyword_search`

### How will your app use this permission? (EN)

> StanSmay is a small independent shop in Ukraine (stanleybrand.com.ua) that sells genuine Stanley tumblers and
> bottles. The shop owner uses our private CRM (only the owner and 1–2 staff members can log in) to find recent
> public Threads posts about topics the shop knows well — for example "stanley cup", "термокухоль" (travel mug),
> "coffee to go" — using the keyword search endpoint with search_type TOP or RECENT.
>
> For each post found, the CRM shows the post text and a link, and our AI suggests a short, helpful comment that
> answers the author's question (for example how to keep a drink hot, or how to tell an original from a fake).
> Drafts never contain links, prices or sales pitches; posts about politics, tragedies, competitors' customers or
> negative topics are skipped automatically.
>
> **A human approves every comment** with ✅ in the CRM (or edits / rejects it). Only then does our server publish
> the reply to that recently searched post via the Threads reply endpoint (reply_to_id), with strict limits: at most
> 10–20 comments per day, at least several minutes between comments, never two similar texts, a global
> "Stop everything" button. We do not like, repost or follow automatically and do not message users privately.
>
> We store only the post id, author username, text, permalink and timestamp needed to show the post in the CRM, and
> delete them on request or when the app is removed (data deletion callback). Search queries are limited well below
> the 2,200 per 24 h limit (a few topics, at most once per hour).

### Screencast script (EN subtitles)

1. **00:00** Browser, `https://npbot-production.up.railway.app/crm` → log in as the shop owner.
   *Subtitle:* "StanSmay CRM — private, used by the shop owner and staff."
2. **00:10** Settings → Threads → tick "+ App Review permissions" → **Connect Threads** → Threads consent screen
   listing `threads_basic`, …, `threads_keyword_search`, `threads_manage_mentions` → **Allow** → back in the CRM,
   card shows "@krismasdeyson connected". *Subtitle:* "The shop account grants threads_keyword_search."
3. **00:35** Marketing → Threads → **Observer**: show topics (`stanley cup`, `термокухоль`), mode "With approval",
   daily limit 10. *Subtitle:* "The owner chooses a few topics. Nothing is posted without approval."
4. **00:50** Click **🔎 Search now** (Знайти зараз) → list of found posts (author, text, link "Open in Threads").
   *Subtitle:* "Public posts returned by keyword_search."
5. **01:10** Open one post: AI draft comment under it, the reason why it is relevant, "skipped" posts with reasons
   (politics / negative). *Subtitle:* "Drafts never include links or prices; sensitive posts are skipped."
6. **01:30** Edit the draft (✏️), then **✅ Approve**. Status → "In queue" → "Published" with a permalink.
   *Subtitle:* "A human approves every comment; the server publishes it as a reply to the searched post."
7. **01:50** Click the permalink → the comment is visible on threads.com under the tester's post.
8. **02:05** Show daily counter (1 / 10) and the **⛔ Stop everything** button; press it → observer and auto
   replies switch off. *Subtitle:* "Strict daily limits and a global kill switch."
9. **02:20** Settings → Threads → **Disconnect**; mention the data deletion callback and the privacy page
   `stanleybrand.com.ua/privacy.html#delete`.

---

## 2. `threads_manage_mentions`

### How will your app use this permission? (EN)

> When someone mentions our shop account @krismasdeyson in a Threads post (for example "thanks @krismasdeyson for
> my new tumbler!" or "@krismasdeyson do you have the 40oz in pink?"), the shop owner wants to answer it quickly and
> politely. Our CRM reads the account's mentions (GET /{user-id}/mentions) only to find the media id of a post the
> owner opened in the CRM via "Add post" (or sent to our Telegram bot), so that the owner can reply to it.
>
> The CRM shows the post and 1–3 AI-suggested reply drafts. Drafts contain no links, prices or selling; complaints
> and order problems are flagged for a human. **The owner picks a draft and clicks "Send"**; only then does our
> server publish one reply to that post via the Threads reply endpoint. "Copy + open post" is always available as a
> manual alternative. We never reply automatically to mentions, never message users privately, and apply the same
> daily limits and "Stop everything" button as for other replies.
>
> We store only the post id, username, text and permalink needed for this, and delete them on request or when the
> app is removed (data deletion callback).

### Screencast script (EN subtitles)

1. **00:00** Log in to the CRM; Settings → Threads shows the connected account and granted scopes
   (incl. `threads_manage_mentions`). *Subtitle:* "The shop account granted threads_manage_mentions."
2. **00:15** On a phone / second browser (tester account) — publish "Do you have the 40oz in pink, @krismasdeyson?"
   and copy its link.
3. **00:30** CRM → Marketing → Threads → **🔗 Add post** → paste the link and the post text → **Add**.
   *Subtitle:* "The owner adds a post that mentions the shop."
4. **00:45** Card shows the embedded post preview (oEmbed, display only) and the drafts; the **🚀 Send** button is
   visible. *Subtitle:* "The mentions endpoint gives us the post id, so the owner can reply from the CRM."
5. **01:05** Owner reads the drafts, picks draft 2 and clicks **Send** → the post card shows "used (API)"; the reply
   appears in Observer → queue → "Published" with a permalink.
   *Subtitle:* "One reply, sent only after the owner clicks Send."
6. **01:20** Open the permalink: the reply is under the tester's post.
7. **01:30** Add a post that does NOT mention us → no Send button, only **Copy + open post**.
   *Subtitle:* "Without a mention (or search) the app cannot reply — the owner posts manually."
8. **01:45** Show daily limits and **⛔ Stop everything**; Settings → Threads → Disconnect; privacy page with
   data deletion instructions.

---

## Нотатки для подання (UA)

- Відео — без реальних персональних даних клієнтів (тестові акаунти).
- Тестові дані для рецензента: логін у CRM створити окремий (роль «Менеджер»), пароль передати в полі
  «Instructions for reviewer». У CRM ✅ і «Відправити» може натиснути й менеджер; змінювати перемикачі — лише власник.
- Що НЕ робимо (варто написати рецензенту, якщо спитає): не парсимо threads.com, не використовуємо неофіційні API,
  не автоматизуємо браузер, не публікуємо коментарі під чужими постами без підтвердження людиною.
- oEmbed (`GET graph.threads.com/v1.0/oembed`) використовується **лише для показу** поста в CRM — нічого не
  зберігаємо й не аналізуємо (цього вимагають умови Meta). Текст для ІІ вставляє власник.
- Авто-відповіді ІІ (етап 8) — лише під **нашими власними** постами (`threads_manage_replies`, вже є), з лімітами
  100 на добу і ≥ 60 с між відповідями; до цього App Review не стосується.
