/*
 * Local development server. On Vercel, api/index.js runs as a serverless
 * function and public/ is served as static assets; this file just wires
 * the same app up for `npm start` on your own machine.
 */
const path = require('path');
const express = require('express');
const app = require('./api/index');
const { usingPostgres } = require('./lib/storage');

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => {
  console.log(`Finance Tracker running at http://localhost:${PORT}`);
  console.log(`Storage: ${usingPostgres ? 'Postgres' : 'local file (./data/data.json)'}`);
});
