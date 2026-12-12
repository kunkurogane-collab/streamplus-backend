/**
 * Helper: Format angka view ke format ringkas Indonesia (rb / jt / M)
 */
function formatViews(count) {
  if (typeof count !== 'number' || isNaN(count)) return null;
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1).replace('.0', '')} M x ditonton`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace('.0', '')} jt x ditonton`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace('.0', '')} rb x ditonton`;
  return `${count} x ditonton`;
}

/**
 * Helper: Format timestamp atau upload_date (YYYYMMDD) menjadi waktu relatif
 */
function formatUploadedAgo(item) {
  let uploadMs = null;
  const ts = item.timestamp || item.release_timestamp;
  if (typeof ts === 'number' && ts > 0) {
    uploadMs = ts * 1000;
  } else if (typeof item.upload_date === 'string' && /^\d{8}$/.test(item.upload_date)) {
    const y = Number(item.upload_date.slice(0, 4));
    const m = Number(item.upload_date.slice(4, 6)) - 1;
    const d = Number(item.upload_date.slice(6, 8));
    uploadMs = Date.UTC(y, m, d);
  }
  if (!uploadMs) return null;

  const diffSec = Math.max(1, Math.floor((Date.now() - uploadMs) / 1000));
  const minute = 60;
  const hour = 3600;
  const day = 86400;
  const week = day * 7;
  const month = day * 30;
  const year = day * 365;

  if (diffSec < hour) return `${Math.max(1, Math.floor(diffSec / minute))} menit lalu`;
  if (diffSec < day) return `${Math.floor(diffSec / hour)} jam lalu`;
  if (diffSec < week) return `${Math.floor(diffSec / day)} hari lalu`;
  if (diffSec < month) return `${Math.floor(diffSec / week)} minggu lalu`;
  if (diffSec < year) return `${Math.floor(diffSec / month)} bulan lalu`;
  return `${Math.floor(diffSec / year)} tahun lalu`;
}

/**
 * GET /api/search?q=<kata_kunci>
 * Mencari lagu/video di YouTube menggunakan ytsearch15
 */
app.get('/api/search', async (req, res) => {
  const query = (req.query.q || '').trim();
  if (!query) {
    return res.status(400).json({ error: 'Parameter query (q) wajib diisi.' });
  }

  try {
    const stdout = await runYtDlp([
      `ytsearch15:${query}`,
      '--dump-json',
      '--flat-playlist',
      '--no-warnings'
    ]);

    const tracks = stdout
      .split('\n')
      .filter(Boolean)
      .map(line => {
        try {
          const item = JSON.parse(line);
          if (!item.id) return null;
          return {
            id: item.id,
            title: item.title || 'Untitled',
            artist: item.uploader || item.channel || 'YouTube',
            duration: item.duration || 0,
            views: formatViews(item.view_count),
            uploadedAgo: formatUploadedAgo(item),
            artwork:
              (item.thumbnails && item.thumbnails.length > 0
                ? item.thumbnails[item.thumbnails.length - 1].url
                : `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`)
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    res.json({ results: tracks });
  } catch (err) {
    console.error('[Search Error]:', err.message);
    res.status(500).json({ error: 'Gagal mencari lagu via yt-dlp.', detail: err.message });
  }
});

/**
 * GET /api/proxy?id=<VIDEO_ID>
 * Mengalirkan audio penuh ke browser pengguna dengan dukungan HTTP Range (seek)
 */
app.get('/api/proxy', async (req, res) => {
  const videoId = (req.query.id || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return res.status(400).json({ error: 'ID Video YouTube tidak valid.' });
  }

  try {
    const info = await getAudioStreamInfo(videoId);
    const targetUrl = new URL(info.streamUrl);
    const client = targetUrl.protocol === 'https:' ? https : http;

    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    };
    if (req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const proxyReq = client.get(targetUrl, { headers }, (proxyRes) => {
      // Jika URL cache kedaluwarsa (403/410), hapus cache & coba ulang sekali
      if (proxyRes.statusCode === 403 || proxyRes.statusCode === 410) {
        streamCache.delete(videoId);
        return res.status(502).json({ error: 'Stream kedaluwarsa, silakan putar ulang.' });
      }

      const responseHeaders = {
        'Content-Type': proxyRes.headers['content-type'] || info.mimeType,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      };
      if (proxyRes.headers['content-length']) {
        responseHeaders['Content-Length'] = proxyRes.headers['content-length'];
      }
      if (proxyRes.headers['content-range']) {
        responseHeaders['Content-Range'] = proxyRes.headers['content-range'];
      }

      res.writeHead(proxyRes.statusCode || 200, responseHeaders);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      console.error('[Proxy Stream Error]:', err.message);
      if (!res.headersSent) res.status(500).end();
    });

    req.on('close', () => {
      proxyReq.destroy();
    });
  } catch (err) {
    console.error('[Stream Extract Error]:', err.message);
    res.status(500).json({ error: 'Gagal mengekstrak stream audio.', detail: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`StreamPlus Backend berjalan di http://localhost:${PORT}`);
});
