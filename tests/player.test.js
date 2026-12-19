const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

// Берём только функции плеера, чтобы подменить часы, загрузку треков и подключение к Discord
const source = ['format', 'player/cache', 'player/queue', 'sources/spotify', 'ui/panel']
    .map(name => readFileSync(`${__dirname}/../src/${name}.js`, 'utf8')).join('\n');
function player(overrides = {}) {
    const ctx = {
        AbortController, queues: new Map(), createAudioPlayer: () => new EventEmitter(),
        NoSubscriberBehavior: { Pause: 'pause' }, AudioPlayerStatus: { Idle: 'idle' },
        getSetting: (_, __, fallback) => fallback, closeControlPanels: async () => {},
        ...overrides,
    };
    const names = ['parseDuration', 'getElapsedSeconds', 'buildTextProgressBar', 'createQueue',
        'rememberTrack', 'ensureLoaded', 'forgetFile', 'spotifyTrackDesc'];
    const functions = names.map(name => {
        const match = source.match(new RegExp(`^function ${name}\\(.*?^}`, 'ms'));
        assert.ok(match, name);
        return match[0];
    });
    vm.runInNewContext(functions.join('\n'), ctx);
    return ctx;
}

test('Прогресс начинается с нуля и заканчивается на полной длительности', () => {
    const p = player({ Date: { now: () => 1000 } });
    const track = p.spotifyTrackDesc({ name: 'demo', duration_ms: 59900 });
    assert.equal(track.durationSec, 60);
    assert.equal(p.parseDuration(0), '?:??');
    assert.match(p.buildTextProgressBar({ trackStartedAt: 1000 }, track), /0:00 \/ 1:00$/);
    assert.match(p.buildTextProgressBar({ trackStartedAt: -60000 }, track), /1:00 \/ 1:00$/);
});

test('Конец очереди учитывает /online, новое воспроизведение и смену подключения', () => {
    for (const mode of ['ordinary', 'online', 'new', 'playing']) {
        let timer, closed = 0;
        const p = player({ setTimeout: fn => { timer = fn; } });
        const connection = Object.assign(new EventEmitter(), { subscribe() {}, destroy() { closed++; } });
        const q = p.createQueue('g', connection, { send: async () => {} });
        q.stayInVoice = mode === 'online';
        q.tracks.push({ title: 'test' });
        q.player.emit('stateChange', { status: 'playing' }, { status: 'idle' });
        if (mode === 'new') p.createQueue('g', connection, {});
        if (mode === 'playing') q.playing = true;
        timer();
        assert.equal(closed, Number(mode === 'ordinary'), mode);
        assert.equal(p.queues.has('g'), mode !== 'ordinary', mode);
    }
});

test('Повторная загрузка после очистки кеша, один запрос на два вызова', async () => {
    let count = 0;
    const files = new Set();
    const p = player({
        fs: { existsSync: name => files.has(name) },
        downloadTrack: async () => {
            const name = `track-${++count}`;
            files.add(name);
            return name;
        },
    });
    const t = {};
    const q = { tracks: [t], history: [] };
    const first = p.ensureLoaded(t);
    p.rememberTrack(q);
    assert.equal(q.history[0]._load, undefined);
    assert.equal(first, p.ensureLoaded(t));
    await first;
    p.rememberTrack(q);
    assert.equal(await p.ensureLoaded(q.history[0]), 'track-1');
    files.clear();
    assert.equal(await p.ensureLoaded(q.history[0]), 'track-2');
});

test('Отмена старой загрузки не сбрасывает новую', async () => {
    const pending = [];
    const p = player({ downloadTrack: () => new Promise(resolve => pending.push(resolve)) });
    const t = {};
    const first = p.ensureLoaded(t);
    p.forgetFile(t);
    const second = p.ensureLoaded(t);
    pending[0]('old');
    await first;
    assert.equal(t._load, second);
    pending[1]('new');
    await second;
    assert.equal(t._file, 'new');
});
