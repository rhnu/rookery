# Rookery

Rookery is a single-user web inbox for your own domain. Cloudflare Email Routing delivers incoming messages to an Email Worker, which streams them to Rookery over HTTPS. One server process stores the original mail in SQLite and serves the inbox on desktop and mobile browsers.

All aliases share one inbox. Filter by the actual delivery address, including blind copies, or by unread status. Search the sender, subject and body, download attachments, star messages, create folders, and restore messages from Trash.

Rookery uses the first Chinese or English language in your browser preferences and defaults to English if neither is listed. Choose **简体中文** or **English** on the sign-in screen or in **Settings**. The choice is saved in this browser and also applies to the offline page. Messages and custom folder names keep their original text.

Press `/` to focus search, `J` or `K` to move through the message list, and `Enter` to open the focused message. Open the command palette with `Ctrl+K` on Windows or Linux and `Cmd+K` on macOS.

Open the inbox over HTTPS to install it as a standalone app. On iPhone, use Safari's **Share → Add to Home Screen** and enable **Open as Web App** if prompted. In Chrome or Edge, use the install option in the browser menu. Opening the app offline shows a retry page. Reading mail and downloading attachments require a connection.

## Reading HTML mail

The reader displays the message's own styles, tables and embedded images in a sandbox. Use **Plain text** to switch to the text view. Scripts, forms and embedded pages stay disabled.

Remote content is blocked by default. **External resources** lists the image, stylesheet and font addresses declared in the message, including its CSS. Opening the list sends no requests to those addresses. It excludes ordinary links and resources referenced only by a remote stylesheet.

- Choose **Load remote content** to allow HTTPS images, stylesheets and fonts until you leave that message. HTTP resources stay blocked.
- Open **Settings** at the bottom of the sidebar or mobile folder menu to change **Automatically load remote content** for the whole mailbox. Other devices pick up changes when you return to the app or open a message.

When allowed, the browser contacts remote servers directly. This can reveal your IP address and tell the sender when you open the message.

## Deploy with Docker Compose

The [Compose configuration](compose.yaml) uses `ghcr.io/rhnu/rookery`. To deploy on a Linux x86-64 host, copy `compose.yaml` and [.env.example](.env.example) into the same directory.

1. Copy `.env.example` to `.env` and restrict its permissions to the operator. Set `ROOKERY_ORIGIN` to the public address you open in a browser, such as `https://inbox.example.com`. Set `ROOKERY_PASSWORD` to the owner's login password and `ROOKERY_INGEST_TOKEN` to a separate random secret, for example the output of `openssl rand -hex 32`. Use single quotes around Compose environment values containing a literal dollar sign.
2. Set `ROOKERY_IMAGE_TAG` to a published release tag, or use `latest` for the current main build. Private packages require a GHCR login with read access.
3. Start the server.

```sh
docker compose pull
docker compose up -d
```

The server listens on host loopback port 8080. Point an HTTPS reverse proxy at `127.0.0.1:8080` and use a hostname such as `inbox.example.com`. Allow request bodies of at least 25 MiB on `/api/deliveries`. The browser and Worker both reach this hostname. In the browser, visit the root URL and sign in with the owner's password.

Login, logout and mailbox changes require a browser `Origin` matching the configured scheme, hostname and port. The reverse proxy should pass this header through. The Worker authenticates independently with its bearer token and can deliver to a different hostname.

Compose mounts a named volume at `/data`. Keep the volume when replacing the container. Before upgrading an existing deployment, update its `compose.yaml`, set `ROOKERY_ORIGIN` in `.env`, and take a [database backup](#back-up-and-restore). To update a pinned deployment, change the image tag before running the two commands above.

At startup, Rookery [prepares the database](src/database.rs) before accepting mail or serving the inbox. New mailboxes use the [current schema](src/database/schema.sql) directly. Existing mailboxes [upgrade one version at a time](src/database/migrations.rs). If a database operation fails, startup stops. The next start resumes from the last committed version.

The upgrade to v3 rebuilds older HTML messages from their original MIME. Allow extra time for the first start if the mailbox contains many HTML messages. If the source is missing, cannot be parsed or has no HTML body, Rookery keeps the existing simplified HTML, logs a warning with the message ID and continues the upgrade.

The reverse proxy should preserve the browser's `Sec-Fetch-Dest` and `Sec-Fetch-Site` headers and the server's per-response `Content-Security-Policy`. The reader only permits remote content for same-origin iframe requests.

## Connect Cloudflare Email Routing

Enable Email Routing in Cloudflare for the receiving domain and configure its required MX and DNS records. The Worker can deliver to a different HTTPS hostname than the receiving email domain. [Cloudflare setup guide](https://developers.cloudflare.com/email-service/get-started/route-emails/)

Use the [Worker files](worker/) from the same revision as the server. From the `worker` directory, create a local `.dev.vars` file with these values. Keep it out of version control.

```dotenv
ROOKERY_INGEST_URL=https://inbox.example.com/api/deliveries
ROOKERY_INGEST_TOKEN=replace-with-the-token-used-by-the-server
```

Authenticate with the Cloudflare account that owns the receiving domain and deploy the Worker with both secrets.

```sh
npx wrangler@4 login
npx wrangler@4 deploy --secrets-file .dev.vars
```

In **Email Routing → Routing rules**, first point a single named address at the `rookery-email` Worker. Send a message and open it in the inbox. Then set the domain's catch-all action to **Send to a Worker** and select the same Worker. Explicit routing rules take precedence over catch-all. [Cloudflare routing rules](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/)

### Delivery behavior

The Worker sends the raw MIME message and SMTP envelope addresses using its own bearer credential. Rookery returns HTTP 201 after SQLite commits the envelope, original message and pending parsing state. A background task in the same process decodes the message and resumes pending work after a restart.

If the server is offline or cannot acknowledge durable receipt, the Worker raises an error. Cloudflare returns a temporary SMTP failure and the sending mail server chooses its retry schedule. A lost acknowledgment can result in duplicate mail. Message-ID is supplied by the sender and can be missing or reused. Rookery preserves distinct deliveries. [Cloudflare error and redelivery handling](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#error-handling)

## New mail notifications

Rookery can send new mail notifications to an iPhone through [Bark](https://github.com/Finb/Bark). Install Bark, allow notifications, and copy the device key from the example push address displayed in the app. For an address like `https://api.day.app/YOUR_KEY/example`, the key is `YOUR_KEY`. Add these settings to your Compose `.env` and run `docker compose up -d` to apply them.

```dotenv
ROOKERY_NOTIFICATION_BACKEND=bark
ROOKERY_BARK_DEVICE_KEY=your-device-key
```

Each alert shows the subject, sender and actual delivery address, including aliases and blind copies. Tapping it opens the message in the web inbox and prompts for the inbox password if needed. Rookery uses `ROOKERY_ORIGIN` for the message link and notification icon. The icon requires iOS 15 or later and must be reachable from the phone. The Bark service receives the displayed fields. Enable the optional plain-text excerpt only if you want it sent with the alert. [Bark notification options](https://github.com/Finb/Bark/blob/master/docs/en-us/params.md)

| Variable | Default | Purpose |
| --- | --- | --- |
| `ROOKERY_NOTIFICATION_BACKEND` | `disabled` | Set to `bark` to enable delivery. |
| `ROOKERY_NOTIFICATION_PREVIEW` | `false` | Include a short plain-text excerpt. This must be enabled both when the mail arrives and when the alert is sent. |
| `ROOKERY_BARK_DEVICE_KEY` | Required for Bark | Device key registered with the selected Bark server. |
| `ROOKERY_BARK_SERVER_URL` | `https://api.day.app` | Base URL of the Bark server. A self-hosted instance can include a path prefix. Use HTTPS for public connections, or HTTP on a trusted private network. |
| `ROOKERY_BARK_GROUP` | `Rookery` | Group name in Notification Center and Bark. |
| `ROOKERY_BARK_SOUND` | Bark default | Optional Bark sound name, such as `minuet`. |
| `ROOKERY_BARK_LEVEL` | Bark default | Optional interruption level. Choose `active`, `passive` or `timeSensitive`. |

SQLite queues an alert with each new delivery while notifications are enabled. The [notification dispatcher](src/notification.rs) sends it once MIME processing finishes. If parsing fails, the alert uses the SMTP envelope. Disabling the backend pauses queued alerts. Enabling it resumes those alerts and covers new deliveries from that point onward.

Rookery acknowledges durable mail storage independently of Bark. A transient push failure can trigger up to five attempts in total, with longer waits between attempts. Rookery honors a provider's longer retry interval up to one day and ends the alert if the provider requests a longer delay. The queue survives a restart, and each retry uses the same Bark notification ID. Device or configuration errors from the provider are logged with the message ID. Mail remains available in the inbox if an alert cannot be sent.

## Server configuration

| Variable | Default when running the binary | Purpose |
| --- | --- | --- |
| `ROOKERY_PASSWORD` | Required | Password for the single inbox owner |
| `ROOKERY_INGEST_TOKEN` | Required | Printable ASCII bearer secret shared with the Worker |
| `ROOKERY_DB` | `data/rookery.sqlite3` | Database path. The container sets this to `/data/rookery.sqlite3`. |
| `ROOKERY_BIND` | `127.0.0.1:8080` | Listener address. The container binds to all interfaces inside its network namespace. |
| `ROOKERY_ORIGIN` | Required | Public HTTPS origin of the inbox. Use a loopback HTTP origin for local development. HTTPS enables secure session cookies. |
| `RUST_LOG` | `info` | Log filter, for example `rookery=debug,info` |
| `ROOKERY_LOG_REQUESTS` | `true` | Include request details such as search terms and delivery envelope addresses in debug logs. Credentials stay out of logs. |

`ROOKERY_PORT` controls the host port in Compose. Browser sessions expire after seven days and end when the server restarts. Signing out revokes that browser's session.

## Back up and restore

The database holds original MIME messages, decoded attachments, folders and message state. For a consistent cold backup, stop the server and archive the entire data volume, including any SQLite journal files. Run these commands from the Compose directory with a POSIX shell. Choose a new backup filename for each run.

```sh
umask 077
backup="rookery-$(date -u +%Y%m%dT%H%M%SZ).tar"
docker compose stop rookery
docker compose run --rm --no-deps -T --entrypoint tar rookery -C /data -cf - . > "$backup"
docker compose start rookery
```

Keep the archive, Compose environment and Worker secrets in protected storage. To restore, choose a fresh Compose project name so that it creates a new, empty volume. Use the same image tag as the backup and another loopback port while the original service is running.

```sh
docker compose -p rookery-restored run --rm --no-deps -T --entrypoint tar rookery -C /data -xf - < "$backup"
ROOKERY_NOTIFICATION_BACKEND=disabled ROOKERY_PORT=8081 docker compose -p rookery-restored up -d
```

Point the HTTPS reverse proxy to the restored instance when ready. Reapply its notification configuration when switching over so only the active instance sends queued alerts.

## Build and release

Use Node.js 24 or newer, the latest stable Rust toolchain, and a native C compiler for bundled SQLite. Linux builds also require pkg-config and the OpenSSL development headers for outbound HTTPS. From the repository root, build the React frontend before compiling the server.

```sh
npm --prefix web ci --include=dev
npm --prefix web run build
cargo build --locked --release
```

The Rust binary embeds the generated `web/dist` directory. The Dockerfile runs both builds and packages the single server binary.

For local development over HTTP, set `ROOKERY_PASSWORD` and `ROOKERY_INGEST_TOKEN` and start the Rust server in a POSIX shell.

```sh
ROOKERY_ORIGIN=http://localhost:5173 cargo run --locked
```

In a second terminal, run `npm --prefix web run dev` and open `http://localhost:5173`. Vite proxies `/api` to the Rust server at `http://127.0.0.1:8080`. To use the embedded frontend, start the server with `ROOKERY_ORIGIN=http://127.0.0.1:8080` and open that address.

The [image workflow](.github/workflows/image.yml) builds the container on pull requests. Pushes to `main` publish `latest` and pushes of `v*` tags publish the matching tag to GHCR. The workflow uses the repository's `GITHUB_TOKEN` with package write access. Set package visibility to public if deployments should pull without registry credentials. [GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

The [delivery Worker](worker/index.mjs) passes mail to the [HTTP service](src/api.rs). The [SQLite store](src/store.rs) commits incoming messages, the [processor](src/store/processing.rs) extracts [MIME content](src/mime.rs), and the [web interface](web/) reads and organizes the stored mail.
