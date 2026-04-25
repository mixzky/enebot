const { SlashCommandBuilder } = require('discord.js');

const commandBuilders = [
  new SlashCommandBuilder()
    .setName('play')
    .setDescription('Play a YouTube video or playlist in your voice channel')
    .addStringOption(option =>
      option
        .setName('url')
        .setDescription('YouTube video or playlist URL')
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName('dropplay')
    .setDescription('Open a YouTube video or playlist URL input box'),
  new SlashCommandBuilder()
    .setName('music')
    .setDescription("Open Ene's interactive music control panel"),
  new SlashCommandBuilder()
    .setName('skip')
    .setDescription('Skip the current song'),
  new SlashCommandBuilder()
    .setName('stop')
    .setDescription('Stop playback, clear the queue, and leave voice'),
  new SlashCommandBuilder()
    .setName('pause')
    .setDescription('Pause playback'),
  new SlashCommandBuilder()
    .setName('resume')
    .setDescription('Resume playback'),
  new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Show the current music queue'),
  new SlashCommandBuilder()
    .setName('nowplaying')
    .setDescription('Show the current song and who requested it'),
  new SlashCommandBuilder()
    .setName('voicecheck')
    .setDescription('Test whether the bot can join your voice channel'),
];

module.exports = {
  commands: commandBuilders.map(command => command.toJSON()),
};
