// Copyright (c) Meta Platforms, Inc. and affiliates.

// Scratch evidence server. Never merged.
// Serves the built Storybooks under one root folder and appends the body of
// each POST /log to a JSON Lines file, one line per request.
//   node server.mjs <root> <port> <log.jsonl>

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [root, portText, logPath] = process.argv.slice(2);
if (!root || !portText || !logPath) {
  console.error('usage: node server.mjs <root> <port> <log.jsonl>');
  process.exit(2);
}
const base = path.resolve(root);
const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

http
  .createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'POST' && url.pathname === '/log') {
      const chunks = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const line = Buffer.concat(chunks).toString('utf8').replace(/\s+$/, '');
        fs.appendFileSync(logPath, `${line}\n`);
        response.writeHead(204).end();
      });
      return;
    }
    let file;
    try {
      file = path.resolve(base, `.${decodeURIComponent(url.pathname)}`);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (file !== base && !file.startsWith(base + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    fs.readFile(file, (error, data) => {
      if (error) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, {'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'});
      response.end(data);
    });
  })
  .listen(Number(portText), '127.0.0.1', () => {
    console.log(`serving ${base} on 127.0.0.1:${portText}; log ${logPath}`);
  });
