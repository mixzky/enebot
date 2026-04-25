const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const YTDlpWrap = require('yt-dlp-wrap-plus').default;

const binaryName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const defaultBinaryPath = path.join(__dirname, '..', 'bin', binaryName);
const audioBitrate = normalizeAudioBitrate(process.env.AUDIO_BITRATE) || '320k';
const directOpusEnabled = process.env.AUDIO_DIRECT_OPUS !== '0';
const playlistLimit = parsePositiveInteger(process.env.PLAYLIST_LIMIT) || 100;
const streamTypes = {
  OGG_OPUS: 'ogg/opus',
  WEBM_OPUS: 'webm/opus',
};

let binaryPathPromise;
let ytDlp;

function isSupportedYouTubeUrl(value) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');

    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (hostname === 'youtube.com' ||
        hostname === 'music.youtube.com' ||
        hostname === 'youtu.be' ||
        hostname.endsWith('.youtube.com'))
    );
  } catch {
    return false;
  }
}

function isYouTubePlaylistUrl(value) {
  try {
    const url = new URL(value);
    return (
      isSupportedYouTubeUrl(value) &&
      (url.pathname.startsWith('/playlist') || url.searchParams.has('list'))
    );
  } catch {
    return false;
  }
}

function createCookieArgs() {
  const cookiesFile = trimEnv(process.env.YT_DLP_COOKIES_FILE);

  if (cookiesFile) {
    const tempFile = createWritableCookieCopy(resolveCookiesFile(cookiesFile));

    return {
      args: ['--cookies', tempFile],
      cleanup: () => removeCookieCopy(tempFile),
    };
  }

  const cookiesFromBrowser = trimEnv(process.env.YT_DLP_COOKIES_FROM_BROWSER);

  if (cookiesFromBrowser) {
    return {
      args: ['--cookies-from-browser', cookiesFromBrowser],
      cleanup: noop,
    };
  }

  return {
    args: [],
    cleanup: noop,
  };
}

async function ensureYtDlp() {
  if (binaryPathPromise) {
    return binaryPathPromise;
  }

  binaryPathPromise = resolveYtDlpBinary().catch(error => {
    binaryPathPromise = undefined;
    throw error;
  });

  return binaryPathPromise;
}

async function resolveYtDlpBinary() {
  if (process.env.YT_DLP_PATH) {
    const configuredPath = path.resolve(process.env.YT_DLP_PATH);
    await fs.access(configuredPath);
    return configuredPath;
  }

  if (!fsSync.existsSync(defaultBinaryPath)) {
    await fs.mkdir(path.dirname(defaultBinaryPath), { recursive: true });
    await YTDlpWrap.downloadFromGithub(defaultBinaryPath);

    if (process.platform !== 'win32') {
      await fs.chmod(defaultBinaryPath, 0o755);
    }
  }

  return defaultBinaryPath;
}

async function getYtDlp() {
  const binaryPath = await ensureYtDlp();

  if (!ytDlp || ytDlp.getBinaryPath() !== binaryPath) {
    ytDlp = new YTDlpWrap(binaryPath);
  }

  return ytDlp;
}

async function getVideoDetails(url) {
  const client = await getYtDlp();
  const cookies = createCookieArgs();
  let info;

  try {
    info = await client.getVideoInfo([
      url,
      '--no-playlist',
      '--no-warnings',
      ...cookies.args,
    ]);
  } catch (error) {
    throw new Error(explainYtDlpError(error));
  } finally {
    cookies.cleanup();
  }

  const directOpusFormat = selectDirectOpusFormat(info);

  return {
    title: info.title || 'Unknown title',
    url: info.webpage_url || url,
    durationSeconds: Number.isFinite(info.duration) ? info.duration : null,
    isLive: Boolean(info.is_live),
    directOpusFormatId: directOpusFormat?.format_id
      ? String(directOpusFormat.format_id)
      : null,
    directOpusBitrate: directOpusFormat ? audioBitrateKbps(directOpusFormat) : null,
    thumbnail: Array.isArray(info.thumbnails) && info.thumbnails.length
      ? info.thumbnails.at(-1).url
      : info.thumbnail,
  };
}

async function getYouTubeDetails(url) {
  if (isYouTubePlaylistUrl(url)) {
    const playlist = await getPlaylistDetails(url);

    if (playlist.videos.length > 0) {
      return playlist;
    }
  }

  const video = await getVideoDetails(url);

  return {
    type: 'video',
    title: video.title,
    url: video.url,
    videos: [video],
  };
}

async function getPlaylistDetails(url) {
  const cookies = createCookieArgs();
  let info;

  try {
    info = await runYtDlpJson([
      url,
      '--flat-playlist',
      '--dump-single-json',
      '--no-warnings',
      '--quiet',
      '--playlist-end',
      String(playlistLimit),
      ...cookies.args,
    ]);
  } catch (error) {
    throw new Error(explainYtDlpError(error));
  } finally {
    cookies.cleanup();
  }

  const videos = Array.isArray(info.entries)
    ? info.entries.map(playlistEntryToVideo).filter(Boolean)
    : [];

  return {
    type: 'playlist',
    title: info.title || 'YouTube playlist',
    url: info.webpage_url || url,
    videos,
    playlistLimit,
  };
}

async function createYouTubeAudioStream(source) {
  const url = typeof source === 'string' ? source : source.url;

  if (!url) {
    throw new Error('Missing YouTube URL for audio playback.');
  }

  if (directOpusEnabled && source?.directOpusFormatId && !source.isLive) {
    return createDirectOpusStream(url, source.directOpusFormatId);
  }

  return createTranscodedOpusStream(url);
}

async function createDirectOpusStream(url, formatId) {
  const binaryPath = await ensureYtDlp();
  const cookies = createCookieArgs();
  const ytDlp = spawn(binaryPath, [
    url,
    '--no-playlist',
    '--format',
    formatId,
    '--output',
    '-',
    '--quiet',
    '--no-warnings',
    '--retries',
    '10',
    '--fragment-retries',
    '10',
    '--extractor-retries',
    '3',
    '--socket-timeout',
    '30',
    ...cookies.args,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  wireYtDlpStream(ytDlp, 'direct opus', cookies.cleanup);

  return {
    inputType: streamTypes.WEBM_OPUS,
    stream: ytDlp.stdout,
  };
}

async function createTranscodedOpusStream(url) {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static did not provide an ffmpeg binary for this platform.');
  }

  const binaryPath = await ensureYtDlp();
  const cookies = createCookieArgs();
  const ytDlp = spawn(binaryPath, [
    url,
    '--no-playlist',
    '--format',
    'bestaudio/best',
    '--output',
    '-',
    '--quiet',
    '--no-warnings',
    '--retries',
    '10',
    '--fragment-retries',
    '10',
    '--extractor-retries',
    '3',
    '--socket-timeout',
    '30',
    ...cookies.args,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const ffmpeg = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-re',
      '-i',
      'pipe:0',
      '-vn',
      '-map',
      '0:a:0',
      '-acodec',
      'libopus',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-b:a',
      audioBitrate,
      '-vbr',
      'on',
      '-compression_level',
      '10',
      '-application',
      'audio',
      '-frame_duration',
      '20',
      '-f',
      'opus',
      'pipe:1',
    ],
    { windowsHide: true },
  );

  let cleanedUp = false;
  let ytDlpExited = false;
  let ffmpegExited = false;
  let ytDlpErrors = '';
  let ffmpegErrors = '';

  ytDlp.stderr.on('data', chunk => {
    ytDlpErrors += chunk.toString();
  });

  ffmpeg.stderr.on('data', chunk => {
    ffmpegErrors += chunk.toString();
  });

  ytDlp.once('error', error => {
    ffmpeg.stdout.destroy(error);
  });

  ytDlp.once('exit', code => {
    ytDlpExited = true;

    if (!cleanedUp) {
      console.log(`[yt-dlp] exited with code ${code}`);
    }

    if (code && !cleanedUp && !ffmpeg.stdout.destroyed) {
      const message = explainYtDlpError(ytDlpErrors.trim() || `yt-dlp exited with code ${code}`);
      ffmpeg.stdout.destroy(new Error(message));
    }
  });

  ffmpeg.once('error', error => {
    ffmpeg.stdout.destroy(error);
  });

  ffmpeg.once('exit', code => {
    ffmpegExited = true;

    if (!cleanedUp) {
      console.log(`[ffmpeg] exited with code ${code}`);
    }

    if (code && !cleanedUp && !ffmpeg.stdout.destroyed) {
      const message = ffmpegErrors.trim() || `ffmpeg exited with code ${code}`;
      ffmpeg.stdout.destroy(new Error(message));
    }
  });

  ffmpeg.stdin.on('error', error => {
    if (error.code !== 'EPIPE') {
      ffmpeg.stdout.destroy(error);
    }
  });

  ytDlp.stdout.pipe(ffmpeg.stdin);

  const cleanup = () => {
    cleanedUp = true;
    ytDlp.stdout.destroy();

    if (!ytDlpExited && !ytDlp.killed) {
      ytDlp.kill('SIGKILL');
    }

    if (!ffmpegExited && !ffmpeg.killed) {
      ffmpeg.kill('SIGKILL');
    }

    cookies.cleanup();
  };

  ffmpeg.stdout.once('close', cleanup);
  ffmpeg.stdout.once('error', cleanup);

  return {
    inputType: streamTypes.OGG_OPUS,
    stream: ffmpeg.stdout,
  };
}

async function runYtDlpJson(args) {
  const binaryPath = await ensureYtDlp();

  return new Promise((resolve, reject) => {
    const ytDlp = spawn(binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let errors = '';

    ytDlp.stdout.on('data', chunk => {
      output += chunk.toString();
    });

    ytDlp.stderr.on('data', chunk => {
      errors += chunk.toString();
    });

    ytDlp.once('error', reject);
    ytDlp.once('close', code => {
      if (code) {
        reject(new Error(errors.trim() || `yt-dlp exited with code ${code}`));
        return;
      }

      try {
        resolve(JSON.parse(output));
      } catch (error) {
        reject(new Error(`Could not parse yt-dlp playlist output: ${error.message}`));
      }
    });
  });
}

function wireYtDlpStream(ytDlp, label, extraCleanup = noop) {
  let cleanedUp = false;
  let exited = false;
  let errors = '';

  ytDlp.stderr.on('data', chunk => {
    errors += chunk.toString();
  });

  ytDlp.once('error', error => {
    ytDlp.stdout.destroy(error);
  });

  ytDlp.once('exit', code => {
    exited = true;

    if (!cleanedUp) {
      console.log(`[yt-dlp] ${label} exited with code ${code}`);
    }

    if (code && !cleanedUp && !ytDlp.stdout.destroyed) {
      const message = explainYtDlpError(errors.trim() || `yt-dlp exited with code ${code}`);
      ytDlp.stdout.destroy(new Error(message));
    }
  });

  const cleanup = () => {
    cleanedUp = true;

    if (!exited && !ytDlp.killed) {
      ytDlp.kill('SIGKILL');
    }

    extraCleanup();
  };

  ytDlp.stdout.once('close', cleanup);
  ytDlp.stdout.once('error', cleanup);
}

function selectDirectOpusFormat(info) {
  if (!info || info.is_live || !Array.isArray(info.formats)) {
    return null;
  }

  return info.formats
    .filter(format => (
      format.format_id &&
      format.ext === 'webm' &&
      isAudioOnly(format) &&
      isOpusCodec(format.acodec)
    ))
    .sort((left, right) => audioBitrateKbps(right) - audioBitrateKbps(left))[0] || null;
}

function playlistEntryToVideo(entry) {
  const url = playlistEntryUrl(entry);

  if (!url) {
    return null;
  }

  return {
    title: entry.title || 'Unknown title',
    url,
    durationSeconds: Number.isFinite(entry.duration) ? entry.duration : null,
    isLive: Boolean(entry.is_live || entry.live_status === 'is_live'),
    directOpusFormatId: null,
    directOpusBitrate: null,
    thumbnail: thumbnailUrl(entry),
  };
}

function playlistEntryUrl(entry) {
  if (typeof entry.webpage_url === 'string' && entry.webpage_url.startsWith('http')) {
    return entry.webpage_url;
  }

  if (typeof entry.url === 'string' && entry.url.startsWith('http')) {
    return entry.url;
  }

  const videoId = typeof entry.id === 'string' && entry.id
    ? entry.id
    : typeof entry.url === 'string' ? entry.url : null;

  if (!videoId) {
    return null;
  }

  return `https://www.youtube.com/watch?v=${videoId}`;
}

function thumbnailUrl(info) {
  if (Array.isArray(info.thumbnails) && info.thumbnails.length) {
    return info.thumbnails.at(-1).url;
  }

  return info.thumbnail;
}

function isAudioOnly(format) {
  return (
    format.acodec &&
    format.acodec !== 'none' &&
    (!format.vcodec || format.vcodec === 'none')
  );
}

function isOpusCodec(codec) {
  return typeof codec === 'string' && codec.toLowerCase().includes('opus');
}

function audioBitrateKbps(format) {
  return Number(format.abr || format.tbr || 0);
}

function normalizeAudioBitrate(value) {
  const bitrate = typeof value === 'string' ? value.trim().toLowerCase() : '';

  if (!bitrate) {
    return null;
  }

  if (/^\d+k$/.test(bitrate)) {
    return bitrate;
  }

  if (/^\d+$/.test(bitrate)) {
    return `${bitrate}k`;
  }

  return null;
}

function parsePositiveInteger(value) {
  const number = Number.parseInt(value, 10);

  return Number.isFinite(number) && number > 0 ? number : null;
}

function resolveCookiesFile(cookiesFile) {
  const resolvedPath = path.resolve(cookiesFile);

  try {
    const stats = fsSync.statSync(resolvedPath);

    if (!stats.isFile()) {
      throw new Error(
        `YT_DLP_COOKIES_FILE points to ${resolvedPath}, but that path is not a file. Create a real cookies.txt file there, not a folder.`,
      );
    }
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(
        `YT_DLP_COOKIES_FILE points to ${resolvedPath}, but that file does not exist.`,
      );
    }

    throw error;
  }

  return resolvedPath;
}

function createWritableCookieCopy(sourcePath) {
  const fileName = `enebot-cookies-${process.pid}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2)}.txt`;
  const tempPath = path.join(os.tmpdir(), fileName);

  fsSync.copyFileSync(sourcePath, tempPath);

  if (process.platform !== 'win32') {
    fsSync.chmodSync(tempPath, 0o600);
  }

  return tempPath;
}

function removeCookieCopy(tempPath) {
  try {
    fsSync.rmSync(tempPath, { force: true });
  } catch {
    // Best effort cleanup; playback should not fail because temp cleanup failed.
  }
}

function explainYtDlpError(error) {
  const message = normalizeErrorText(error);
  const lower = message.toLowerCase();

  if (
    lower.includes('sign in to confirm') ||
    lower.includes('not a bot') ||
    lower.includes('cookie database') ||
    lower.includes('save_cooki') ||
    lower.includes('read-only file system') ||
    lower.includes('permission denied') ||
    lower.includes('use --cookies-from-browser') ||
    lower.includes('use --cookies')
  ) {
    return [
      'YouTube blocked this request and wants a browser login.',
      'Set YT_DLP_COOKIES_FROM_BROWSER=chrome:Default, edge:Default, or firefox in .env while logged into YouTube in that browser.',
      'If that still fails, export a cookies.txt file and set YT_DLP_COOKIES_FILE=./cookies.txt.',
    ].join('\n');
  }

  return message;
}

function normalizeErrorText(error) {
  const message = error instanceof Error ? error.message : String(error);

  return message
    .replace(/\uFFFD/g, "'")
    .replace(/\r\n/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

function trimEnv(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function noop() {}

module.exports = {
  createYouTubeAudioStream,
  ensureYtDlp,
  getVideoDetails,
  getYouTubeDetails,
  isYouTubePlaylistUrl,
  isSupportedYouTubeUrl,
};
