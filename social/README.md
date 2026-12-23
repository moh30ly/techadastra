# Social posting service

Posts to LinkedIn (1 a day), X (1 a day, to stay within the free X API plan) and Instagram (3 a day) for Adastra, **only after you approve each post**.
It runs on server 1 as one more container next to the website, with an admin page at
**https://www.techadastra.com/social/**.

```
 Claude fills the next 7 days (daily) ─┐
 or you add social/queue/*.json  ──────┼─▶  /social/ admin page  ─▶  you approve  ─▶  posted on time
                                       ┘     (edit · change · reject)
```

- Nothing is posted until a post is **Approved**. With `"autoApprove": true` in `settings.json` (currently on), new posts are approved
  automatically and go out at their time unless you press **Reject** first. A post you marked **Change** still waits for you.
- Times are Istanbul time, shifted by a few minutes per post so they don't look robotic.
- Instagram posts get a branded image card, made automatically and served from `/social-media/`.
- A post that couldn't go out within 3 hours (server off, keys missing) is marked **Missed**, not sent late.
- If a network rejects its keys, that network is **paused** and the admin page says why. Fix the key, then press **Resume**.
- The service starts in **test mode** (`SOCIAL_DRY_RUN=1`): approved posts are marked posted, but nothing is sent.

## 1. Update the server

```bash
cd /opt/techadastra && git pull
```

Add these lines to `/opt/techadastra/.env` (use your own long password):

```bash
SOCIAL_ADMIN_PASSWORD=pick-a-long-password
SOCIAL_DRY_RUN=1
```

```bash
docker compose up -d --build
```

Open https://www.techadastra.com/social/ and sign in. You'll see this week's and next week's posts.
Nothing else is needed in aaPanel: the existing proxy already sends `/social/` to the Docker site.

## 2. Connect the networks

Put each key in `/opt/techadastra/.env` on the server only. Never in the repository, and never in a chat.
After editing `.env`, run `docker compose up -d` and press **Check connection** on the admin page.

### X (Twitter)
X apps made on or after 1 December 2026 can only post with **OAuth 2.0**, so the service connects with a button, like LinkedIn.
1. Sign in at https://developer.x.com with the @techadastra account and open your app.
2. In the app's **User authentication settings**:
   - App permissions: **Read and write**
   - Type of app: **Web App, Automated App or Bot**
   - Callback URI / Redirect URL: `https://www.techadastra.com/social/oauth/x/callback`
   - Website URL: `https://www.techadastra.com`
3. In **Keys and tokens**, under **OAuth 2.0 keys**, copy the **Client ID** and **Client Secret** into `.env`:
   ```bash
   X_CLIENT_ID=...
   X_CLIENT_SECRET=...
   ```
4. Run `docker compose up -d`, open `/social/`, press **Connect X** and allow access as @techadastra.
   The service renews the 2-hour access token by itself. If X ever says the connection is gone, press **Connect X** again.

Older apps (made before December 2026) can instead use the OAuth 1.0a keys `X_API_KEY`, `X_API_SECRET`,
`X_ACCESS_TOKEN` and `X_ACCESS_SECRET`; those are only used when `X_CLIENT_ID` is empty.

**Desktop helper:** `"mode": "desktop"` (on now for all three) means a small program on your Windows PC posts
through a normal Edge window where you are logged in. Setup: `social/desktop/README.md`.

**Posting to X by hand (free):** `"mode": "manual"` under `x` in `settings.json` (on now) means the service never
posts to X itself, so no API credit is used. When a post's time comes, the page marks it **Ready to post**. Press
**Post on X**: X opens with the text filled in. Post it, then press **Mark as posted** (pasting the post's link is optional).
Remove `"mode": "manual"` to go back to automatic posting through the API.

X is set to 1 post a day. Check the plan your app is on in the X developer portal; to post more, raise `perDay` and add times for `x` in `settings.json`.

### LinkedIn (company page)
1. At https://www.linkedin.com/developers/apps, create a **new app just for this** and link it to the **Adastra Tech and Consultancy** page.
   A page admin must verify the link (app **Settings** → **Verify**).
2. Under **Products**, request **Community Management API** and add **nothing else** to this app.
   LinkedIn only offers it on an app with no other products. If "Share on LinkedIn" or "Sign In with LinkedIn" is already added, the button is greyed out.
   LinkedIn reviews the request, which can take a few days to weeks.
3. Under **Auth**, add this redirect URL: `https://www.techadastra.com/social/oauth/linkedin/callback`
4. Copy the Client ID and Client Secret. Then find the page's numeric ID: open the page's admin view,
   and the address looks like `linkedin.com/company/12345678/admin/`.
   ```bash
   LINKEDIN_CLIENT_ID=...
   LINKEDIN_CLIENT_SECRET=...
   LINKEDIN_ORG_ID=12345678
   ```
5. Run `docker compose up -d`, then press **Connect LinkedIn** on the admin page and approve.
   LinkedIn's access lasts 60 days. The admin page shows the days left; press **Reconnect LinkedIn** before it runs out.

### Instagram
1. The Instagram account must be a **Business** or **Creator** account (Instagram app → Settings → Account type).
2. At https://developers.facebook.com, create an app (type **Business**) and add the **Instagram** product.
   Choose **API setup with Instagram login**.
3. Add the @techadastra account and generate an access token. Give it the
   `instagram_business_basic` and `instagram_business_content_publish` permissions.
   The same screen shows the account's numeric **Instagram user ID**.
   ```bash
   IG_USER_ID=...
   IG_ACCESS_TOKEN=...
   ```
The token lasts 60 days, and the service renews it automatically every week.

### Claude (daily drafts, optional)
With an Anthropic API key, Claude checks once a day and writes a post for every empty slot in the next 7 days (`drafting.daysAhead` in settings.json). Right now that is one LinkedIn and one Instagram post a day, plus one X post that waits on the admin page for you to post by hand.
It follows `social/brand.md`, avoids repeating recent posts, and learns from your rejections and notes.
The **Rewrite** button on each post also uses it.
```bash
ANTHROPIC_API_KEY=...
```
Create the key at https://console.anthropic.com (API keys). A week of drafts is one request, roughly well under a US dollar.
Without a key, you write posts yourself (Edit) or add a queue file.

## 3. Go live
When the networks show **Connected** and **Check connection** succeeds, set `SOCIAL_DRY_RUN=0` in `.env`.
Then run `docker compose up -d`. From then on, approved posts are really published.

## Changing things

| What | Where |
|---|---|
| Times, posts per day, languages, drafting day | `social/settings.json` |
| What the posts talk about, tone, things to never say | `social/brand.md` |
| Posts written by hand | `social/queue/<week>.json` (same format as `2026-12-07.json`) |

Commit and push changes to these files, then run `git pull` on the server. They are picked up within 10 minutes; no rebuild is needed.
In a queue file, `"status": "approved"` approves a post straight away. Leave it out and the post waits on the admin page.

## For developers
- Code: `social/service/` (Node 22; MariaDB tables `social_posts`, `social_state`, `social_log`, created automatically).
- Tests: `cd social/service && npm install && SOCIAL_DIR=.. npm test`.
- It uses the same database as the contact form, or set `SOCIAL_DATABASE_URL`.
- `X_API_BASE`, `LINKEDIN_API_BASE`, `LINKEDIN_AUTH_BASE` and `IG_API_BASE` point the connectors at test servers.
