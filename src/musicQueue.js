const {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} = require('@discordjs/voice');
const { colors, embedPayload, makeEmbed } = require('./embeds');
const { createYouTubeAudioStream, getVideoDetails } = require('./ytdlp');

const disconnectAfterMs = 60_000;
const voiceReadyTimeoutMs = Number.parseInt(process.env.DISCORD_VOICE_TIMEOUT_MS || '60000', 10);
const queues = new Map();

class GuildMusicQueue {
  constructor(guildId, onDestroy) {
    this.guildId = guildId;
    this.onDestroy = onDestroy;
    this.songs = [];
    this.current = null;
    this.connection = null;
    this.textChannel = null;
    this.destroyed = false;
    this.disconnectTimer = null;
    this.skipRequested = false;
    this.player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
      },
    });

    this.player.on('stateChange', (oldState, newState) => {
      console.log(`[${this.guildId}] Player ${oldState.status} -> ${newState.status}`);
    });

    this.player.on(AudioPlayerStatus.Idle, () => {
      if (this.destroyed) {
        return;
      }

      const finishedSong = this.current;
      const wasSkipped = this.skipRequested;
      this.skipRequested = false;

      if (finishedSong && !wasSkipped && endedEarly(finishedSong)) {
        const attempts = finishedSong.retryAttempts || 0;

        if (attempts < 1) {
          finishedSong.retryAttempts = attempts + 1;
          this.songs.unshift(finishedSong);
          this.current = null;
          this.send(statusPayload(
            'Retrying Playback',
            `**${escapeMarkdown(finishedSong.title)}** stopped early, so I am retrying once.`,
            colors.warning,
          )).catch(() => {});
          this.playNext().catch(error => this.reportError(error));
          return;
        }

        this.send(statusPayload(
          'Playback Ended Early',
          `**${escapeMarkdown(finishedSong.title)}** stopped early and the retry did not recover it.`,
          colors.warning,
        )).catch(() => {});
      }

      this.current = null;
      this.playNext().catch(error => this.reportError(error));
    });

    this.player.on('error', error => {
      this.reportError(error);
      this.current = null;
      this.playNext().catch(nextError => this.reportError(nextError));
    });
  }

  async enqueue({ url, requestedBy, voiceChannel, textChannel }) {
    this.textChannel = textChannel;
    this.clearDisconnectTimer();
    await this.connect(voiceChannel);

    const details = await getVideoDetails(url);
    const song = {
      ...details,
      requestedBy,
      url: details.url || url,
    };

    this.songs.push(song);
    const position = this.songs.length;

    if (this.player.state.status === AudioPlayerStatus.Idle && !this.current) {
      await this.playNext();
      return { song, started: true, position: 0 };
    }

    return { song, started: false, position };
  }

  async connect(voiceChannel) {
    if (
      this.connection &&
      this.connection.joinConfig.channelId === voiceChannel.id &&
      this.connection.state.status !== VoiceConnectionStatus.Destroyed
    ) {
      await this.waitUntilReady(voiceChannel);
      return;
    }

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }

    this.connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: voiceChannel.guild.id,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      debug: true,
      selfDeaf: true,
    });

    console.log(
      `[${this.guildId}] Joining voice channel ${voiceChannel.name} (${voiceChannel.id})`,
    );

    this.connection.subscribe(this.player);
    this.connection.on('debug', message => {
      console.log(`[${this.guildId}] Voice debug: ${sanitizeVoiceDebug(message)}`);
    });
    this.connection.on('error', error => {
      console.error(`[${this.guildId}] Voice error: ${cleanError(error)}`);
    });
    this.connection.on('stateChange', (oldState, newState) => {
      console.log(
        `[${this.guildId}] Voice ${describeVoiceState(oldState)} -> ${describeVoiceState(newState)}`,
      );
    });

    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      const disconnectedConnection = this.connection;

      try {
        await Promise.race([
          entersState(disconnectedConnection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(disconnectedConnection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        if (this.connection === disconnectedConnection) {
          this.destroy();
        }
      }
    });

    await this.waitUntilReady(voiceChannel);
  }

  async waitUntilReady(voiceChannel) {
    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, voiceReadyTimeoutMs);
    } catch (error) {
      const status = this.connection ? describeVoiceState(this.connection.state) : 'unknown';

      if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
        this.connection.destroy();
      }

      throw new Error([
        'Voice connection failed.',
        `Could not connect to **${escapeMarkdown(voiceChannel.name)}** within \`${Math.round(voiceReadyTimeoutMs / 1000)}s\`.`,
        `Last voice state: \`${status}\``,
        'Check that I can connect and speak there, then try again.',
      ].join('\n'));
    }
  }

  async playNext() {
    if (this.destroyed || this.current) {
      return;
    }

    const nextSong = this.songs.shift();

    if (!nextSong) {
      this.scheduleDisconnect();
      return;
    }

    this.current = nextSong;

    try {
      const audio = await createYouTubeAudioStream(nextSong);
      const resource = createAudioResource(audio.stream, {
        inputType: toDiscordStreamType(audio.inputType),
        metadata: nextSong,
      });

      nextSong.startedAt = Date.now();
      nextSong.pausedAt = null;
      nextSong.pausedMs = 0;
      this.player.play(resource);
    } catch (error) {
      this.reportError(error);
      this.current = null;
      await this.playNext();
    }
  }

  skip() {
    if (!this.current) {
      return false;
    }

    this.skipRequested = true;
    this.player.stop(true);
    return true;
  }

  pause() {
    const paused = this.player.pause();

    if (paused && this.current && !this.current.pausedAt) {
      this.current.pausedAt = Date.now();
    }

    return paused;
  }

  resume() {
    const resumed = this.player.unpause();

    if (resumed && this.current && this.current.pausedAt) {
      this.current.pausedMs += Date.now() - this.current.pausedAt;
      this.current.pausedAt = null;
    }

    return resumed;
  }

  destroy() {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.clearDisconnectTimer();
    this.songs = [];
    this.current = null;
    this.skipRequested = true;
    this.player.stop(true);

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }

    this.onDestroy(this.guildId);
  }

  queuePayload() {
    if (!this.current && this.songs.length === 0) {
      return statusPayload('Queue', 'Nothing is queued right now.', colors.warning);
    }

    const fields = [];
    const currentDescription = this.current ? currentSongMarkdown(this.current) : null;

    if (this.songs.length > 0) {
      fields.push({
        name: 'Up Next',
        value: trimField(this.songs
          .slice(0, 10)
          .map((song, index) => `${index + 1}. ${queuedSongMarkdown(song)}`)
          .join('\n')),
      });
    }

    if (this.songs.length > 10) {
      fields.push({
        name: 'More',
        value: `...and ${this.songs.length - 10} more.`,
      });
    }

    return embedPayload(makeEmbed({
      title: 'Queue',
      description: currentDescription,
      fields,
      color: colors.default,
      thumbnail: this.current?.thumbnail,
    }));
  }

  nowPlayingPayload() {
    if (!this.current) {
      return statusPayload('Now Playing', 'Nothing is playing right now.', colors.warning);
    }

    return nowPlayingPayload(this.current, this.songs.length);
  }

  scheduleDisconnect() {
    this.clearDisconnectTimer();
    this.disconnectTimer = setTimeout(() => {
      this.send(statusPayload('Queue Ended', 'Leaving voice after the queue finished.', colors.default)).catch(() => {});
      this.destroy();
    }, disconnectAfterMs);
  }

  clearDisconnectTimer() {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  async send(payload) {
    if (this.textChannel && 'send' in this.textChannel) {
      await this.textChannel.send(payload);
    }
  }

  reportError(error) {
    const message = cleanError(error);
    console.error(`[${this.guildId}] Playback error: ${message}`);
    this.send(statusPayload('Playback Error', message, colors.danger)).catch(() => {});
  }
}

function getQueue(guildId) {
  let queue = queues.get(guildId);

  if (!queue) {
    queue = new GuildMusicQueue(guildId, id => queues.delete(id));
    queues.set(guildId, queue);
  }

  return queue;
}

function findQueue(guildId) {
  return queues.get(guildId);
}

function formatDuration(song) {
  if (song.isLive) {
    return 'live';
  }

  if (!song.durationSeconds && song.durationSeconds !== 0) {
    return 'unknown length';
  }

  return formatTime(song.durationSeconds);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) {
    return '--:--';
  }

  const totalSeconds = Math.max(0, Math.round(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainingSeconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${remainingSeconds
      .toString()
      .padStart(2, '0')}`;
  }

  return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
}

function nowPlayingPayload(song, queuedCount) {
  const remaining = queuedCount === 1
    ? '1 song queued next'
    : `${queuedCount} songs queued next`;

  return embedPayload(makeEmbed({
    title: 'Now Playing',
    description: currentSongMarkdown(song),
    fields: [
      { name: 'Queue', value: `\`${remaining}\``, inline: true },
    ],
    color: colors.success,
    url: song.url,
    thumbnail: song.thumbnail,
  }));
}

function currentSongMarkdown(song) {
  return [
    `**${escapeMarkdown(song.title)}**`,
    playbackProgressMarkdown(song),
    song.requestedBy ? `Requested by: ${song.requestedBy}` : null,
    song.url ? `Source: [YouTube](${song.url})` : null,
  ].filter(Boolean).join('\n');
}

function queuedSongMarkdown(song) {
  const requester = song.requestedBy ? ` - ${song.requestedBy}` : '';
  return `**${escapeMarkdown(song.title)}** - \`${formatDuration(song)}\`${requester}`;
}

function playbackProgressMarkdown(song) {
  if (song.isLive) {
    return `Time: \`${formatTime(currentPlaybackSeconds(song))} / live\``;
  }

  if (!song.durationSeconds) {
    return `Time: \`${formatTime(currentPlaybackSeconds(song))} / --:--\``;
  }

  return [
    `Time: \`${formatTime(currentPlaybackSeconds(song))} / ${formatDuration(song)}\``,
    progressBar(song),
  ].join('\n');
}

function progressBar(song) {
  const duration = song.durationSeconds || 0;

  if (!duration) {
    return '';
  }

  const width = 18;
  const elapsed = Math.min(currentPlaybackSeconds(song), duration);
  const filled = Math.min(width, Math.max(0, Math.round((elapsed / duration) * width)));

  return `\`${'='.repeat(filled)}${'-'.repeat(width - filled)}\``;
}

function currentPlaybackSeconds(song) {
  if (!song.startedAt) {
    return 0;
  }

  const pausedMs = song.pausedMs || 0;
  const activePauseMs = song.pausedAt ? Date.now() - song.pausedAt : 0;
  const elapsedMs = Date.now() - song.startedAt - pausedMs - activePauseMs;

  return Math.max(0, elapsedMs / 1000);
}

function endedEarly(song) {
  if (!song.startedAt || !song.durationSeconds || song.isLive) {
    return false;
  }

  const elapsedSeconds = currentPlaybackSeconds(song);
  const allowedShortfallSeconds = Math.max(12, song.durationSeconds * 0.08);

  return elapsedSeconds < song.durationSeconds - allowedShortfallSeconds;
}

function statusPayload(title, description, color = colors.default) {
  return embedPayload(makeEmbed({ title, description, color }));
}

function toDiscordStreamType(inputType) {
  if (inputType === StreamType.WebmOpus) {
    return StreamType.WebmOpus;
  }

  if (inputType === StreamType.OggOpus) {
    return StreamType.OggOpus;
  }

  return StreamType.Arbitrary;
}

function trimField(value) {
  if (value.length <= 1024) {
    return value;
  }

  return `${value.slice(0, 1018)}...`;
}

function cleanError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/\r\n/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 500);
}

function describeVoiceState(state) {
  if (!state) {
    return 'unknown';
  }

  const details = [];

  if ('reason' in state) {
    details.push(`reason=${state.reason}`);
  }

  if ('closeCode' in state) {
    details.push(`closeCode=${state.closeCode}`);
  }

  if ('networking' in state && state.networking?.state) {
    details.push(`networking=${state.networking.state.code}`);
  }

  return details.length ? `${state.status} (${details.join(', ')})` : state.status;
}

function sanitizeVoiceDebug(message) {
  return String(message)
    .replace(/"token":"[^"]+"/g, '"token":"[redacted]"')
    .replace(/"session_id":"[^"]+"/g, '"session_id":"[redacted]"')
    .replace(/"sessionId":"[^"]+"/g, '"sessionId":"[redacted]"')
    .replace(/"user_id":"[^"]+"/g, '"user_id":"[redacted]"')
    .replace(/"userId":"[^"]+"/g, '"userId":"[redacted]"');
}

function escapeMarkdown(value) {
  return String(value).replace(/([\\*_~`>|])/g, '\\$1');
}

module.exports = {
  cleanError,
  findQueue,
  formatDuration,
  getQueue,
};
