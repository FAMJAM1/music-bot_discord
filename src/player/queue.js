const fs = require('fs');
const path = require('path');
const { closeControlPanels, pruneControlPanels, updateNowPlayingMsg, buildEmbed, buildComponents } = require('../ui/panel');
const { createAudioPlayer, NoSubscriberBehavior, AudioPlayerStatus, VoiceConnectionStatus, entersState, createAudioResource, StreamType } = require('@discordjs/voice');
const { getSetting } = require('../settings');
const { CACHE_DIR } = require('../sources/download');
const { forgetFile, ensureLoaded } = require('./cache');
const { safeErr } = require('../format');

// ─── Очередь ────────────────────────────────────────────────────────────────────

const queues = new Map();

function getQueue(guildId) { return queues.get(guildId); }

function destroyQueue(guildId, stoppedBy = null) {
    const queue = queues.get(guildId);
    if (!queue) return;
    queue.destroyed = true;
    killCurrent(queue);
    cleanupPrefetch(queue);
    for (const t of queue.tracks) {
        if (t.isTempFile && t.url) { try { fs.unlinkSync(t.url); } catch {} }
    }
    queue.tracks = [];
    closeControlPanels(queue, stoppedBy ? `⏹ Остановлено — ${stoppedBy}` : '⏹ Остановлено').catch(() => {});
    queue.player.stop(true);
    queue.connection.destroy();
    queues.delete(guildId);
}

function killCurrent(queue) {
    if (queue.currentProcess) {
        try { queue.currentProcess.ytProc?.kill('SIGKILL'); } catch {}
        try { queue.currentProcess.ffProc?.kill('SIGKILL'); } catch {}
        queue.currentProcess = null;
    }
}

function applyShuffleIfNeeded(queue) {
    if (queue.shuffle && queue.tracks.length > 1) {
        const idx = Math.floor(Math.random() * queue.tracks.length);
        const next = queue.tracks.splice(idx, 1)[0];
        queue.tracks.unshift(next);
    }
}

function setVolume(queue) {
    if (!queue.currentResource?.volume) return;
    queue.currentResource.volume.setVolume(queue.muted ? 0 : queue.volume);
}

function rememberTrack(queue) {
    // У пропущенного трека ещё может идти загрузка. Её состояние принадлежит исходному объекту
    const { _load, _abort, ...track } = queue.tracks[0];
    queue.history.unshift(track);
    if (queue.history.length > 10) queue.history.pop();
}

function createQueue(guildId, connection, textChannel) {
    const player = createAudioPlayer({
        behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    const queue = {
        guildId,
        tracks: [],
        history: [],          // последние 10 треков
        player,
        connection,
        textChannel,
        playing: false,
        paused: false,
        currentProcess: null,
        currentResource: null,
        isTransitioning: false,
        destroyed: false,
        loop: false,
        shuffle: false,
        volume: getSetting(guildId, 'volume', 0.8),
        muted: false,
        controlPanels: [],   // все активные панели управления
        prefetchProcess: null,
        prefetchFile: null,
        prefetchReady: false,
        stayInVoice: false,
    };
    queues.set(guildId, queue);

    player.on('stateChange', (oldState, newState) => {
        if (newState.status !== AudioPlayerStatus.Idle) return;
        if (oldState.status === AudioPlayerStatus.Idle) return;
        if (queue.destroyed) return;
        // При ручном переключении команда сама сдвигает очередь, а остановка плеера тоже вызывает Idle
        if (queue.isTransitioning) return;
        queue.isTransitioning = true;
        queue.currentProcess = null;
        queue.currentResource = null;
        queue.paused = false;

        // Повтор — запускаем тот же трек
        if (queue.loop && queue.tracks.length > 0) {
            playNext(guildId);
            return;
        }

        // Сохраняем в историю
        if (queue.tracks[0]) rememberTrack(queue);

        queue.tracks.shift();

        if (queue.tracks.length > 0) {
            applyShuffleIfNeeded(queue);
            playNext(guildId);
        } else {
            queue.playing = false;
            queue.isTransitioning = false;
            closeControlPanels(queue, '✅ Очередь закончилась').catch(() => {});
            if (!queue.controlPanels.length) {
                const note = queue.stayInVoice ? 'остаюсь в канале' : 'покидаю канал';
                textChannel.send(`Очередь закончилась, ${note}`).catch(() => {});
            }
            setTimeout(() => {
                const q = queues.get(guildId);
                // За эти пять секунд на сервере могли открыть новое голосовое подключение
                if (q === queue && !q.playing && !q.stayInVoice) {
                    q.connection.destroy();
                    queues.delete(guildId);
                }
            }, 5000);
        }
    });

    // Фикс двойного скипа: после ошибки плеер сам уходит в Idle
    // Если и тут вызвать shift() и playNext(), пропустим ещё один трек
    player.on('error', (err) => {
        console.error('Player error:', err.message);
    });

    connection.on('error', (err) => {
        console.error('Voice connection error:', err.message);
    });

    connection.on('stateChange', async (oldState, newState) => {
        if (newState.status !== VoiceConnectionStatus.Disconnected) return;
        try {
            await Promise.race([
                entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
                entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
            ]);
        } catch {
            console.error('Voice connection lost, destroying queue for guild', guildId);
            textChannel.send('❌ Потеряно соединение — отключаюсь').catch(() => {});
            destroyQueue(guildId);
        }
    });

    connection.subscribe(player);
    return queue;
}

// Кеш общий для всех серверов. В каждой очереди сохраняем текущий, следующий и предыдущий треки
function sweepFiles() {
    const keep = new Set();
    for (const q of queues.values()) {
        for (const t of q.tracks.slice(0, 2)) if (t._file) keep.add(t._file);
        for (const t of q.history.slice(0, 1)) if (t._file) keep.add(t._file); // кнопка "назад"
    }
    for (const f of fs.readdirSync(CACHE_DIR)) {
        const p = path.join(CACHE_DIR, f);
        try {
            if (!keep.has(p) && Date.now() - fs.statSync(p).mtimeMs > 30_000) fs.unlinkSync(p);
        } catch {}
    }
}

// Совместимость со старым кодом: остановка/выход - отменить загрузки и подчистить файлы
function cleanupPrefetch(queue) {
    for (const t of queue.tracks) if (t._load && !t._file) forgetFile(t);
    setTimeout(sweepFiles, 1000);
}

async function playNext(guildId) {
    const queue = queues.get(guildId);
    if (!queue || queue.destroyed) return;
    if (queue.tracks.length === 0) {
        queue.playing = false;
        queue.isTransitioning = false;
        return;
    }

    // После скипа старая загрузка ещё может завершиться. Чекаем токен, чтобы не запустить прошлый трек
    const token = queue.playToken = (queue.playToken || 0) + 1;
    const track = queue.tracks[0];
    queue.playing = true;
    queue.paused = false;
    queue.isTransitioning = true;

    let file;
    try {
        file = await ensureLoaded(track);
    } catch (err) {
        if (token !== queue.playToken || queue.destroyed) return;   // пока грузили - уже переключили
        console.error(`[play] ${track.title}: ${err.message.split('\n')[0]}`);
        queue.textChannel.send(`⚠️ Не получилось загрузить **${track.title}**, пропускаю`).catch(() => {});
        if (queue.tracks[0] === track) queue.tracks.shift();
        return playNext(guildId);
    }
    if (token !== queue.playToken || queue.destroyed || queue.tracks[0] !== track) return;

    try {
        const resource = createAudioResource(file, { inputType: StreamType.Arbitrary, inlineVolume: true });
        if (track.isTempFile) {
            resource.playStream.once('close', () => { if (!queue.loop) { try { fs.unlinkSync(file); } catch {} } });
        }
        queue.currentResource = resource;
        setVolume(queue);
        queue.player.play(resource);
        queue.isTransitioning = false;
        queue.trackStartedAt = Date.now();
        queue.pausedAt = null;

        // подгрузка следующего - в его собственный файл
        if (queue.tracks[1] && getSetting(guildId, 'prefetch', true)) ensureLoaded(queue.tracks[1]).catch(() => {});
        sweepFiles();

        // Обновляем существующие панели или создаём новую в основном канале
        pruneControlPanels(queue);
        if (queue.controlPanels.length > 0) {
            await updateNowPlayingMsg(queue, queue.guildId);
        } else {
            try {
                const mainPanel = await queue.textChannel.send({
                    embeds: [buildEmbed(queue, queue.guildId)],
                    components: buildComponents(queue),
                });
                queue.controlPanels.push(mainPanel);
            } catch {}
        }
    } catch (err) {
        console.error('playNext error:', err);
        if (token !== queue.playToken) return;
        queue.textChannel.send(`❌ Не удалось воспроизвести: ${safeErr(err)}`).catch(() => {});
        if (queue.tracks[0] === track) queue.tracks.shift();
        forgetFile(track);
        return playNext(guildId);
    }
}

module.exports = { queues, createQueue, playNext, getQueue, destroyQueue, killCurrent, rememberTrack, applyShuffleIfNeeded, setVolume, cleanupPrefetch };
