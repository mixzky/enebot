require('dotenv').config();

const { REST, Routes } = require('discord.js');
const { commands } = require('./commands');
const { explainDiscordAuthError, readDiscordConfig } = require('./config');

const { token, clientId, guildId } = readDiscordConfig();

if (!token || !clientId) {
  console.error('Missing DISCORD_TOKEN or DISCORD_CLIENT_ID in .env');
  process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(token);

async function deployCommands() {
  const route = guildId
    ? Routes.applicationGuildCommands(clientId, guildId)
    : Routes.applicationCommands(clientId);

  await rest.put(route, { body: commands });

  const target = guildId ? `guild ${guildId}` : 'global commands';
  console.log(`Registered ${commands.length} slash commands for ${target}.`);
}

deployCommands().catch(error => {
  console.error('Failed to deploy slash commands:');

  const authExplanation = explainDiscordAuthError(error);

  if (authExplanation) {
    console.error(authExplanation);
    process.exit(1);
  }

  console.error(error);
  process.exit(1);
});
