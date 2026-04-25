const { EmbedBuilder } = require('discord.js');

const colors = {
  default: 0xff5500,
  success: 0x1db954,
  warning: 0xffcc4d,
  danger: 0xff4f4f,
  muted: 0x2f3136,
};

function makeEmbed({ title, description, fields, color = colors.default, url, thumbnail, footer, author } = {}) {
  const embed = new EmbedBuilder().setColor(color);

  if (author) {
    embed.setAuthor({ name: author });
  }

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
