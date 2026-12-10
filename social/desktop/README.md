# Adastra desktop poster (Windows)

Posts the approved posts from the admin page (`/social/`) through a normal, visible Microsoft Edge window on your PC,
where you are logged in to X, LinkedIn and Instagram yourself.

- It never sees or types your passwords. You log in once; Edge keeps the login in the `profile` folder.
- It never solves captchas or verification codes. When a site asks you to log in or verify, it stops posting to that
  site and the admin page tells you to log in again.
- At most one post per site per day (the `perDay` limits in `social/settings.json`).
- Using a site this way goes against its terms. A site that notices can restrict the account. Your call.

## 1. On the server (once)

1. Make a long random token:
   ```bash
   openssl rand -hex 24
   ```
2. Add it to `/opt/techadastra/.env`:
   ```
   SOCIAL_AGENT_TOKEN=the-token
   ```
3. In `social/settings.json`, set `"mode": "desktop"` for each site the PC should post to, then:
   ```bash
   docker compose up -d --build
   ```

## 2. On the Windows PC (once)

1. Install **Node.js LTS** from https://nodejs.org (the default options are fine).
2. Copy this `desktop` folder to the PC, for example to `C:\AdastraPoster`.
3. Double-click **setup.bat**. It installs what it needs and opens `config.json` in Notepad.
   Paste the token from step 1 into `"token"`, check `"linkedinPageAdminUrl"` (your company page's admin
   address), save and close Notepad.
4. Double-click **login.bat**. Edge opens X, LinkedIn and Instagram. Log in to each as Adastra
   (for LinkedIn, a profile that is an admin of the company page). Close Edge when done.
5. Double-click **test.bat**. It goes through one post on each site but stops before the final Post button,
   and saves screenshots to the `shots` folder. Each site should say "OK, everything was found".

## 3. Run it

Double-click **start.bat** and leave its window open (minimised is fine). Every 5 minutes it asks the server
what is due. When something is, an Edge window opens, posts it, and closes. The admin page shows the helper as
"running on your PC" and each post as Posted, usually with a link.

To start it with Windows: press Win+R, type `shell:startup`, Enter, and put a shortcut to `start.bat` in that folder.

If the PC is off, posts wait for up to 12 hours (`desktopWindowHours` in `settings.json`), then show as Missed.

## When something goes wrong

- **"log in again"** on the admin page: close start.bat, run login.bat, log in, close Edge, run start.bat.
- **A post shows Failed**: the message says which button was not found, and the `shots` folder has a screenshot.
  Sites change their layout from time to time; send the screenshot to whoever maintains this.
- **"Check …: could not confirm it went out"**: look at the site. If it went out, press Mark as posted on the admin
  page; if not, press Send again.
