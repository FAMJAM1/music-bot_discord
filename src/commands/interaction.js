const { queues, createQueue, playNext, getQueue, destroyQueue, killCurrent, rememberTrack, applyShuffleIfNeeded, setVolume, cleanupPrefetch } = require('../player/queue');
const { joinVoiceChannel, entersState, VoiceConnectionStatus } = require('@discordjs/voice');
const { fetchTracks, searchTracks } = require('../sources/search');
const { safeErr } = require('../format');
const { StringSelectMenuBuilder, ActionRowBuilder, PermissionFlagsBits } = require('discord.js');
const { buildEmbed, buildComponents, tryLoadCanvas, updateNowPlayingMsg, closeControlPanels } = require('../ui/panel');
const { saveSetting } = require('../settings');
const { buildHelpEmbed, buildHelpSelectRow } = require('../ui/help');

// Если бот уже в войсе, управлять плеером можно только из того же канала
function inBotVoice(interaction) {
    const botCh = interaction.guild?.members?.me?.voice?.channelId;
    return !botCh || interaction.member?.voice?.channelId === botCh;
}
const NOT_IN_VOICE = { content: 'Управлять музыкой может только тот, кто в голосовом канале с ботом', ephemeral: true };

function requireVoice(interaction) {
    const channel = interaction.member?.voice?.channel;
    if (!channel) {
        interaction.reply({ content: 'Ты должен быть в голосовом канале', ephemeral: true }).catch(() => {});
        return null;
    }
    return channel;
}

async function ensureQueue(interaction, voiceChannel) {
    let queue = queues.get(interaction.guild.id);
    if (!queue) {
        const connection = joinVoiceChannel({
            channelId: voiceChannel.id,
            guildId: interaction.guild.id,
            adapterCreator: interaction.guild.voiceAdapterCreator,
            selfDeaf: true,
        });
        try {
            await entersState(connection, VoiceConnectionStatus.Ready, 10_000);
        } catch {
            connection.destroy();
            await interaction.followUp('Не удалось подключиться к голосовому каналу')
            return null;
        }
        queue = createQueue(interaction.guild.id, connection, interaction.channel);
    }
    return queue;
}

async function handleInteraction(interaction) {
    if (!interaction.guild) {  // В личке нет guild, а дальше очередь ищем по guild.id
        if (interaction.isRepliable()) interaction.reply({ content: 'Я работаю только на серверах', ephemeral: true }).catch(() => {});
        return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'play') {
        const voiceChannel = requireVoice(interaction);
        if (!voiceChannel) return;
        if (!inBotVoice(interaction)) return interaction.reply(NOT_IN_VOICE);
        const query = interaction.options.getString('query');
        await interaction.deferReply();

        try {
            // Из Spotify иногда копируют весь iframe. Достаём ссылку и убираем из неё /embed
            const urlMatches = query.match(/https?:\/\/[^\s"'<>]+/g) || [];
            const lines = (urlMatches.length > 0 ? urlMatches : query.split(/\n+/).map((l) => l.trim()).filter((l) => l.startsWith('http')))
                .map((u) => u.replace('open.spotify.com/embed/', 'open.spotify.com/'));
            const queryList = lines.length > 0 ? lines.slice(0, 5) : [query.trim()];  // До пяти ссылок на один /play

            const allTracks = [];
            const errors = [];

            for (const q of queryList) {
                try {
                    const tracks = await fetchTracks(q, interaction.guild.id);
                    tracks.forEach((t) => { t.requestedBy = `<@${interaction.user.id}>`; });
                    allTracks.push(...tracks);
                } catch (err) {
                    console.error('[play] fetchTracks:', err.name, err.code);
                    errors.push(`❌ \`${q.slice(0, 60).replace(/`/g, '')}\`: ${safeErr(err)}`);
                }
            }

            if (allTracks.length > 100) allTracks.length = 100;  // Лимит общий для всех плейлистов в запросе
            if (!allTracks.length) {
                return interaction.followUp(errors.length ? errors.join('\n') : '❌ Ничего не найдено');
            }

            const queue = await ensureQueue(interaction, voiceChannel);
            if (!queue) return;

            const wasEmpty = queue.tracks.length === 0;
            queue.tracks.push(...allTracks);

            if (wasEmpty && !queue.playing) playNext(interaction.guild.id);

            let reply = allTracks.length === 1
                ? `${wasEmpty ? '🎵 Сейчас играет' : '➕ Добавлено в очередь'}: **${allTracks[0].title}** — **${allTracks[0].author}** [${allTracks[0].duration}]`
                : `➕ Добавлено **${allTracks.length} треков** в очередь`;

            if (errors.length) reply += `\n\n${errors.join('\n')}`;
            await interaction.followUp(reply);
        } catch (err) {
            console.error(err);
            await interaction.followUp(`❌ Не удалось воспроизвести: ${safeErr(err)}`);
        }
    }

    else if (interaction.isChatInputCommand() && interaction.commandName === 'search') {
        const voiceChannel = requireVoice(interaction);
        if (!voiceChannel) return;
        const query = interaction.options.getString('query');
        await interaction.deferReply();

        try {
            const tracks = await searchTracks(query);
            if (!tracks.length) return interaction.followUp('❌ Ничего не найдено');

            const menu = new StringSelectMenuBuilder()
                .setCustomId('search_pick')
                .setPlaceholder('Выбери трек..')
                .addOptions(tracks.map((t, i) => ({
                    label: t.title.slice(0, 100),
                    description: `${t.author} [${t.duration}]`.slice(0, 100),
                    value: String(i),
                })));

            const row = new ActionRowBuilder().addComponents(menu);
            const msg = await interaction.followUp({
                content: `🔍 Результаты поиска по **${query}**:`,
                components: [row],
            });

            const collector = msg.createMessageComponentCollector({
                filter: (i) => i.user.id === interaction.user.id,
                time: 30000,
                max: 1,
            });

            collector.on('collect', async (i) => {
                const track = tracks[parseInt(i.values[0])];
                track.requestedBy = `<@${i.user.id}>`;
                await i.deferUpdate();
                try {
                    const queue = await ensureQueue(interaction, voiceChannel);
                    if (!queue) return;
                    const wasEmpty = queue.tracks.length === 0;
                    queue.tracks.push(track);
                    if (wasEmpty && !queue.playing) playNext(interaction.guild.id);
                    await msg.edit({
                        content: wasEmpty
                            ? `🎵 Сейчас играет: **${track.title}** — **${track.author}**`
                            : `➕ Добавлено в очередь: **${track.title}** — **${track.author}**`,
                        components: [],
                    });
                } catch (err) {
                    await msg.edit({ content: `❌ Ошибка: ${safeErr(err)}`, components: [] });
                }
            });

            collector.on('end', (_, reason) => {
                if (reason === 'time') {
                    msg.edit({ content: '⏰ Время поиска истекло', components: [] }).catch(() => {});
                }
            });
        } catch (err) {
            console.error(err);
            await interaction.followUp(`❌ Ошибка поиска: ${safeErr(err)}`);
        }
    }

    else if (interaction.isChatInputCommand() && interaction.commandName === 'menu') {
        const queue = getQueue(interaction.guild.id);
        if (!queue?.playing) {
            return interaction.reply({ content: 'Ничего не играет', ephemeral: true });
        }
        const panel = await interaction.reply({
            embeds: [buildEmbed(queue, queue.guildId)],
            components: buildComponents(queue),
            fetchReply: true,
        });
        queue.controlPanels = queue.controlPanels || [];
        queue.controlPanels.push(panel);
    }

    else if (interaction.isChatInputCommand() && interaction.commandName === 'online') {
        const voiceChannel = requireVoice(interaction);
        if (!voiceChannel) return;
        await interaction.deferReply({ ephemeral: true });
        let queue = getQueue(interaction.guild.id);
        if (!queue) {
            queue = await ensureQueue(interaction, voiceChannel);
            if (!queue) return;
        }
        queue.stayInVoice = true;
        await interaction.followUp({ content: '✅ Буду в канале пока не скажешь /offline', ephemeral: true });
    }

    else if (interaction.isChatInputCommand() && interaction.commandName === 'offline') {
        const queue = getQueue(interaction.guild.id);
        if (!queue) return interaction.reply({ content: 'Меня нет в канале', ephemeral: true });
        if (!inBotVoice(interaction)) return interaction.reply(NOT_IN_VOICE);
        destroyQueue(interaction.guild.id);
        await interaction.reply({ content: '👋 Вышел из канала', ephemeral: true });
    }

    else if (interaction.isChatInputCommand() && interaction.commandName === 'settings') {
        // Чекаем права при каждом вызове: выбранный аккаунт Spotify действует на весь сервер
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
            return interaction.reply({ content: 'Настройки меняет только тот, кто управляет сервером', ephemeral: true });
        }
        const sub = interaction.options.getSubcommand();
        if (sub === 'prefetch') {
            const enabled = interaction.options.getBoolean('enabled');
            saveSetting(interaction.guild.id, 'prefetch', enabled);
            await interaction.reply({
                content: `Предзагрузка треков: **${enabled ? '✅ включена' : '❌ выключена'}**`,
                ephemeral: true,
            });
        } else if (sub === 'spotify_account') {
            const num = interaction.options.getInteger('номер');
            if (num === 0) {
                saveSetting(interaction.guild.id, 'spotifyAccount', null);
                await interaction.reply({ content: 'Приватные плейлисты Spotify отключены для этого сервера', ephemeral: true });
            } else if (!process.env[`SPOTIFY_SP_DC_${num}`]) {
                await interaction.reply({ content: `SPOTIFY_SP_DC_${num} не найден в .env`, ephemeral: true });
            } else {
                saveSetting(interaction.guild.id, 'spotifyAccount', num);
                await interaction.reply({ content: `Для этого сервера теперь используется Spotify-аккаунт #${num}`, ephemeral: true });
            }
        } else if (sub === 'progress_bar') {
            const mode = interaction.options.getString('режим');
            if (mode === 'image' && !tryLoadCanvas()) {
                return interaction.reply({
                    content: '❌ Пакет `canvas` не установлен на сервере. Выполни `npm install canvas` или выбери режим "Текстом".',
                    ephemeral: true,
                });
            }
            saveSetting(interaction.guild.id, 'progressBar', mode);
            const labels = { off: 'выключен', text: 'текстовый', image: 'картинкой' };
            await interaction.reply({ content: `Прогресс-бар: **${labels[mode]}**`, ephemeral: true });

            // Обновляем панель сразу, не дожидаясь следующего трека
            const activeQueue = getQueue(interaction.guild.id);
            if (activeQueue?.playing) {
                updateNowPlayingMsg(activeQueue, interaction.guild.id).catch(() => {});
            }
        }
    }

    else if (interaction.isChatInputCommand() && interaction.commandName === 'help') {
        await interaction.reply({
            embeds: [buildHelpEmbed(null)],
            components: [buildHelpSelectRow()],
        });
    }

    else if (interaction.isStringSelectMenu() && interaction.customId === 'help_select') {
        const categoryKey = interaction.values[0];
        await interaction.update({
            embeds: [buildHelpEmbed(categoryKey)],
            components: [buildHelpSelectRow()],
        });
    }

    else if (interaction.isButton()) {
        const queue = getQueue(interaction.guild?.id);
        const id = interaction.customId;
        if (id !== 'btn_queue' && !inBotVoice(interaction)) return interaction.reply(NOT_IN_VOICE);

        // Очередь можно показать даже без активного воспроизведения
        if (id === 'btn_queue') {
            if (!queue || queue.tracks.length === 0) {
                return interaction.reply({ content: '📋 Очередь пуста', ephemeral: true });
            }
            const [current, ...rest] = queue.tracks;
            const list = rest.length
                ? rest.slice(0, 10).map((t, i) => `${i + 1}. **${t.title}** — ${t.author} [${t.duration}]`).join('\n')
                : 'Больше треков нет';
            return interaction.reply({
                content: `🎵 **Сейчас играет:** ${current.title} — ${current.author} [${current.duration}]\n\n**В очереди:**\n${list}`,
                ephemeral: true,
            });
        }

        if (!queue?.playing) {
            return interaction.reply({ content: 'Ничего не играет', ephemeral: true });
        }

        switch (id) {

            case 'btn_prev': {
                if (!queue.history.length) {
                    return interaction.reply({ content: 'История треков пуста', ephemeral: true });
                }
                const prev = queue.history.shift();
                prev.requestedBy = prev.requestedBy ?? `<@${interaction.user.id}>`;
                queue.tracks.unshift(prev);
                queue.isTransitioning = true;
                killCurrent(queue);
                queue.player.stop(true);
                await interaction.deferUpdate();
                playNext(interaction.guild.id);
                break;
            }

            case 'btn_pause': {
                queue.player.pause();
                queue.paused = true;
                queue.pausedAt = Date.now();
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            case 'btn_resume': {
                queue.player.unpause();
                queue.paused = false;
                if (queue.pausedAt && queue.trackStartedAt) {
                    queue.trackStartedAt += Date.now() - queue.pausedAt; // Иначе прогресс-бар перескочит вперёд на время паузы
                }
                queue.pausedAt = null;
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            case 'btn_skip': {
                queue.isTransitioning = true;
                // После скипа трек должен остаться доступным по кнопке «Назад»
                if (queue.tracks[0]) rememberTrack(queue);
                killCurrent(queue);
                queue.player.stop(true);
                await interaction.deferUpdate();
                queue.tracks.shift();
                if (queue.tracks.length > 0) {
                    applyShuffleIfNeeded(queue);
                    playNext(interaction.guild.id);
                } else {
                    queue.playing = false;
                    queue.isTransitioning = false;
                    closeControlPanels(queue, '✅ Очередь закончилась').catch(() => {});
                }
                break;
            }

            case 'btn_mute': {
                queue.muted = !queue.muted;
                setVolume(queue);
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            case 'btn_vol_down': {
                queue.volume = Math.max(0, Math.round((queue.volume - 0.1) * 10) / 10);
                queue.muted = queue.volume === 0;
                setVolume(queue);
                saveSetting(interaction.guild.id, 'volume', queue.volume);
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            case 'btn_vol_up': {
                queue.volume = Math.min(1, Math.round((queue.volume + 0.1) * 10) / 10);
                queue.muted = false;
                setVolume(queue);
                saveSetting(interaction.guild.id, 'volume', queue.volume);
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            case 'btn_save': {
                const track = queue.tracks[0];
                try {
                    const lines = [`💾 **${track.title}** — **${track.author}** [${track.duration}]`];
                    if (track.url) {
                        let label = 'Ссылка';
                        if (/youtu\.?be|youtube\.com/.test(track.url)) label = 'YouTube';
                        else if (/soundcloud\.com/.test(track.url)) label = 'SoundCloud';
                        else if (/tiktok\.com/.test(track.url)) label = 'TikTok';
                        else if (track.url.startsWith('/tmp') || track.url.startsWith('/var/folders')) label = 'Telegram';
                        lines.push(`${label}: ${track.url.startsWith('/') ? track.tgUrl ?? '(локальный файл)' : track.url}`);
                    }
                    if (track.spotifyUrl) lines.push(`Spotify: ${track.spotifyUrl}`);
                    await interaction.user.send(lines.join('\n'));
                    await interaction.reply({ content: '💾 Отправлено в личные сообщения', ephemeral: true });
                } catch {
                    await interaction.reply({ content: 'Не удалось отправить ЛС. Разреши личные сообщения от участников сервера', ephemeral: true });
                }
                break;
            }

            case 'btn_loop': {
                queue.loop = !queue.loop;
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            case 'btn_replay': {
                queue.isTransitioning = true;
                killCurrent(queue);
                queue.player.stop(true);
                await interaction.deferUpdate();
                playNext(interaction.guild.id); // Без shift() плеер заново запустит текущий трек
                break;
            }

            case 'btn_stop': {
                if (queue.stayInVoice) {
                    // При включённом /online останавливаем музыку, но остаёмся в войсе
                    queue.isTransitioning = true;
                    killCurrent(queue);
                    cleanupPrefetch(queue);
                    queue.tracks = [];
                    queue.player.stop(true);
                    queue.playing = false;
                    queue.isTransitioning = false;
                    await closeControlPanels(queue, `⏹ Остановлено — <@${interaction.user.id}> (жду новых треков)`);
                } else {
                    destroyQueue(interaction.guild.id, `<@${interaction.user.id}>`);
                }
                await interaction.deferUpdate();
                break;
            }

            case 'btn_shuffle': {
                queue.shuffle = !queue.shuffle;
                await updateNowPlayingMsg(queue, queue.guildId);
                await interaction.deferUpdate();
                break;
            }

            default:
                await interaction.deferUpdate();
        }
    }
}

module.exports = { handleInteraction };
