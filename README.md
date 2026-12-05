# RETROVERSE ONLINE — first deployable release

A private account-based game-file vault. It supports account creation/login, private ROM uploads, library search/favorites, per-game `.sav` upload, and downloads. ROMs and saves are stored in private object storage; Neon stores account and library metadata.

## Important scope note

This release is the working website/account/storage foundation. It does **not** yet emulate or play games. Emulator integration is a later phase. 3DS and GameCube browser playback have substantial technical/hardware limitations; do not assume every system can run in a browser.

Only upload game backups and save files you have the legal right to use. No ROMs are bundled or supplied.

## Architecture

- GitHub: source-code repository.
- Render: runs the Node.js web server.
- Neon: PostgreSQL database for accounts and game metadata.
- Cloudflare R2 (S3-compatible private bucket): stores ROM and `.sav` file bytes.
- Browser: uploads directly to private storage using short-lived signed URLs.

Neon is a database service, not a background server runner. Render runs the web server. The ROM and save objects use the same per-game folder prefix:
`users/<user-id>/roms/<game-id>/rom/<rom-file>` and
`users/<user-id>/roms/<game-id>/saves/<save-file>.sav`.

## 1. Create the Neon database

1. Create a Neon project at https://neon.tech/.
2. Open its SQL Editor and run the SQL in `schema.sql` (the server also creates these tables on startup).
3. Copy the pooled connection string from Neon. Keep it private.

## 2. Create private object storage

This project uses Cloudflare R2 for large files; Render's local disk is not a permanent file vault.

1. Create an R2 bucket named `retroverse-private` (or choose another name).
2. Keep the bucket private. Do not enable public access.
3. Create an R2 API token with read/write access to this bucket.
4. Copy the account endpoint, access key ID, and secret access key.
5. In the bucket's CORS settings, add the deployed Render website origin and allow `PUT`, `GET`, and `HEAD`; allow request header `Content-Type`; expose `ETag`. For local testing, also add `http://localhost:3000`.
6. Never put R2 credentials in browser code or commit them to GitHub.

## 3. Publish to GitHub

1. Create a new private GitHub repository named `retroverse-online`.
2. Upload all files and folders from this project, including `public/`, `server.js`, `package.json`, `render.yaml`, and `schema.sql`.
3. Do not upload your real `.env` file or secrets. `.env.example` is safe as a template.

## 4. Deploy on Render

1. In Render, choose **New → Web Service**, connect the GitHub repository.
2. Render should detect `render.yaml`. Use `npm install` as build command and `npm start` as start command.
3. Add the environment variables from `.env.example` in Render's Environment page:
   - `DATABASE_URL`: Neon connection string
   - `JWT_SECRET`: a unique random secret of at least 32 characters
   - `S3_ENDPOINT`: `https://<account-id>.r2.cloudflarestorage.com`
   - `S3_BUCKET`: your private bucket name
   - `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`: R2 credentials
   - `NODE_ENV=production`
4. Deploy. Visit `https://your-service.onrender.com/api/health`; it should return `{"ok":true,...}`.
5. Open the main URL and create an account.

## 5. Save-file workflow

1. Add a game and upload its ROM backup.
2. Open the game's **Manage** panel.
3. Upload the matching `.sav` file from your emulator.
4. Later, choose **Download Save** to retrieve that backup and import it into your emulator.
5. Upload a newer `.sav` after playing to update the cloud backup.

The site does not automatically intercept emulator saves yet. You must upload the `.sav` after playing. The save object is placed under the same per-game storage folder as its ROM, in a `saves/` subfolder, so it stays grouped with that game.

## File size and persistence

Default maximum ROM size is 512 MB; `.sav` maximum is 16 MB. Adjust `MAX_ROM_MB` on Render if needed. Keep the R2 bucket private and retain billing/storage limits appropriate for your use. Render's web service disk is not used for permanent user files.

## Security notes

- Passwords are hashed with bcrypt.
- Login uses an HTTP-only, secure production cookie.
- Upload/download links are short-lived and scoped to the user's private object key.
- Do not share account credentials or API keys.
- This is an early MVP. Before opening public registration widely, add email verification, password reset, abuse reporting, stronger upload scanning, quotas, and billing/usage monitoring.
