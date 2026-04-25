# Enebot Discord Music Bot

A Discord music bot that joins a voice channel, plays YouTube URLs, supports a queue, and can run locally or in Docker.

## Features

- Play YouTube video or playlist URLs with `/play`.
- Open a Discord URL input box with `/dropplay`.
- Open Ene's interactive control panel with `/music`.
- Queue songs from multiple users.
- Jump to a queued song from the `/queue` selector.
- Pause, resume, skip, stop, and show the queue.
- Show current playback progress with `/nowplaying`.
- Use YouTube's original WebM/Opus audio when available.
- Docker and Docker Hub friendly.

## Requirements

- Node.js 22.12 or newer.
- A Discord bot token.
- A Discord application client ID.
- Docker, if running the container version.

Node 20 may start the project, but `@discordjs/voice` officially targets Node 22.12+.

## Discord Setup

1. Open the Discord Developer Portal.
2. Create or open your application.
3. Go to **Bot** and copy the bot token.
4. Go to **OAuth2 > URL Generator**.
5. Select these scopes:

   ```text
   bot
   applications.commands
   ```

6. Give the bot permission to view channels, send messages, connect, and speak.
7. Invite the bot to your server.

This bot uses slash commands and does not need the privileged Message Content intent.

## Local Setup

Install dependencies:

```powershell
npm install
```

Copy the example environment file:

```powershell
Copy-Item .env.example .env
```

Fill in `.env`:

```env
DISCORD_TOKEN=your_bot_token_here
DISCORD_CLIENT_ID=your_application_client_id_here
DISCORD_GUILD_ID=your_test_server_id_here
AUDIO_BITRATE=320k
PLAYLIST_LIMIT=100
```

Register slash commands:

```powershell
npm run deploy
```

Start the bot:

```powershell
npm start
```

The first start downloads `yt-dlp` into `bin/`. That folder is ignored by git.

## Commands

- `/play url:<youtube-url>` plays or queues a YouTube video or playlist URL.
- `/dropplay` opens a Discord input box for a YouTube video or playlist URL.
- `/music` opens Ene's music control panel with queue, now playing, pause, resume, skip, and stop buttons.
- `/queue` shows the current queue with a paged selector for jumping to any queued song.
- `/nowplaying` shows the current song and playback time.
- `/pause` pauses playback.
- `/resume` resumes playback.
- `/skip` skips the current song.
- `/stop` clears the queue and leaves voice.
- `/voicecheck` tests the bot's voice connection.

The bot does not automatically post a new "Now Playing" message when the next queued song starts. Use `/nowplaying` when you want to check it.

Playlist URLs load up to `PLAYLIST_LIMIT` videos. The default is `100`.

Discord does not let bots attach actions to plain embed text, so queue jumping uses a native select menu below `/queue`. Use the first, previous, refresh, next, and last buttons to browse large queues.

## YouTube Cookies

Some YouTube videos require a logged-in browser session. For local Windows testing, you can use browser cookies:

```env
YT_DLP_COOKIES_FROM_BROWSER=chrome:Default
```

For Docker or cloud hosting, use a real `cookies.txt` file instead:

```env
YT_DLP_COOKIES_FILE=/app/cookies.txt
```

`cookies.txt` is secret. Do not commit it to GitHub and do not bake it into a Docker image.

To create a local `cookies.txt` from Chrome:

```powershell
cd C:\Users\Public\mcding\discordmusicbot

Remove-Item -Recurse -Force .\cookies.txt -ErrorAction SilentlyContinue

& "C:\Users\Public\mcding\discordmusicbot\bin\yt-dlp.exe" `
  --cookies-from-browser chrome:Default `
  --cookies "C:\Users\Public\mcding\discordmusicbot\cookies.txt" `
  --skip-download `
  "https://www.youtube.com/"
```

Make sure `cookies.txt` is a file, not a folder:

```powershell
Get-Item .\cookies.txt
```

## Docker Local Run

Build and start the bot:

```powershell
docker compose up -d --build
```

Deploy slash commands from Docker:

```powershell
docker compose run --rm bot npm run deploy
```

View logs:

```powershell
docker compose logs -f bot
```

Stop the bot:

```powershell
docker compose down
```

If you use `cookies.txt` locally with Docker, set this in `.env`:

```env
YT_DLP_COOKIES_FILE=/app/cookies.txt
```

Then uncomment the `cookies.txt` bind mount in `docker-compose.yml`.

## Docker Hub

The Docker image name is:

```text
bluewhale17/enebot:latest
```

Build and push the image:

```powershell
docker login

docker buildx create --use --name enebot-builder

docker buildx build `
  --platform linux/amd64,linux/arm64 `
  -t bluewhale17/enebot:latest `
  --push .
```

## Cloud Hosting

For a friend or server host, use `docker-compose.host.yml`. On the server:

```bash
mkdir enebot
cd enebot
```

Copy these files into that folder:

```text
docker-compose.host.yml
.env.host.example
```

Rename them:

```text
docker-compose.host.yml -> docker-compose.yml
.env.host.example -> .env
```

Fill in `.env` with that bot's own token:

```env
DISCORD_TOKEN=your_bot_token_here
DISCORD_CLIENT_ID=your_application_client_id_here
DISCORD_GUILD_ID=your_server_id_here
AUDIO_BITRATE=320k
AUDIO_DIRECT_OPUS=1
DISCORD_VOICE_TIMEOUT_MS=60000
PLAYLIST_LIMIT=100
YT_DLP_COOKIES_FILE=/app/cookies.txt
```

Put `cookies.txt` next to `docker-compose.yml`, then run:

```bash
docker compose pull
docker compose run --rm bot npm run deploy
docker compose up -d
docker compose logs -f bot
```

To update after a new image is pushed:

```bash
docker compose pull
docker compose up -d
```

If not using `cookies.txt`, remove `YT_DLP_COOKIES_FILE=/app/cookies.txt` from `.env` and remove the cookies bind mount from `docker-compose.yml`.

If Docker accidentally created a folder named `cookies.txt`, fix it:

```bash
docker compose down
rm -rf cookies.txt
# upload the real cookies.txt file here
docker compose up -d
```

## When To Deploy Slash Commands

Run this only when commands change:

```powershell
npm run deploy
```

or in Docker:

```powershell
docker compose run --rm bot npm run deploy
```

You need this after adding, removing, renaming, or changing command options. You do not need it for music playback fixes, Docker fixes, cookie fixes, or UI text changes.

## GitHub

This repo should not include secrets. These files are ignored:

```text
.env
cookies.txt
bin/
node_modules/
```

Source repository:

```text
https://github.com/mixzky/enebot.git
```

## Troubleshooting

- If `/play` cannot join voice, run `/voicecheck`.
- If YouTube says "Sign in to confirm you're not a bot", configure cookies.
- If Docker says `/app/cookies.txt` is a directory, delete the folder and replace it with a real cookies file.
- If slash commands do not appear, run `npm run deploy` again.
- If using global commands without `DISCORD_GUILD_ID`, Discord may take time to update them.
