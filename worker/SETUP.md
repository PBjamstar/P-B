# Secure forms: one-time setup (about 10 minutes)

The apply and appeal forms used to contain the Discord webhook address in the page itself, so anyone could read it and spam #website-applications. Now the forms talk to a small free Cloudflare Worker, and only the Worker knows the webhook.

## 1. Replace the old webhook (it is public, so it must be thrown away)
1. In Discord, open **#website-applications** → Edit Channel → **Integrations** → **Webhooks**.
2. Delete the old webhook (named "PB Application Bot" / "PB Appeal Bot").
3. Click **New Webhook**, name it anything, and click **Copy Webhook URL**. Keep this URL private.

## 2. Create the Worker
1. Go to https://dash.cloudflare.com and sign up (free).
2. Left menu: **Workers & Pages** → **Create** → **Create Worker**. Name it `pb-forms` and click **Deploy**.
3. Click **Edit code**. Delete everything in the editor and paste the whole contents of `pb-forms-worker.js`. Click **Deploy**.
4. Go to the Worker's **Settings** → **Variables and Secrets** → **Add**:
   - Type **Secret**, name `WEBHOOK_URL`, value = the new webhook URL from step 1. Save and deploy.
5. Copy the Worker address shown at the top (it looks like `https://pb-forms.yourname.workers.dev`).

## 3. Point the website at the Worker
Open `site-config.js` and put the Worker address between the quotes:

    window.PB_FORMS_URL = 'https://pb-forms.yourname.workers.dev';

Commit and push. Until you do this, the forms show "being set up, please use Discord" and send nothing.

## 4. Test
Submit a test application on the website. It should appear in #website-applications within a few seconds.

## Notes
- The Worker only accepts requests from https://pbjamstar.github.io, rejects anyone under 18 on the application, ignores bots, allows one submission a minute per person, and stops text from pinging @everyone.
- If you ever move the site to another address, add a variable `ALLOWED_ORIGIN` to the Worker with the new address.

## Updating the Worker later (for example when the Suggestions page was added)
Cloudflare → Workers & Pages → `pb-forms` → **Edit code** → delete everything → paste the whole of `pb-forms-worker.js` → **Deploy**. The secret and settings stay as they are.
