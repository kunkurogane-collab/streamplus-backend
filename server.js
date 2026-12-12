const express = require('express');
const cors = require('cors');
const { execFile } = require('child_process');
const https = require('https');
const http = require('http');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

const streamCache = new Map();
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    execFile('yt-dlp', args, { maxBuffer: 1024 * 1024 * 10, timeout: 30000 }, (error, stdout, stderr) => {
      if (error) {
        return reject(new Error(stderr || error.message));
      }
      resolve(stdout.trim());
    });
  });
}

async function getAudioStreamInfo(videoId) {
  const cached = streamCache.get(videoId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const rawJson = await runYtDlp([
    videoUrl,
    '-f', 'bestaudio[ext=m4a]/bestaudio',
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings'
  ]);

  const info = JSON.parse(rawJson);
  const streamData = {
    id: videoId,
    title: info.title || 'Unknown Title',
    artist: info.uploader || info.channel || 'YouTube Audio',
    duration: info.duration || 0,
    thumbnail: info.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    streamUrl: info.url,
    mimeType: info.ext === 'm4a' ? 'audio/mp4' : 'audio/webm'
  };

  streamCache.set(videoId, {
    data: streamData,
    expiresAt: Date.now() + CACHE_TTL_MS
  });

  return streamData;
}

app.get('/', (req, res) => {
  res.json({
    status: 'online',
    service: 'StreamPlus Web Backend API',
    endpoints: ['/api/search?q=judul+lagu', '/api/proxy?id=VIDEO_ID']
  });
});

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
