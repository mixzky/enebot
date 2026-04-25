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
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
} = require('discord.js');
const { colors, embedPayload, makeEmbed } = require('./embeds');
const { uiFooter } = require('./personality');
const { createYouTubeAudioStream, getYouTubeDetails } = require('./ytdlp');

const disconnectAfterMs = 60_000;
const voiceReadyTimeoutMs = Number.parseInt(process.env.DISCORD_VOICE_TIMEOUT_MS || '60000', 10);
const queueJumpCustomId = 'queue-jump-song';
const queuePageCustomIdPrefix = 'queue-page:';
const queuePageSize = 8;
const currentTitleMaxLength = 82;
const queueTitleMaxLength = 58;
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
    this.nextSongId = 1;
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
            'Playback Glitched',
            `**${escapeMarkdown(finishedSong.title)}** cut out early, so I am poking it one more time.`,
            colors.warning,
          )).catch(() => {});
          this.playNext().catch(error => this.reportError(error));
          return;
        }

        this.send(statusPayload(
          'Playback Gave Up',
          `**${escapeMarkdown(finishedSong.title)}** stopped early. Even my brilliant retry could not save it.`,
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

    const details = await getYouTubeDetails(url);
    const songs = details.videos.map(video => ({
      ...video,
      queueId: `${Date.now()}-${this.nextSongId++}`,
      requestedBy,
      url: video.url || url,
    }));

    if (songs.length === 0) {
      throw new Error('No playable videos were found in that YouTube URL.');
    }

    const firstPosition = this.songs.length + 1;
    this.songs.push(...songs);

    if (this.player.state.status === AudioPlayerStatus.Idle && !this.current) {
      await this.playNext();
      return {
        addedCount: songs.length,
        playlistTitle: details.type === 'playlist' ? details.title : null,
        song: songs[0],
        songs,
        started: true,
        position: 0,
      };
    }

    return {
      addedCount: songs.length,
      playlistTitle: details.type === 'playlist' ? details.title : null,
      song: songs[0],
      songs,
      started: false,
      position: firstPosition,
    };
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

  async jumpToSong(queueId) {
    const index = this.songs.findIndex(song => song.queueId === queueId);

    if (index === -1) {
      return null;
    }

    const [song] = this.songs.slice(index, index + 1);
    this.songs = this.songs.slice(index);

    if (this.current) {
      this.skipRequested = true;
      this.player.stop(true);
      return song;
    }

    await this.playNext();
    return song;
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

  queuePayload(page = 0) {
    if (!this.current && this.songs.length === 0) {
      return embedPayload(makeEmbed({
        author: uiFooter,
        title: 'Queue',
        description: 'No tracks are waiting. Feed me a YouTube URL with `/play` or `/dropplay` and I will wake the speakers up.',
        color: colors.warning,
        footer: `${uiFooter} | Queue`,
      }), { components: [] });
    }

    const pageCount = Math.max(1, Math.ceil(this.songs.length / queuePageSize));
    const currentPage = clampPage(page, pageCount);
    const pageStart = currentPage * queuePageSize;
    const pageSongs = this.songs.slice(pageStart, pageStart + queuePageSize);
    const fields = [];
    const currentDescription = this.current ? currentSongMarkdown(this.current) : null;

    if (this.current?.requestedBy) {
      fields.push({ name: 'Requested by', value: `${this.current.requestedBy}`, inline: true });
    }

    if (pageSongs.length > 0) {
      fields.push({
        name: `Next Up (${pageStart + 1}-${pageStart + pageSongs.length} of ${this.songs.length})`,
        value: trimField(pageSongs
          .map((song, index) => `\`${String(pageStart + index + 1).padStart(2, '0')}\` ${queuedSongMarkdown(song)}`)
          .join('\n')),
      });
    }

    if (this.songs.length === 0) {
      fields.push({
        name: 'Next Up',
        value: 'No more songs are queued.',
      });
    }

    const components = this.songs.length > 0
      ? [queueJumpRow(pageSongs, pageStart), queuePageRow(currentPage, pageCount)]
      : [];

    return embedPayload(makeEmbed({
      author: uiFooter,
      title: 'Queue',
      description: currentDescription,
      fields: [
        { name: 'Tracks', value: `\`${this.songs.length}\``, inline: true },
        { name: 'Page', value: `\`${currentPage + 1} / ${pageCount}\``, inline: true },
        ...fields,
      ],
      color: colors.default,
      thumbnail: this.current?.thumbnail,
      footer: `${uiFooter} | Select a track to jump. Use buttons to browse.`,
    }), components.length ? { components } : {});
  }

  nowPlayingPayload() {
    if (!this.current) {
      return statusPayload('Now Playing', 'Nothing is playing. I am being very patient about it.', colors.warning);
    }

    return nowPlayingPayload(this.current, this.songs.length);
  }

  scheduleDisconnect() {
    this.clearDisconnectTimer();
    this.disconnectTimer = setTimeout(() => {
      this.send(statusPayload('Queue Finished', 'Queue finished. I am leaving voice before the silence gets embarrassing.', colors.default)).catch(() => {});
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
    author: uiFooter,
    title: 'Now Playing',
    description: currentSongMarkdown(song),
    fields: compactFields([
      song.requestedBy ? { name: 'Requested by', value: `${song.requestedBy}`, inline: true } : null,
      { name: 'Queue', value: `\`${remaining}\``, inline: true },
      { name: 'Duration', value: `\`${formatDuration(song)}\``, inline: true },
    ]),
    color: colors.success,
    url: song.url,
    thumbnail: song.thumbnail,
    footer: `${uiFooter} | Now playing`,
  }));
}

function currentSongMarkdown(song) {
  return [
    songTitleMarkdown(song),
    playbackProgressMarkdown(song),
  ].filter(Boolean).join('\n');
}

function queuedSongMarkdown(song) {
  return `${songTitleMarkdown(song, queueTitleMaxLength)} - \`${formatDuration(song)}\``;
}

function playbackProgressMarkdown(song) {
  if (song.isLive) {
    return `\`${formatTime(currentPlaybackSeconds(song))}\` / \`live\``;
  }

  if (!song.durationSeconds) {
    return `\`${formatTime(currentPlaybackSeconds(song))}\` / \`--:--\``;
  }

  return [
    progressBar(song),
    `\`${formatTime(currentPlaybackSeconds(song))}\` / \`${formatDuration(song)}\``,
  ].join('\n');
}

function songTitleMarkdown(song, maxLength = currentTitleMaxLength) {
  const title = escapeMarkdown(trimText(song.title || 'Unknown title', maxLength));
  return `**${title}**`;
}

function progressBar(song) {
  const duration = song.durationSeconds || 0;

  if (!duration) {
    return '';
  }

  const width = 12;
  const elapsed = Math.min(currentPlaybackSeconds(song), duration);
  const filled = Math.min(width, Math.max(0, Math.round((elapsed / duration) * width)));

  return `${'🟩'.repeat(filled)}${'⬛'.repeat(width - filled)}`;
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
  return embedPayload(makeEmbed({ author: uiFooter, title, description, color, footer: uiFooter }));
}

function queueJumpRow(songs, pageStart) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(queueJumpCustomId)
      .setPlaceholder(`select track ${pageStart + 1}-${pageStart + songs.length}`)
      .addOptions(songs.map((song, index) => ({
        label: trimComponentText(`${pageStart + index + 1}. ${song.title}`, 100),
        description: trimComponentText(formatDuration(song), 100),
        value: song.queueId,
      }))),
  );
}

function queuePageRow(page, pageCount) {
  const lastPage = Math.max(0, pageCount - 1);
  const isFirstPage = page <= 0;
  const isLastPage = page >= lastPage;

  return new ActionRowBuilder().addComponents(
    queuePageButton('first', 0, 'first', isFirstPage),
    queuePageButton('prev', Math.max(0, page - 1), 'previous', isFirstPage),
    queuePageButton('sync', page, 'refresh'),
    queuePageButton('next', Math.min(lastPage, page + 1), 'next', isLastPage),
    queuePageButton('last', lastPage, 'last', isLastPage),
  );
}

function queuePageButton(label, page, action, disabled = false) {
  return new ButtonBuilder()
    .setCustomId(`${queuePageCustomIdPrefix}${page}:${action}`)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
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

function trimText(value, maxLength) {
  const text = String(value || 'Unknown');

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 3)}...`;
}

function compactFields(fields) {
  return fields.filter(Boolean);
}

function trimComponentText(value, maxLength) {
  const text = String(value || 'Unknown');

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 3)}...`;
}

function clampPage(page, pageCount) {
  const parsedPage = Number.parseInt(page, 10);

  if (!Number.isFinite(parsedPage) || parsedPage < 0) {
    return 0;
  }

  return Math.min(parsedPage, Math.max(0, pageCount - 1));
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
  return String(value).replace(/([\\*_~`>|\[\]])/g, '\\$1');
}

module.exports = {
  cleanError,
  findQueue,
  formatDuration,
  getQueue,
  queueJumpCustomId,
  queuePageCustomIdPrefix,
};
