require('dotenv').config();

const {
  ActionRowBuilder,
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
const { cleanError, findQueue, formatDuration, getQueue } = require('./musicQueue');
const { ensureYtDlp, isSupportedYouTubeUrl } = require('./ytdlp');

const { token } = readDiscordConfig();
const playModalCustomId = 'dropplay-url-modal';
const playModalInputId = 'youtube-url';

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
          await interaction.reply(statusPayload('Unknown Command', 'That slash command is not registered here.', colors.warning, true));
      }

      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === playModalCustomId) {
      await handlePlayModal(interaction);
    }
  } catch (error) {
    await replyWithError(interaction, error);
  }
});

async function handlePlay(interaction) {
  const url = interaction.options.getString('url', true).trim();
  await handlePlayUrl(interaction, url, 'Join a voice channel, then run `/play` again.');
}

async function handleDropPlay(interaction) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'Music commands only work inside a Discord server.', colors.warning, true));
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(playModalCustomId)
    .setTitle('Play YouTube URL');

  const input = new TextInputBuilder()
    .setCustomId(playModalInputId)
    .setLabel('YouTube URL')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('https://www.youtube.com/watch?v=...')
    .setRequired(true);

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  await interaction.showModal(modal);
}

async function handlePlayModal(interaction) {
  const url = interaction.fields.getTextInputValue(playModalInputId).trim();
  await handlePlayUrl(interaction, url, 'Join a voice channel, then submit the YouTube link again.');
}

async function handlePlayUrl(interaction, url, joinVoiceMessage) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'Music commands only work inside a Discord server.', colors.warning, true));
    return;
  }

  if (!isSupportedYouTubeUrl(url)) {
    await interaction.reply(statusPayload('Invalid Link', 'Please use a valid YouTube video URL.', colors.warning, true));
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
    await interaction.reply(statusPayload('Missing Voice Permissions', 'I need `Connect` and `Speak` permission in that voice channel.', colors.danger, true));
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
  const title = escapeMarkdown(result.song.title);
  const duration = formatDuration(result.song);

  if (result.started) {
    return embedPayload(makeEmbed({
      title: 'Started Playback',
      description: `**${title}**`,
      fields: [
        { name: 'Duration', value: `\`${duration}\``, inline: true },
        { name: 'Requested by', value: `${requestedBy}`, inline: true },
      ],
      color: colors.success,
      url: result.song.url,
      thumbnail: result.song.thumbnail,
    }));
  }

  return embedPayload(makeEmbed({
    title: 'Added To Queue',
    description: `**${title}**`,
    fields: [
      { name: 'Duration', value: `\`${duration}\``, inline: true },
      { name: 'Position', value: `\`${result.position}\``, inline: true },
      { name: 'Requested by', value: `${requestedBy}`, inline: true },
    ],
    color: colors.default,
    url: result.song.url,
    thumbnail: result.song.thumbnail,
  }));
}

async function handleSkip(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.skip()) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no current song to skip.', colors.warning, true));
    return;
  }

  await interaction.reply(statusPayload('Skipped', 'Moving to the next queued song.', colors.default));
}

async function handleStop(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no active queue to stop.', colors.warning, true));
    return;
  }

  queue.destroy();
  await interaction.reply(statusPayload('Stopped', 'Playback stopped and the queue was cleared.', colors.danger));
}

async function handlePause(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.pause()) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no current song to pause.', colors.warning, true));
    return;
  }

  await interaction.reply(statusPayload('Paused', 'Use `/resume` to continue playback.', colors.default));
}

async function handleResume(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.resume()) {
    await interaction.reply(statusPayload('Nothing Paused', 'There is no paused song to resume.', colors.warning, true));
    return;
  }

  await interaction.reply(statusPayload('Resumed', 'Playback is continuing.', colors.success));
}

async function handleQueue(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue) {
    await interaction.reply(statusPayload('Queue Empty', 'Nothing is queued right now.', colors.warning, true));
    return;
  }

  await interaction.reply(queue.queuePayload());
}

async function handleNowPlaying(interaction) {
  const queue = findQueue(interaction.guildId);

  if (!queue || !queue.current) {
    await interaction.reply(statusPayload('Nothing Playing', 'There is no current song right now.', colors.warning, true));
    return;
  }

  await interaction.reply(queue.nowPlayingPayload());
}

async function handleVoiceCheck(interaction) {
  if (!interaction.guild) {
    await interaction.reply(statusPayload('Server Only', 'Voice checks only work inside a Discord server.', colors.warning, true));
    return;
  }

  const existingQueue = findQueue(interaction.guildId);

  if (existingQueue && existingQueue.current) {
    await interaction.reply(statusPayload('Voice Active', 'Music is already playing, so the voice connection is active.', colors.success, true));
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id);
  const voiceChannel = member.voice.channel;

  if (!voiceChannel) {
    await interaction.reply(statusPayload('Join Voice First', 'Join a voice channel, then run `/voicecheck` again.', colors.warning, true));
    return;
  }

  const botMember = await interaction.guild.members.fetchMe();
  const permissions = voiceChannel.permissionsFor(botMember);

  if (
    !permissions ||
    !permissions.has(PermissionFlagsBits.Connect) ||
    !permissions.has(PermissionFlagsBits.Speak)
  ) {
    await interaction.reply(statusPayload('Missing Voice Permissions', 'I need `Connect` and `Speak` permission in that voice channel.', colors.danger, true));
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  const queue = getQueue(interaction.guildId);

  try {
    await queue.connect(voiceChannel);
    await interaction.editReply(statusPayload('Voice Connection OK', `Connected successfully to **${escapeMarkdown(voiceChannel.name)}**.`, colors.success));
  } finally {
    queue.destroy();
  }
}

async function replyWithError(interaction, error) {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(statusPayload('Error', cleanError(error), colors.danger)).catch(() => {});
    return;
  }

  await interaction.reply(statusPayload('Error', cleanError(error), colors.danger, true)).catch(() => {});
}

function statusPayload(title, description, color = colors.default, ephemeral = false) {
  return embedPayload(makeEmbed({ title, description, color }), ephemeral ? { ephemeral: true } : {});
}

function escapeMarkdown(value) {
  return String(value).replace(/([\\*_~`>|])/g, '\\$1');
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
