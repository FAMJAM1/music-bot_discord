const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { PermissionFlagsBits } = require('discord.js');
const { commands } = require('../src/commands/definitions');
const { handleInteraction } = require('../src/commands/interaction');
const { parseSpotifyUrl } = require('../src/sources/spotify');
const { getQueue } = require('../src/player/queue');

test('Регистрация семи команд и права на настройки', () => {
    const data = commands.map(command => command.toJSON ? command.toJSON() : command);
    assert.deepEqual(data.map(c => c.name), ['play', 'search', 'menu', 'online', 'offline', 'settings', 'help']);
    const settings = data.find(c => c.name === 'settings');
    assert.equal(settings.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
    assert.deepEqual(settings.options.map(o => o.name), ['prefetch', 'spotify_account', 'progress_bar']);
});

test('Модули загружаются без запуска клиента и создания очереди', () => {
    assert.equal(typeof handleInteraction, 'function');
    assert.equal(getQueue('test'), undefined);
    assert.ok(parseSpotifyUrl('https://open.spotify.com/track/0123456789ABCDEFGHIJKL'));
});

test('Spotify: при сбое API данные трека и альбома берутся из embed', async () => {
    const ctx = {
        require: id => id === '../format' ? require('../src/format') : {},
        module: {}, console: { error() {} },
    };
    vm.runInNewContext(readFileSync(require.resolve('../src/sources/spotify'), 'utf8'), ctx);
    ctx.spotifyGet = async () => { throw new Error('offline'); };
    const entity = {
        name: 'Song', duration: 59900, artists: [{ name: 'Artist' }],
        visualIdentity: { image: [{ url: 'small', maxWidth: 100 }, { url: 'cover', maxWidth: 640 }] },
        trackList: [{ title: 'Song', subtitle: 'Artist', duration: 59900, uri: 'spotify:track:abc' }],
    };
    const data = { props: { pageProps: { state: { data: { entity } } } } };
    ctx.httpsGetHtml = async () => ({ html: `<script id="__NEXT_DATA__">${JSON.stringify(data)}</script>` });
    const [track] = await ctx.module.exports.fetchSpotifyTrack('abc');
    const [albumTrack] = await ctx.module.exports.fetchSpotifyAlbum('album');
    for (const t of [track, albumTrack]) {
        assert.equal(t.spotifySearch, 'Song Artist');
        assert.equal(t.duration, '1:00');
        assert.equal(t.thumbnail, 'cover');
        assert.equal(t.spotifyUrl, 'https://open.spotify.com/track/abc');
    }
});
