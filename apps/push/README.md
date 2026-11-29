# fit&health push sender (optional)

A tiny Cloudflare Worker that does two optional jobs for fit&health:

1. **Reminders.** It delivers notifications (fast ending, medicine time, water…) even when the app is closed.
2. **Community foods.** It collects **requests** for missing foods and foods people **share**, and serves the foods you approve to every app.

The app works fully without it. Without it, **Me → Notifications** says "Not available on this site yet" and the Request and Share buttons don't appear.

**How it works.** The phone works out its own reminders for the week ahead from the diary and uploads only their times and texts. Once a minute, the Worker sends the ones that are due through the browser's push service (Google's on Android), encrypted so only the phone can read them. It never sees food, calories, weight or sleep, and it forgets a phone after 60 days without contact.

**Cost.** It fits Cloudflare's free plan (Workers, Cron Triggers, D1). Each minute it can send up to 45 notifications, plenty for personal use or a small group.

The site itself can live anywhere (Vercel, Cloudflare, GitHub Pages). Notifications appear under the site's own address.

## Setup (about 10 minutes)

You need Node 24+ and a free Cloudflare account. Run these in `apps/push`.

1. **Sign in to Cloudflare**
   ```
   npx wrangler@4 login
   ```
2. **Create the database.** Copy the `database_id` it prints into `wrangler.jsonc`.
   ```
   npx wrangler@4 d1 create fit-and-health-push
   ```
3. **Make the keys.** Put the **public** key in `wrangler.jsonc` (`VAPID_PUBLIC_KEY`). Keep the **private** key for step 6 and don't save it anywhere in the project.
   ```
   npm run keys
   ```
4. **Set your site's address** in `wrangler.jsonc` → `ALLOWED_ORIGINS`, e.g. `https://your-site.vercel.app` (no trailing slash; separate several with commas).
5. **Create the tables, then deploy.** Note the address deploy prints (`https://fit-and-health-push.<you>.workers.dev`).
   ```
   npx wrangler@4 d1 migrations apply fit-and-health-push --remote
   npx wrangler@4 deploy
   ```
6. **Add the private key as a secret.** Paste the private key from step 3 when asked.
   ```
   npx wrangler@4 secret put VAPID_PRIVATE_JWK
   ```
7. **Connect the site.** Set two build-time environment variables (on Vercel: Project → Settings → Environment Variables), then redeploy the site:
   - `VITE_PUSH_URL`: the Worker address from step 5
   - `VITE_VAPID_PUBLIC_KEY`: the public key from step 3
8. **Try it.** On Android, open the site in Chrome (or the installed app) → **Me → Notifications** → **Turn on notifications** → **Send a test**.

To check the Worker is up, open its address in a browser. It should show `{"ok":true,…}`. To see what it's doing: `npx wrangler@4 tail`.

## Community foods: requests, sharing and review

- **Request.** When a search doesn't find what someone eats, they tap **Request it**. Only the words they searched are sent, plus a random id kept on their phone, so one person counts once. You get a ranked list of what people are missing.
- **Share.** In **My foods**, people tap the heart on a food they made and say where the values come from (packet label, own recipe, website). It waits for your review. Impossible values, like 1,200 kcal per 100 g or more protein than the food weighs, are refused before they reach you.
- **Review** at `https://<your worker>/admin`, with the password you set as `ADMIN_TOKEN`. Approve (after fixing any value) or reject shared foods, and mark requests as added or dismissed. Approving a food also marks a request with the same name as added.
- **Delivery.** Apps check for new approved foods at most every 6 hours and add them to search as "Community". Removing a food on the review page removes it from everyone's search; diary entries already logged keep their values.
- Shared foods are public domain (CC0); contributors agree to that before sending.
- **Limits.** A person can request up to 40 foods and share up to 10 a day.

**Turn it on** (once, after updating the code). Run these in `apps/push`:

```
npx wrangler@4 d1 migrations apply fit-and-health-push --remote
npx wrangler@4 secret put ADMIN_TOKEN
npx wrangler@4 deploy
```

For `ADMIN_TOKEN`, choose a long password of your own (16+ characters). The app itself needs no new settings: it uses the same `VITE_PUSH_URL`.

## Notes

- **Android first.** iPhones receive web push only from apps added to the Home Screen (iOS 16.4+); not tested yet.
- **One site, one list.** Reminders follow the diary on the site where they were turned on. A second copy of the site (another domain) is a separate diary.
- **Changes reach the sender next time the app is open** (it re-plans on open and after every change). Reminders are planned 7 days ahead.
- **Rotating the keys** signs every phone out: they turn notifications on again.
- **API** (used by the app):
  - Reminders: `POST /v1/devices` (subscribe) · `PUT /v1/devices/:id` (replace upcoming reminders) · `POST /v1/devices/:id/snooze` · `POST /v1/devices/:id/test` · `DELETE /v1/devices/:id`
  - Foods: `POST /v1/foods/requests` · `POST /v1/foods/submissions` · `GET /v1/foods/community`
  - Review (password protected): `/admin` and `/v1/admin/*`
- Tests: `npm test` at the repo root runs `src/worker.test.ts` (sending, encryption, VAPID signing, validation) and `src/foods.test.ts` (requests, sharing, review) against SQLite in Node.
