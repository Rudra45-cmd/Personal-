# PIXORA

PIXORA is a public community photo gallery with an optional private account area and a Node.js server. Visitors can browse and upload without signing in. All active photos, including photos uploaded by signed-in users, are visible to everyone and their original files can be downloaded.

## Run locally

Requires Node.js 20.19+ or 22.12+.

```sh
npm install
npm run dev
```

Open the Vite URL printed in the terminal (usually `http://localhost:5173`). The API runs on port `3001` and is proxied by Vite. Create an account to start using the library.

```sh
npm run build
npm start
```

The production server and built frontend are available on port `3001`.

## Deploy to Render

The `render.yaml` Blueprint configures two services: a static Vite site (`pixora-web`) and a Node API (`pixora-api`) with a 10 GB persistent disk mounted at `/var/data`. In Render, choose **New → Blueprint**, connect this repository, and apply the Blueprint. The static site has no compute plan; the API Starter plan and persistent disk are paid resources.

Set the environment URLs to the actual service URLs assigned by Render:

- `VITE_API_URL` on `pixora-web`: the API URL, for example `https://pixora-api.onrender.com`.
- `FRONTEND_URL` on `pixora-api`: the static site URL, for example `https://pixora-web.onrender.com`.

Save and redeploy after setting these values. The static app uses `VITE_API_URL` at build time; the API uses `FRONTEND_URL` to allow credentialed browser requests and to send password-reset links to the frontend.

The local `data/` directory is intentionally excluded from Git. To migrate it, set a unique `PIXORA_MIGRATION_TOKEN` in Render's environment settings, stop the local server, and run the transfer script from this workspace over HTTPS:

```sh
read -s -p "Migration token: " PIXORA_MIGRATION_TOKEN; echo
export PIXORA_MIGRATION_TOKEN
node scripts/migrate-data.mjs https://your-service.onrender.com
unset PIXORA_MIGRATION_TOKEN
```

Use the same high-entropy token in Render and in your local shell. The endpoint refuses to overwrite an existing hosted library and disables the token after a successful import; remove the token from Render's settings afterward. This transfers account records and original photos directly to your host. Never add photos, account records, tokens, or password hashes to the public repository. Set `APP_URL` to the final HTTPS URL if password reset or share links need a custom domain.

## Storage and configuration

- Photo originals and the application data file live under `data/` by default. Set `PIXORA_DATA_DIR` to a mounted persistent volume before starting the server.
- Metadata uses an atomic, serialized JSON store intended for a single server instance. Back up the data volume regularly; multi-instance deployments should replace it with a shared database and object storage.
- Uploads are limited to 30 files per request and 50 MB per file. Supported formats are JPEG, PNG, WEBP, and HEIC/HEIF.
- Each account has a 5 GB storage allowance. Deleted photos continue to count against the allowance until permanently removed or their 30-day trash period expires.
- The public gallery has a shared 5 GB storage allowance. Anonymous uploads allow up to 10 photos per request, 50 MB each, and 10 upload requests per IP address per 15 minutes. Anonymous gallery photos do not expose uploader account details.
- Password reset email requires the SMTP settings shown in `.env.example`. Without SMTP configured, the reset endpoint reports that email delivery is unavailable.
- Set `APP_URL` to the public HTTPS origin when deploying behind a TLS-terminating proxy. Render's `RENDER_EXTERNAL_URL` is used automatically when `APP_URL` is unset.

The server stores password hashes with scrypt and uses an HTTP-only SameSite session cookie for account features. Public gallery images are intentionally accessible without authentication. Do not upload sensitive or private images. Account profile, albums, and settings remain available after sign-in. Use HTTPS, restrict filesystem access to the data volume, and back up that volume as part of deployment operations.
