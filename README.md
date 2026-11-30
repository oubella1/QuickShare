# QuickShare

## Run locally

From the QuickShare folder, start the Node.js server:

```sh
node server.mjs
```

Open http://127.0.0.1:3000 twice. The frontend uses HTML, CSS, and plain JavaScript and runs without npm.

## Test pairing

1. In the first tab, choose a file and select **Create pairing code**. The status shows **Waiting for receiver**.
2. In the second tab, select **Receive**, enter the six-digit code, and select **Join with code**.
3. Check that both tabs show **Paired**. Transfer progress stays at **0%** because file transfer is still a TODO.

The server stores sessions in memory and sends the sender a WebSocket notification when the receiver joins. Restarting the server clears the codes.

- `index.html` contains the Send and Receive forms and transfer status panel.
- `src/styles.css` controls the layout and themes.
- `src/app.js` handles file selection and screen updates.
- `src/transfer.js` connects the interface to the pairing endpoints and contains the WebRTC and transfer TODOs.
- `server.mjs` serves the page and manages pairing sessions.
