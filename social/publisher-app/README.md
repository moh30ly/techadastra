# Adastra Social Publisher

A Windows desktop app for Adastra's social posts. Built the same way as the Aid Gaza Publisher
(Electron + React + electron-vite, Windows installer and portable .exe).

- **Write** a post once for LinkedIn, X and Instagram, with live character counts and a preview of the Instagram image
- **Publish now** or **schedule** it for a day and time (Istanbul time)
- **This week**: every post in the queue, with Edit, Publish now, Reject/Restore and Mark as posted
- **Posts automatically** when a post's time comes, through a normal Edge window where you are logged in
  (never sees your passwords; stops and asks you when a site wants a login or verification)
- **Accounts**: one login window for all three sites, and a Test button per site that posts nothing
- **Activity** log, runs in the tray when the window is closed, optional start with Windows
- Stays signed in (access key stored **encrypted** on your PC)

The posts and the schedule live on the server (`social/service`), so the admin page at `/social/` and this app
always show the same queue. Daily limits per site come from `social/settings.json`.

## On the server (once)
1. Make an access key: `openssl rand -hex 24`
2. Put it in `/opt/techadastra/.env` as `SOCIAL_AGENT_TOKEN=...`
3. Make sure each site has `"mode": "desktop"` in `social/settings.json`, then `docker compose up -d --build`

## Install on Windows
Either run the ready-made app (unzip, then double-click `Adastra Social Publisher.exe`), or build the installer:
```
cd C:\Dev\adastra-social-publisher
npm install
npm run build:win
```
The installer and the portable .exe are written to `dist\`.

The app is not code-signed, so Windows may say "Windows protected your PC" the first time: press **More info → Run anyway**.

## First run
1. Sign in with the website (`https://www.techadastra.com`) and the access key.
2. **Accounts → Open the login window**: log in to X, LinkedIn (a profile that is an admin of the company page)
   and Instagram as Adastra, then close the window.
3. Press **Test** for each site. It goes through a post but stops before the final button.
4. In **Settings**, check the LinkedIn company page admin address, and tick **Start with Windows** if you like.

## Development
```
npm install
npm run dev
```
`npm run typecheck` checks the TypeScript.
