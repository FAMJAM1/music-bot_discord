const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');

// При старте этот список целиком заменяет глобальные команды приложения в Discord

const commands = [
    new SlashCommandBuilder()
        .setName('play')
        .setDescription('Play a track or playlist (YouTube / SoundCloud / Spotify)')
        .addStringOption((opt) =>
            opt.setName('query').setDescription('Track name, artist, or URL').setRequired(true)
        ),
    new SlashCommandBuilder()
        .setName('search')
        .setDescription('Search YouTube and pick from results')
        .addStringOption((opt) =>
            opt.setName('query').setDescription('Search query').setRequired(true)
        ),
    new SlashCommandBuilder()
        .setName('menu')
        .setDescription('Открыть панель управления в текущем канале'),
    new SlashCommandBuilder()
        .setName('online')
        .setDescription('Бот зайдёт в канал и не будет выходить пока не скажешь /offline'),
    new SlashCommandBuilder()
        .setName('offline')
        .setDescription('Бот выйдет из голосового канала'),
    new SlashCommandBuilder()
        .setName('settings')
        .setDescription('Настройки бота для этого сервера')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((sub) =>
            sub.setName('prefetch')
               .setDescription('Предзагрузка следующего трека пока играет текущий')
               .addBooleanOption((opt) =>
                   opt.setName('enabled')
                      .setDescription('Включить или выключить')
                      .setRequired(true)
               )
        )
        .addSubcommand((sub) =>
            sub.setName('spotify_account')
               .setDescription('Какой Spotify-аккаунт использовать для приватных плейлистов на этом сервере')
               .addIntegerOption((opt) =>
                   opt.setName('номер')
                      .setDescription('Номер аккаунта из .env (SPOTIFY_SP_DC_N), 0 — не использовать')
                      .setRequired(true)
                      .setMinValue(0)
                      .setMaxValue(9)
               )
        )
        .addSubcommand((sub) =>
            sub.setName('progress_bar')
               .setDescription('Показывать прогресс-бар трека в панели управления')
               .addStringOption((opt) =>
                   opt.setName('режим')
                      .setDescription('Как показывать прогресс')
                      .setRequired(true)
                      .addChoices(
                          { name: 'Выключено', value: 'off' },
                          { name: 'Текстом', value: 'text' },
                          { name: 'Картинкой', value: 'image' },
                      )
               )
        ),
    new SlashCommandBuilder()
        .setName('help')
        .setDescription('Список команд и как пользоваться ботом'),
].map((cmd) => cmd.toJSON());

module.exports = { commands };
