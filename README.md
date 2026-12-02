# QuickShare

## Run locally

From the QuickShare folder, start the Node.js server:

```sh
node server.mjs
```

Open http://127.0.0.1:3000 twice. The frontend uses HTML, CSS, and plain JavaScript and runs without npm.

## Send a file

1. In the first tab, choose up to 100 files (50 MiB total) and select **Create pairing code**.
2. In the second tab, select **Receive**, enter the six-digit code, and select **Join with code**.
3. Keep both tabs open. When the transfer reaches **100%**, click the filenames in **Download received files** in the second tab.

The local server stores pairing codes in memory for 15 minutes. The browsers exchange WebRTC offers and answers through HTTP polling and send file bytes directly through a WebRTC DataChannel. The sender reaches 100% after the receiver confirms that it has all the files.

This version is configured for two browser tabs on the same computer. The static Vercel site can show the interface. Pairing and transfers require the local Node.js server.

- `index.html` contains the Send and Receive forms and transfer status panel.
- `src/styles.css` controls the layout and themes.
- `src/app.js` handles file selection and screen updates.
- `src/transfer.js` connects the peers, sends and receives chunks, and updates transfer progress.
- `server.mjs` serves the page and manages pairing and signaling.
