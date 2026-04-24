const { EmbedBuilder } = require('discord.js');

const colors = {
  default: 0x5865f2,
  success: 0x57f287,
  warning: 0xfee75c,
  danger: 0xed4245,
};

function makeEmbed({ title, description, fields, color = colors.default, url, thumbnail, footer } = {}) {
  const embed = new EmbedBuilder().setColor(color);

  if (title) {
    embed.setTitle(title);
  }

  if (description) {
    embed.setDescription(description);
  }

  if (Array.isArray(fields) && fields.length > 0) {
    embed.addFields(fields);
  }

  if (url) {
    embed.setURL(url);
  }

  if (thumbnail) {
    embed.setThumbnail(thumbnail);
  }

  if (footer) {
    embed.setFooter({ text: footer });
  }

  return embed;
}

function embedPayload(embed, options = {}) {
  return {
    ...options,
    embeds: [embed],
  };
}

module.exports = {
  colors,
  embedPayload,
  makeEmbed,
};
