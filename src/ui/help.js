const { EmbedBuilder, StringSelectMenuBuilder, ActionRowBuilder } = require('discord.js');

// Ключи категорий связывают пункты меню /help с текстом справки

const HELP_CATEGORIES = {
    track: {
        label: 'Трек',
        emoji: '🎵',
        title: 'Управление треком',
        text:
            '`/play` — воспроизвести трек или плейлист (ссылка или название)\n' +
            '`/search` — поиск на YouTube с выбором из 5 результатов\n\n' +
            '**Кнопки в панели:**\n' +
            '⏮ / ⏭ — предыдущий / следующий трек\n' +
            '⏸ / ▶️ — пауза / возобновить\n' +
            '🔁 — перезапустить текущий трек\n' +
            '💾 — прислать ссылки на трек в ЛС',
    },
    queue: {
        label: 'Очередь',
        emoji: '📋',
        title: 'Очередь и порядок',
        text:
            '📋 — показать текущую очередь\n' +
            '♾️ — повтор текущего трека\n' +
            '🔀 — случайный порядок\n' +
            'История хранит последние 10 треков — доступна через ⏮\n\n' +
            'В `/play` можно вставить сразу несколько ссылок, каждую с новой строки.',
    },
    spotify: {
        label: 'Spotify',
        emoji: '🟢',
        title: 'Поддержка Spotify',
        text:
            'Треки, альбомы и плейлисты (публичные и приватные с `SPOTIFY_SP_DC`).\n' +
            'Можно вставлять целиком код `<iframe>` — бот сам вытащит ссылку.\n\n' +
            '`/settings spotify_account` — выбрать какой Spotify-аккаунт использовать\n' +
            'на этом сервере для приватных плейлистов.',
    },
    settings: {
        label: 'Настройки',
        emoji: '⚙️',
        title: 'Настройки бота',
        text:
            '`/settings prefetch` — предзагрузка следующего трека в фоне\n' +
            '`/settings progress_bar` — прогресс-бар трека (текстом/картинкой/выкл)\n' +
            '`/settings spotify_account` — Spotify-аккаунт для приватных плейлистов\n\n' +
            '`/online` — бот остаётся в канале даже когда очередь пуста\n' +
            '`/offline` — бот выходит из голосового канала\n' +
            '`/menu` — открыть панель управления в текущем канале',
    },
};

function buildHelpEmbed(categoryKey) {
    const cat = HELP_CATEGORIES[categoryKey];
    if (!cat) {
        return new EmbedBuilder()
            .setColor(0x1DB954)
            .setTitle('Помощь')
            .setDescription('Выбери категорию ниже, чтобы узнать подробности.')
            .addFields(
                Object.values(HELP_CATEGORIES).map((c) => ({ name: `${c.emoji} ${c.label}`, value: '\u200b', inline: true }))
            );
    }
    return new EmbedBuilder()
        .setColor(0x1DB954)
        .setTitle(`${cat.emoji} ${cat.title}`)
        .setDescription(cat.text);
}

function buildHelpSelectRow() {
    const menu = new StringSelectMenuBuilder()
        .setCustomId('help_select')
        .setPlaceholder('Выбери категорию')
        .addOptions(
            Object.entries(HELP_CATEGORIES).map(([key, c]) => ({
                label: c.label,
                value: key,
                emoji: c.emoji,
            }))
        );
    return new ActionRowBuilder().addComponents(menu);
}

module.exports = { buildHelpEmbed, buildHelpSelectRow };
