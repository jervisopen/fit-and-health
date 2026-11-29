# fit&health push sender (optional)

A tiny Cloudflare Worker that delivers fit&health reminders (fast ending, medicine time, water…) even when the app is closed. The app works fully without it; without it, the **Me → Notifications** page says "Not available on this site yet".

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

## Notes

- **Android first.** iPhones receive web push only from apps added to the Home Screen (iOS 16.4+); not tested yet.
- **One site, one list.** Reminders follow the diary on the site where they were turned on. A second copy of the site (another domain) is a separate diary.
- **Changes reach the sender next time the app is open** (it re-plans on open and after every change). Reminders are planned 7 days ahead.
- **Rotating the keys** signs every phone out: they turn notifications on again.
- **API** (used by the app): `POST /v1/devices` (subscribe) · `PUT /v1/devices/:id` (replace upcoming reminders) · `POST /v1/devices/:id/snooze` · `POST /v1/devices/:id/test` · `DELETE /v1/devices/:id`.
- Tests: `npm test` at the repo root runs `src/worker.test.ts` (sending, encryption, VAPID signing, validation) against SQLite in Node.
