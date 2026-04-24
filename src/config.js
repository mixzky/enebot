function readDiscordConfig() {
  return {
    token: normalizeToken(process.env.DISCORD_TOKEN),
    clientId: trimOptional(process.env.DISCORD_CLIENT_ID),
    guildId: trimOptional(process.env.DISCORD_GUILD_ID),
  };
}

function normalizeToken(value) {
  const token = trimOptional(value);

  if (!token) {
    return undefined;
  }

  return token.replace(/^Bot\s+/i, '');
}

function trimOptional(value) {
  return typeof value === 'string' ? value.trim() : undefined;
}

function explainDiscordAuthError(error) {
  if (error && error.status === 401) {
    return [
      'Discord rejected DISCORD_TOKEN with 401 Unauthorized.',
      'Use the Bot token from Discord Developer Portal > Bot > Reset Token / Copy Token.',
      'Do not use the OAuth2 client secret, public key, or an invite URL.',
      'Make sure DISCORD_CLIENT_ID is from the same application as that bot token.',
    ].join('\n');
  }

  return null;
}

module.exports = {
  explainDiscordAuthError,
  readDiscordConfig,
};
