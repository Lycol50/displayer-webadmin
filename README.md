# Displayer Control Room

A self-hosted admin interface for managing one or more [litrik/displayer](https://github.com/litrik/displayer)
digital signage devices from a single dashboard.

In addition to device control, the dashboard now includes a small content library:

- **Edit display files** directly in a JSON editor with validation and formatting.
- **Import existing display JSON** into the library.
- **Publish saved displays** directly to a selected Displayer device.
- **Host images** from the dashboard and get stable HTTP URLs for use in display JSON.
- Keep all display files and hosted media on disk under `data/`.

The editor follows Displayer's JSON display-file model. Displayer supports text, images,
clock, weather, random content, and multiple regions; the upstream project currently
describes the display-file structure through its sample files rather than a full formal
schema. See the [Displayer repository](https://github.com/litrik/displayer) and its
sample display files for examples.

## Requirements

- Node.js 18+ (uses the built-in `fetch`, `FormData`, and `Blob` APIs)

## Setup

```bash
npm install
npm start
```

By default the dashboard runs at **http://localhost:4590**.

Set a custom port with `PORT=8080 npm start`.

### Hosted images and display URLs

The admin server exposes hosted images at:

```text
/media/images/<generated-file-name>
```

and saved display files at:

```text
/display-files/<file-name>.json
```

These URLs are intentionally public so a Displayer device can fetch them without knowing
the dashboard's admin credentials.

For a LAN deployment, set `PUBLIC_BASE_URL` to the address that your screens can reach:

```bash
PUBLIC_BASE_URL=http://192.168.1.10:4590 npm start
```

For example, if the dashboard is reachable by screens at `http://192.168.1.10:4590`,
an uploaded image might receive a URL such as:

```text
http://192.168.1.10:4590/media/images/2f7c....png
```

If `PUBLIC_BASE_URL` is not set, URLs are derived from the incoming HTTP request. This
works when the browser's hostname is also reachable by the displays, but an explicit
`PUBLIC_BASE_URL` is recommended when using reverse proxies, DNS, or multiple network
interfaces.

> **Important:** `localhost`/`127.0.0.1` is only reachable from the same machine. Do not
> use it as `PUBLIC_BASE_URL` if the displays are on another computer or Android device.

### Securing it

The dashboard has no login by default. If you expose it beyond your trusted network,
put it behind a reverse proxy/authentication layer or enable the built-in HTTP Basic Auth:

```bash
ADMIN_USER=admin ADMIN_PASS=change-me PORT=4590 PUBLIC_BASE_URL=http://192.168.1.10:4590 npm start
```

The admin API and UI are protected by Basic Auth when enabled. Hosted images and saved
display files remain public by design so Displayer clients can fetch them. If you need
private media/content, put the entire service behind a network/VPN boundary or add an
appropriate authenticated media gateway.

## Using the content editor

1. Open **+ New display** to create a JSON display file, or **Import JSON** to add an
   existing file.
2. Edit the JSON and use **Format JSON** to validate and pretty-print it.
3. Save it to the server's `data/displays/` directory.
4. Use **Send** on the display file to push it directly to a screen. This sends the file
   through the admin server and does not require the screen to reach the dashboard.
5. Use **Copy URL** when you specifically want the screen to load the hosted JSON over HTTP.

### Hosting images

1. Click **+ Host image** and select a JPEG, PNG, GIF, or WebP image.
2. The image is stored under `data/images/` and receives a generated filename.
3. Click **Copy URL** to put the public URL on the clipboard.
4. While a display editor is open, **Insert URL** inserts the URL at the current cursor
   position. Put that URL in an image item's `url` property.

Example:

```json
{
  "center": {
    "items": [
      {
        "type": "image",
        "url": "http://192.168.1.10:4590/media/images/example.png"
      }
    ]
  }
}
```

The image upload limit is 20 MB. Only JPEG, PNG, GIF, and WebP are accepted.

## Device management

1. Start the admin server on each Displayer device first. The upstream Displayer project
   documents the Android and desktop startup commands.
2. Open the dashboard and click **+ Add screen**. Enter a friendly name, device host/IP,
   admin port, and secret.
3. Each screen card provides:
   - **Send saved display** — push a display from the dashboard library directly to the device
   - **Load remote display file** — make the device fetch a URL
   - **Upload local display file** — upload a JSON file directly
   - **Set OpenWeather API key**
   - **Check status**
   - **Stop admin server**

Device records are stored in `data/devices.json`. It contains admin secrets in plain text,
so keep the file private and back it up carefully.

## Project layout

```text
displayer-admin/
├── server.js
├── data/
│   ├── devices.json
│   ├── displays/       # saved/editable display JSON
│   └── images/         # hosted image assets
└── public/
    ├── index.html
    ├── style.css
    └── app.js
```

## Notes

- The upstream Displayer admin server does not send CORS headers, so device commands continue
  to be proxied by this backend.
- "Check status" pings a device by calling its admin endpoint with an intentionally incomplete
  command; any HTTP response is treated as reachable.
- File uploads are capped at 20 MB.
- Display files and hosted images are stored on the local filesystem, so back up `data/`.
- Public display/media URLs intentionally bypass the dashboard's Basic Auth because the
  Displayer clients need to fetch them without browser credentials.
