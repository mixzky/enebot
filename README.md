# Discord Music Bot

A small Discord music bot that joins your voice channel and plays audio from a YouTube URL.

## Setup

Use Node.js 22.12 or newer for the current Discord voice library. Node 20 may load the project, but npm will warn because `@discordjs/voice` officially targets Node 22.12+.

1. Install dependencies:

   ```powershell
   npm install
   ```

2. Copy `.env.example` to `.env`, then fill in:

   ```env
   DISCORD_TOKEN=your_bot_token_here
   DISCORD_CLIENT_ID=your_application_client_id_here
   DISCORD_GUILD_ID=your_test_server_id_here
   ```

   `DISCORD_TOKEN` must be the token from **Discord Developer Portal > Bot > Reset Token / Copy Token**. Do not use the OAuth2 client secret or public key.

3. Invite the bot to your server from the Discord Developer Portal with these scopes:

   ```text
   bot
   applications.commands
   ```

   Give it permission to view channels, send messages, connect, and speak.

4. Register slash commands:

   ```powershell
   npm run deploy
   ```

5. Start the bot:

   ```powershell
   npm start
   ```

The first start downloads a local `yt-dlp` binary into `bin/`. That folder is ignored by git.

## Commands

- `/play url:<youtube-url>` joins your voice channel and plays or queues the URL.
- `/dropplay` opens a Discord input box for a YouTube URL, then plays or queues it.
- `/queue` shows what is playing and what is queued.
- `/nowplaying` shows the current song and requester.
- `/pause` pauses playback.
- `/resume` resumes playback.
- `/skip` skips the current song.
- `/stop` clears the queue and leaves voice.
- `/voicecheck` tests whether the bot can join your voice channel without playing YouTube audio.

## Docker

Build and run the bot:

```powershell
docker compose up -d --build
```

Deploy slash commands from the container:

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

Publish the image to Docker Hub:

```powershell
docker login

docker buildx create --use --name enebot-builder

docker buildx build `
  --platform linux/amd64,linux/arm64 `
  -t bluewhale17/enebot:latest `
  --push .
```

Your friend can run the published image with their own `.env`:

```powershell
docker run -d `
  --name enebot `
  --restart unless-stopped `
  --env-file .env `
  -v ${PWD}/cookies.txt:/app/cookies.txt:ro `
  -v enebot-ytdlp:/app/bin `
  bluewhale17/enebot:latest
```

Or they can use the hosted-server Compose file:

```bash
mkdir enebot
cd enebot

# Copy docker-compose.host.yml into this folder as docker-compose.yml.
# Copy .env.host.example into this folder as .env, then fill in their bot token.
# Put cookies.txt in this same folder.

docker compose pull
docker compose run --rm bot npm run deploy
docker compose up -d
docker compose logs -f bot
```

To update later after you push a new image:

```bash
docker compose pull
docker compose up -d
```

If they do not want to use `cookies.txt`, remove `YT_DLP_COOKIES_FILE=/app/cookies.txt` from `.env` and remove the `./cookies.txt:/app/cookies.txt:ro` volume line from the Compose file.

If Docker created a folder named `cookies.txt`, stop the container, delete that folder, then put a real Netscape-format cookies file there:

```bash
docker compose down
rm -rf cookies.txt
# upload or copy the real cookies.txt file here
docker compose up -d
```

For Docker hosting, prefer a cookies file instead of browser cookies. Put `cookies.txt` next to `docker-compose.yml`, set this in `.env`, and uncomment the `cookies.txt` volume line in `docker-compose.yml`:

```env
YT_DLP_COOKIES_FILE=/app/cookies.txt
```

`YT_DLP_COOKIES_FROM_BROWSER=chrome:Default` is useful on your Windows machine, but it usually will not work inside a server container unless you also set up a browser profile inside that container.

## Notes

- This project uses slash commands, so the bot does not need Discord's privileged Message Content intent.
- If YouTube blocks a video or asks for login, set `YT_DLP_COOKIES_FROM_BROWSER=chrome:Default`, `edge:Default`, or `firefox` in `.env` while logged into YouTube in that browser. If browser cookies still fail, export a Netscape-format `cookies.txt` file and set `YT_DLP_COOKIES_FILE=./cookies.txt`.
- Audio prefers YouTube's original WebM/Opus stream when available, avoiding a quality-losing re-encode.
- If the source cannot be sent directly, the bot falls back to 48 kHz stereo Opus at `320k`. Lower `AUDIO_BITRATE` in `.env` only if your network becomes unstable.
- Global slash commands can take a while to update. Use `DISCORD_GUILD_ID` while testing for instant command updates.
- If `/play` says the bot could not connect to voice, run `/voicecheck` and check the terminal logs. The bot needs to reach Discord voice WebSocket and UDP servers from this machine/network.
