require('dotenv').config();

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const { explainDiscordAuthError, readDiscordConfig } = require('./config');
const { colors, embedPayload, makeEmbed } = require('./embeds');
const {
  cleanError,
  findQueue,
  formatDuration,
  getQueue,
  queueJumpCustomId,
  queuePageCustomIdPrefix,
} = require('./musicQueue');
const { ensureYtDlp, isSupportedYouTubeUrl } = require('./ytdlp');
const { uiFooter } = require('./personality');

const { token } = readDiscordConfig();
const playModalCustomId = 'dropplay-url-modal';
const playModalInputId = 'youtube-url';
const musicPanelCustomIdPrefix = 'music-panel:';
const resultTitleMaxLength = 86;
const playlistTitleMaxLength = 96;

if (!token) {
  console.error('Missing DISCORD_TOKEN in .env');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

client.once(Events.ClientReady, readyClient => {
  console.log(`Logged in as ${readyClient.user.tag}`);

  ensureYtDlp()
    .then(binaryPath => console.log(`yt-dlp ready: ${binaryPath}`))
    .catch(error => console.error(`yt-dlp setup failed: ${cleanError(error)}`));
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isChatInputCommand()) {
      switch (interaction.commandName) {
        case 'play':
          await handlePlay(interaction);
          break;
        case 'dropplay':
          await handleDropPlay(interaction);
          break;
        case 'music':
          await handleMusic(interaction);
          break;
        case 'skip':
          await handleSkip(interaction);
          break;
        case 'stop':
          await handleStop(interaction);
          break;
        case 'pause':
          await handlePause(interaction);
          break;
        case 'resume':
          await handleResume(interaction);
          break;
        case 'queue':
          await handleQueue(interaction);
          break;
        case 'nowplaying':
          await handleNowPlaying(interaction);
          break;
        case 'voicecheck':
          await handleVoiceCheck(interaction);
          break;
        default:
          await interaction.reply(statusPayload('Unknown Command', 'That command is not in my music console yet. Try not to break me this early.', colors.warning, true));
      }

      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === playModalCustomId) {
      await handlePlayModal(interaction);
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === queueJumpCustomId) {
      await handleQueueJump(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith(queuePageCustomIdPrefix)) {
      await handleQueuePage(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith(musicPanelCustomIdPrefix)) {
      await handleMusicPanelButton(interaction);
    }
  } catch (error) {
    await replyWithError(interaction, error);
  }
});

async function handlePlay(interaction) {
  const url = interaction.options.getString('url', true).trim();
  await handlePlayUrl(interaction, url, 'Jump into a voice channel first, then run `/play` again. I cannot blast music into nowhere.');
}

async function handleDropPlay(interaction) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'My music tricks only work inside a Discord server.', colors.warning, true));
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(playModalCustomId)
    .setTitle("Ene's YouTube Input");

  const input = new TextInputBuilder()
    .setCustomId(playModalInputId)
    .setLabel('Feed Ene a YouTube URL')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('https://www.youtube.com/watch?v=...')
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  await interaction.showModal(modal);
}

async function handlePlayModal(interaction) {
  const url = interaction.fields.getTextInputValue(playModalInputId).trim();
  await handlePlayUrl(interaction, url, 'Join a voice channel first, then feed me that link again.');
}

async function handleMusic(interaction) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'My music console only opens inside a Discord server.', colors.warning, true));
    return;
  }

  await interaction.reply(musicPanelPayload(interaction.guildId));
}

async function handlePlayUrl(interaction, url, joinVoiceMessage) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'My music tricks only work inside a Discord server.', colors.warning, true));
    return;
  }

  if (!isSupportedYouTubeUrl(url)) {
    await interaction.reply(statusPayload('Invalid Link', 'That link is not a YouTube video or playlist. Feed me a real one, please.', colors.warning, true));
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id);
  const voiceChannel = member.voice.channel;

  if (!voiceChannel) {
    await interaction.reply(statusPayload('Join Voice First', joinVoiceMessage, colors.warning, true));
    return;
  }

  const botMember = await interaction.guild.members.fetchMe();
  const permissions = voiceChannel.permissionsFor(botMember);

  if (
    !permissions ||
    !permissions.has(PermissionFlagsBits.Connect) ||
    !permissions.has(PermissionFlagsBits.Speak)
  ) {
    await interaction.reply(statusPayload('Missing Voice Permissions', 'I need `Connect` and `Speak` in that voice channel. Tiny problem: I cannot perform without a microphone.', colors.danger, true));
    return;
  }

  await interaction.deferReply();

  const queue = getQueue(interaction.guildId);
  const result = await queue.enqueue({
    url,
    requestedBy: interaction.user,
    voiceChannel,
    textChannel: interaction.channel,
  });

  await interaction.editReply(playResultPayload(result, interaction.user));
}

function playResultPayload(result, requestedBy) {
  const title = songTitleMarkdown(result.song);
  const duration = formatDuration(result.song);
  const isPlaylist = result.addedCount > 1;

  if (result.started) {
    return embedPayload(makeEmbed({
      author: uiFooter,
      title: isPlaylist ? 'Playlist Loaded' : 'Playback Online',
      description: title,
      fields: compactFields([
        { name: 'Ene says', value: isPlaylist ? 'A whole playlist? Bold choice. I am taking over the speakers now.' : 'Speakers are mine now. Try to keep up.', inline: false },
        isPlaylist && result.playlistTitle
          ? { name: 'Playlist', value: fieldText(result.playlistTitle, playlistTitleMaxLength), inline: false }
          : null,
        { name: 'Duration', value: `\`${duration}\``, inline: true },
        isPlaylist
          ? { name: 'Queued next', value: `\`${result.addedCount - 1}\``, inline: true }
          : null,
        { name: 'Requested by', value: `${requestedBy}`, inline: true },
      ]),
      color: colors.success,
      url: result.song.url,
      thumbnail: result.song.thumbnail,
      footer: `${uiFooter} | Streaming`,
    }));
  }

  return embedPayload(makeEmbed({
    author: uiFooter,
    title: isPlaylist ? 'Playlist Captured' : 'Track Captured',
    description: title,
    fields: compactFields([
      { name: 'Ene says', value: 'Queued. See? I am generous when properly fed.', inline: false },
      isPlaylist && result.playlistTitle
        ? { name: 'Playlist', value: fieldText(result.playlistTitle, playlistTitleMaxLength), inline: false }
        : null,
      isPlaylist
        ? { name: 'Tracks', value: `\`${result.addedCount}\``, inline: true }
        : { name: 'Duration', value: `\`${duration}\``, inline: true },
      { name: 'Position', value: `\`${result.position}\``, inline: true },
      { name: 'Requested by', value: `${requestedBy}`, inline: true },
    ]),
    color: colors.default,
    url: result.song.url,
    thumbnail: result.song.thumbnail,
    footer: `${uiFooter} | Queue`,
  }));
}

function musicPanelPayload(guildId, notice) {
  const queue = findQueue(guildId);
  const current = queue?.current;
  const queuedCount = queue?.songs?.length || 0;

  return embedPayload(makeEmbed({
    author: uiFooter,
    title: "Ene's Music Console",
    description: current
      ? songTitleMarkdown(current)
      : 'No track loaded. Feed me a YouTube URL with `/play` and I will wake the speakers up.',
    fields: compactFields([
      notice ? { name: 'Ene says', value: notice, inline: false } : null,
      current ? { name: 'Status', value: `\`${formatPlayerStatus(queue)}\``, inline: true } : null,
      current ? { name: 'Duration', value: `\`${formatDuration(current)}\``, inline: true } : null,
      { name: 'Queue', value: `\`${queuedCount}\``, inline: true },
      current?.requestedBy ? { name: 'Requested by', value: `${current.requestedBy}`, inline: true } : null,
    ]),
    color: current ? colors.success : colors.default,
    thumbnail: current?.thumbnail,
    footer: `${uiFooter} | Press buttons before I get bored.`,
  }), { components: musicPanelRows(Boolean(current), Boolean(queue)) });
}

function musicPanelRows(hasCurrent, hasQueue) {
  return [
    new ActionRowBuilder().addComponents(
      musicPanelButton('now', 'now', !hasCurrent),
      musicPanelButton('queue', 'queue', !hasQueue),
      musicPanelButton('refresh', 'sync'),
    ),
    new ActionRowBuilder().addComponents(
      musicPanelButton('pause', 'pause', !hasCurrent),
      musicPanelButton('resume', 'resume', !hasCurrent),
      musicPanelButton('skip', 'skip', !hasCurrent),
      musicPanelButton('stop', 'stop', !hasCurrent),
    ),
  ];
}

function musicPanelButton(action, label, disabled = false) {
  return new ButtonBuilder()
    .setCustomId(`${musicPanelCustomIdPrefix}${action}`)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
}

function formatPlayerStatus(queue) {
  const status = queue?.player?.state?.status;

  if (status === 'paused') {
    return 'paused';
  }

  if (status === 'playing') {
    return 'streaming';
  }

  return status || 'idle';
}

async function handleSkip(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.skip()) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no current track to skip. I cannot bully silence.', colors.warning, true));
    return;
  }

  await interaction.reply(statusPayload('Skipped', 'Fine, I kicked that track out. Next one.'));
}

async function handleStop(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no active queue to stop. I am already behaving.', colors.warning, true));
    return;
  }

  queue.destroy();
  await interaction.reply(statusPayload('Stopped', 'Playback stopped and the queue is wiped. Dramatic silence achieved.', colors.danger));
}

async function handlePause(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.pause()) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no current track to pause. Give me something to interrupt first.', colors.warning, true));
    return;
  }

  await interaction.reply(statusPayload('Paused', 'Paused. Use `/resume` when you are ready for my excellent taste again.', colors.default));
}

async function handleResume(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.resume()) {
    await interaction.reply(statusPayload('Nothing Paused', 'Nothing is paused. I cannot resume what is not napping.', colors.warning, true));
    return;
  }

  await interaction.reply(statusPayload('Resumed', 'Back online. Speakers are awake again.', colors.success));
}

async function handleQueue(interaction) {
  await interaction.deferReply();

  const queue = findQueue(interaction.guildId);

  if (!queue) {
    await interaction.editReply(statusPayload('Queue Empty', 'No tracks are waiting. Feed me with `/play` and I will handle the rest.', colors.warning));
    return;
  }

  await interaction.editReply(queue.queuePayload());
}

async function handleQueueJump(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue) {
    await interaction.reply(statusPayload('Queue Empty', 'There is no queue to jump through. Sneaky, but empty.', colors.warning, true));
    return;
  }

  await interaction.deferUpdate();

  const song = await queue.jumpToSong(interaction.values[0]);

  if (!song) {
    await interaction.followUp(statusPayload('Song Not Found', 'That queue item vanished before I could grab it.', colors.warning, true));
    return;
  }

  await interaction.editReply(queue.queuePayload()).catch(() => {});
  await interaction.followUp(statusPayload(
    'Skipping To Song',
    `Selected **${fieldText(song.title, resultTitleMaxLength)}**. Ene warp, go.`,
    colors.success,
    true,
  )).catch(() => {});
}

async function handleQueuePage(interaction) {
  const queue = findQueue(interaction.guildId);
  const page = interaction.customId.slice(queuePageCustomIdPrefix.length);

  if (!queue) {
    await interaction.update(statusPayload(
      'Queue Empty',
      'There is no active queue right now. My playlist screen is tragically blank.',
      colors.warning,
      false,
      { components: [] },
    ));
    return;
  }

  await interaction.update(queue.queuePayload(page));
}

async function handleMusicPanelButton(interaction) {
  const action = interaction.customId.slice(musicPanelCustomIdPrefix.length);
  const queue = findQueue(interaction.guildId);

  if (action === 'queue') {
    if (!queue) {
      await interaction.update(musicPanelPayload(interaction.guildId, 'Queue is empty. I cannot show off without songs.'));
      return;
    }

    await interaction.reply(queue.queuePayload());
    return;
  }

  if (action === 'now') {
    await interaction.update(musicPanelPayload(interaction.guildId, queue?.current
      ? 'Current track refreshed. Yes, I am still paying attention.'
      : 'Nothing is playing. I am idle, not defeated.'));
    return;
  }

  if (action === 'refresh') {
    await interaction.update(musicPanelPayload(interaction.guildId, 'Console refreshed. My circuits are sparkling.'));
    return;
  }

  if (!queue || !queue.current) {
    await interaction.update(musicPanelPayload(interaction.guildId, 'There is no active track to bully right now. Add one with `/play`.'));
    return;
  }

  if (action === 'pause') {
    const paused = queue.pause();
    await interaction.update(musicPanelPayload(interaction.guildId, paused
      ? 'Paused. Try not to miss my excellent taste too much.'
      : 'I could not pause that. It might already be paused.'));
    return;
  }

  if (action === 'resume') {
    const resumed = queue.resume();
    await interaction.update(musicPanelPayload(interaction.guildId, resumed
      ? 'Back online. Speakers are awake again.'
      : 'I could not resume that. Maybe it was never paused.'));
    return;
  }

  if (action === 'skip') {
    queue.skip();
    await interaction.update(musicPanelPayload(interaction.guildId, 'Fine, I kicked that track out. Next one.'));
    return;
  }

  if (action === 'stop') {
    queue.destroy();
    await interaction.update(musicPanelPayload(interaction.guildId, 'Queue wiped. Silence restored, tragically.'));
    return;
  }

  await interaction.update(musicPanelPayload(interaction.guildId, 'Unknown button. Someone is pressing suspicious things.'));
}

async function handleNowPlaying(interaction) {
  await interaction.deferReply();

  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.current) {
    await interaction.editReply(statusPayload('Nothing Playing', 'Nothing is playing. I am waiting very loudly on the inside.', colors.warning));
    return;
  }

  await interaction.editReply(queue.nowPlayingPayload());
}

async function handleVoiceCheck(interaction) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'Voice checks only work inside a Discord server. I need a stage, you know.', colors.warning, true));
    return;
  }

  const existingQueue = findQueue(interaction.guildId);

  if (existingQueue && existingQueue.current) {
    await interaction.reply(statusPayload('Voice Active', 'Music is already playing. Voice connection is alive and showing off.', colors.success, true));
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id);
  const voiceChannel = member.voice.channel;

  if (!voiceChannel) {
    await interaction.reply(statusPayload('Join Voice First', 'Join a voice channel, then run `/voicecheck` again. I cannot test an invisible room.', colors.warning, true));
    return;
  }

  const botMember = await interaction.guild.members.fetchMe();
  const permissions = voiceChannel.permissionsFor(botMember);

  if (
    !permissions ||
    !permissions.has(PermissionFlagsBits.Connect) ||
    !permissions.has(PermissionFlagsBits.Speak)
  ) {
    await interaction.reply(statusPayload('Missing Voice Permissions', 'I need `Connect` and `Speak` there. Let the Super Pretty Cyber Girl talk.', colors.danger, true));
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  const queue = getQueue(interaction.guildId);

  try {
    await queue.connect(voiceChannel);
    await interaction.editReply(statusPayload('Voice Connection OK', `Connected to **${escapeMarkdown(voiceChannel.name)}**. Stage access confirmed.`, colors.success));
  } finally {
    queue.destroy();
  }
}

async function replyWithError(interaction, error) {
  console.error(`Interaction error: ${cleanError(error)}`);

  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(statusPayload('Error', cleanError(error), colors.danger)).catch(() => {});
    return;
  }

  await interaction.reply(statusPayload('Error', cleanError(error), colors.danger, true)).catch(() => {});
}

function statusPayload(title, description, color = colors.default, ephemeral = false, options = {}) {
  return embedPayload(
    makeEmbed({ author: uiFooter, title, description, color, footer: uiFooter }),
    ephemeral ? { ...options, ephemeral: true } : options,
  );
}

function compactFields(fields) {
  return fields.filter(Boolean);
}

function songTitleMarkdown(song) {
  return `**${fieldText(song.title || 'Unknown title', resultTitleMaxLength)}**`;
}

function fieldText(value, maxLength) {
  return escapeMarkdown(trimText(value, maxLength));
}

function trimText(value, maxLength) {
  const text = String(value || 'Unknown');

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength - 3)}...`;
}

function escapeMarkdown(value) {
  return String(value).replace(/([\\*_~`>|\[\]])/g, '\\$1');
}

client.login(token).catch(error => {
  const authExplanation = explainDiscordAuthError(error);

  if (authExplanation) {
    console.error(authExplanation);
    process.exit(1);
  }

  console.error('Failed to log in:');
  console.error(error);
  process.exit(1);
});
