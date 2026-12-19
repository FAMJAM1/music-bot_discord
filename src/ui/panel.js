const { parseDuration } = require('../format');
const { EmbedBuilder, ButtonBuilder, ActionRowBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const { getSetting } = require('../settings');


const NP_GIF = 'https://c.tenor.com/fdHXQgnfQGUAAAAC/tenor.gif';


let _canvasLib = null;
let _canvasTried = false;
function tryLoadCanvas() {
    if (_canvasTried) return _canvasLib;
    _canvasTried = true;
    try { _canvasLib = require('canvas'); } catch { _canvasLib = null; }
    return _canvasLib;
}

function getElapsedSeconds(queue) {
    if (!queue.trackStartedAt) return 0;
    const end = queue.paused && queue.pausedAt ? queue.pausedAt : Date.now();
    return Math.max(0, Math.floor((end - queue.trackStartedAt) / 1000));
}

function buildTextProgressBar(queue, track) {
    const total = track.durationSec || 0;
    if (!total) return null;
    const elapsed = Math.min(getElapsedSeconds(queue), total);
    const barLen = 20;
    const pos = Math.round((elapsed / total) * (barLen - 1));
    let bar = '';
    for (let i = 0; i < barLen; i++) bar += i === pos ? '●' : '▬';
    return `${bar}\n${parseDuration(elapsed, true)} / ${track.duration}`;
}

async function buildImageProgressBar(queue, track) {
    const canvas = tryLoadCanvas();
    if (!canvas) return null;
    const total = track.durationSec || 0;
    if (!total) return null;
    const elapsed = Math.min(getElapsedSeconds(queue), total);
    const progress = elapsed / total;

    const W = 500, H = 60;
    const cnv = canvas.createCanvas(W, H);
    const ctx = cnv.getContext('2d');

    const barX = 10, barY = 30, barW = 480, barH = 6;
    ctx.fillStyle = '#4f545c';
    roundRect(ctx, barX, barY, barW, barH, 3);
    ctx.fill();

    const fillW = Math.max(6, Math.round(barW * progress));
    ctx.fillStyle = '#1db954';
    roundRect(ctx, barX, barY, fillW, barH, 3);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(barX + fillW, barY + barH / 2, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    ctx.fillStyle = '#949ba4';
    ctx.font = '16px sans-serif';
    ctx.fillText(parseDuration(elapsed, true), barX, barY + 30);
    const rightLabel = track.duration;
    const rightWidth = ctx.measureText(rightLabel).width;
    ctx.fillText(rightLabel, barX + barW - rightWidth, barY + 30);

    return cnv.toBuffer('image/png');
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function buildEmbed(queue, guildId = null) {
    const track = queue.tracks[0];
    if (!track) return new EmbedBuilder().setDescription('Ничего не играет');

    const volLabel = queue.muted ? '🔇 Замучен' : `🔊 ${Math.round(queue.volume * 100)}%`;
    const barMode = getSetting(guildId, 'progressBar', 'off');

    const embed = new EmbedBuilder()
        .setColor(0x1DB954)
        .setAuthor({ name: '🎵 Сейчас играет' })
        .setTitle(track.title.slice(0, 256))
        .setDescription(`**${track.author}**`)
        .addFields(
            { name: 'Запросил', value: track.requestedBy ?? 'Неизвестно', inline: true },
            { name: 'Длительность', value: track.duration,                  inline: true },
            { name: 'Статус',       value: queue.paused ? '⏸ Пауза' : '▶️ Играет', inline: true },
        )
        .setThumbnail(track.thumbnail ?? null)
        .setFooter({ text: `Повтор: ${queue.loop ? 'ВКЛ 🔁' : 'ВЫКЛ'} • Случайный: ${queue.shuffle ? 'ВКЛ 🔀' : 'ВЫКЛ'} • ${volLabel}` });

    if (barMode === 'text') {
        const bar = buildTextProgressBar(queue, track);
        if (bar) embed.addFields({ name: '\u200b', value: bar });
        embed.setImage(NP_GIF);
    } else if (barMode === 'image') {
        // Имя файла должно совпадать с именем вложения в updateNowPlayingMsg
        embed.setImage('attachment://progress.png');
    } else {
        embed.setImage(NP_GIF);
    }

    return embed;
}

function buildComponents(queue) {
    const B = (id, emoji, style) =>
        new ButtonBuilder().setCustomId(id).setEmoji(emoji).setStyle(style);
    const BL = (id, label, style) =>
        new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

    const row1 = new ActionRowBuilder().addComponents(
        B('btn_prev',  '⏮️', ButtonStyle.Secondary),
        B(queue.paused ? 'btn_resume' : 'btn_pause', queue.paused ? '▶️' : '⏸️',
          queue.paused ? ButtonStyle.Success : ButtonStyle.Secondary),
        B('btn_skip',  '⏭️', ButtonStyle.Secondary),
    );

    const row2 = new ActionRowBuilder().addComponents(
        B('btn_mute',     '🔇', queue.muted ? ButtonStyle.Danger : ButtonStyle.Secondary),
        B('btn_vol_down', '🔉', ButtonStyle.Secondary),
        B('btn_vol_up',   '🔊', ButtonStyle.Secondary),
    );

    const row3 = new ActionRowBuilder().addComponents(
        B('btn_queue',  '📋', ButtonStyle.Secondary),
        B('btn_save',   '💾', ButtonStyle.Secondary),
        BL('btn_loop',  '♾️',  queue.loop    ? ButtonStyle.Primary : ButtonStyle.Secondary),
    );

    const row4 = new ActionRowBuilder().addComponents(
        B('btn_replay',   '🔁', ButtonStyle.Secondary),
        B('btn_stop',     '⏹️', ButtonStyle.Danger),
        B('btn_shuffle',  '🔀', queue.shuffle ? ButtonStyle.Primary : ButtonStyle.Secondary),
    );

    return [row1, row2, row3, row4];
}

async function updateNowPlayingMsg(queue, guildId = null) {
    if (!queue.controlPanels.length) return;
    const embed = buildEmbed(queue, guildId);
    const barMode = getSetting(guildId, 'progressBar', 'off');
    // После смены режима картинка старого прогресс-бара больше не нужна
    const payload = { embeds: [embed], components: buildComponents(queue), files: [] };

    if (barMode === 'image') {
        const track = queue.tracks[0];
        const buf = track ? await buildImageProgressBar(queue, track).catch(() => null) : null;
        if (buf) {
            payload.files = [new AttachmentBuilder(buf, { name: 'progress.png' })];
        } else {
            embed.setImage(NP_GIF); // Фолбэк на гифку, если не удалось нарисовать прогресс-бар
        }
    }

    await Promise.all(queue.controlPanels.map((msg) => msg.edit(payload).catch(() => {})));
}

function pruneControlPanels(queue) {
    queue.controlPanels = queue.controlPanels.filter((msg) => {
        try { return !!msg.id; } catch { return false; }
    });
}

async function closeControlPanels(queue, text) {
    await Promise.all(queue.controlPanels.map((msg) =>
        msg.edit({ content: text || null, embeds: [], components: [], files: [] }).catch(() => {})
    ));
    queue.controlPanels = [];
}

module.exports = { closeControlPanels, pruneControlPanels, updateNowPlayingMsg, buildEmbed, buildComponents, tryLoadCanvas };
