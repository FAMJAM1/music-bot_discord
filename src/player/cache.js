const fs = require('fs');
const { downloadTrack } = require('../sources/download');

// Предзагрузка и воспроизведение одного трека используют общий запрос
function ensureLoaded(track) {
    if (track.isTempFile && track.url && fs.existsSync(track.url)) return Promise.resolve(track.url);
    if (track._file && fs.existsSync(track._file)) return Promise.resolve(track._file);
    if (!track._load) {
        const ac = new AbortController();
        track._abort = ac;
        // Сверяем контроллер, чтобы завершение отменённого запроса не сбросило новую загрузку
        track._load = downloadTrack(track, ac.signal)
            .then((file) => {
                if (track._abort === ac) track._file = file;
                return file;
            })
            .finally(() => {
                if (track._abort === ac) {
                    // При следующем запуске трека заново чекаем файл на диске: кеш могли почистить
                    track._load = null;
                    track._abort = null;
                }
            });
    }
    return track._load;
}

function forgetFile(track) {
    try { track._abort?.abort(); } catch {}
    track._load = null;
    track._abort = null;
    track._file = null;
}

module.exports = { forgetFile, ensureLoaded };
