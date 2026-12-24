# QuickShare Test fase

## Run on one computer

From the QuickShare folder, start the Node.js server:

```sh
node server.mjs
```

Open http://127.0.0.1:3000 in two browser tabs. QuickShare runs with Node.js 22 or newer and needs no npm install.

## Run on two devices on the same network

1. Start the server with `node server.mjs --lan` on your computer.
2. Connect both devices to the same trusted Wi-Fi or local network.
3. Open one of the printed **Same-network URL** addresses on the sender. The receiver can scan the pairing QR or open that same address and enter the code.

For a phone to open the QR link, create it from the **Same-network URL**. A QR generated at `127.0.0.1` points back to the device that opens it. Keep the Node server running until the transfer finishes.

## Send a file

1. On the sender, choose up to 100 files (50 MiB total), paste files or a screenshot from your clipboard, or select **Browse folder** to package a folder as a ZIP. Then select **Create pairing code**.
2. On the receiver, open the pairing QR or shared link, or select **Receive** and type the six-digit code. Select **Join with code**.
3. Confirm that your intended receiver is ready, then select **Send files now** on the sender.
4. Keep both pages open. When the transfer reaches **100%**, select the filenames on the receiver or choose **Download all as ZIP** for multiple files. Either side can cancel a pending transfer.

Folder archives preserve the paths of selected files. Empty folders are omitted, and the ZIP counts toward the transfer limit.

The server stores pairing and signaling data in memory for up to 15 minutes. It never handles the file bytes. Browsers send the bytes directly through a WebRTC DataChannel. The sender reaches 100% after the receiver confirms that it has all the files.

The Vercel build publishes a static preview. To build those same files locally, run `node scripts/build-preview.mjs`. Working pairing and transfers use the Node.js server on your computer or local network. Internet transfers require a hosted signaling service and may need a TURN relay.

- `index.html` contains the Send and Receive forms and transfer status panel.
- `src/styles.css` controls the layout and themes.
- `src/app.js` handles file selection and screen updates.
- `src/transfer.js` connects the peers, sends and receives chunks, and updates transfer progress.
- `server.mjs` serves the page and manages pairing and signaling.
