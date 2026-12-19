require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes } = require('discord.js');
const { initCache } = require('./src/sources/download');
const { commands } = require('./src/commands/definitions');
const { handleInteraction } = require('./src/commands/interaction');
const { queues } = require('./src/player/queue');
const { getSetting } = require('./src/settings');
const { updateNowPlayingMsg } = require('./src/ui/panel');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ],
    allowedMentions: { parse: [] },  // Упоминания в названиях треков и ошибках не должны никого пинговать
});

// Один процесс обслуживает все серверы, поэтому логируем и ошибки, которые пропустили обработчики
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e?.message || e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e?.message || e));

initCache();

client.once('clientReady', async () => {
    console.log(`Logged in as ${client.user.tag}, guilds: ${client.guilds.cache.size}`);
    const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
    try {
        await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
        console.log('Slash commands registered globally');
    } catch (err) {
        console.error('Failed to register commands:', err);
    }
});

client.on('interactionCreate', handleInteraction);

// На паузе и без прогресс-бара время на панели не меняется. Лишний раз не дёргаем API Discord
setInterval(() => {
    for (const queue of queues.values()) {
        if (!queue.playing || queue.paused || !queue.controlPanels.length) continue;
        const mode = getSetting(queue.guildId, 'progressBar', 'off');
        if (mode === 'off') continue;
        updateNowPlayingMsg(queue, queue.guildId).catch(() => {});
    }
}, 15_000);

client.login(process.env.TOKEN);
