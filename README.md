# SyncReader

A book reader for Windows and Android that remembers your page across devices, with a small server you host yourself. Add a book on one device and it appears on the others, open at the place you stopped.

![Turning pages on the PC moves the phone, and the other way round](docs/images/sync.gif)

- **Formats:** FB2 (also zipped), EPUB, MOBI and AZW3 (without copy protection), CBZ comics, TXT (also in old Cyrillic encodings) and PDF.
- **Sync:** books and places. With two devices open, one follows the other within about a second. A line in the margin shows which text was on the other screen. Reading offline works and is synced later.
- **Friends:** invite people on your server by nickname and share books with them. Everyone keeps their own place.
- **Notes:** mark text, write comments, and share a single one with a friend, who can reply. Notes further on than a friend has read stay hidden until they get there.
- **Bookmarks:** tap the top right corner of a page, or press B. The ribbon is on the same words on every device.
- **Search:** in every kind of book, PDF too.
- **Library:** series in their order, finished books out of the way, and how long the rest of the chapter takes you.
- **Opening files:** tap a book on the phone, or double-click it on the PC, and it joins your library and opens.
- **On the phone:** the screen stays on while you read, and the volume keys turn pages.
- **Look:** colours, fonts, text size, spacing and margins; turning pages or scrolling.
- **Private:** your books stay on your server and your devices. New accounts need your invite code.

![The library on a PC and a phone](docs/images/library.webp)

More pictures: [the same place on both](docs/images/same-place.webp), [appearance on the PC](docs/images/appearance-pc.webp) and [on the phone](docs/images/appearance-phone.webp), and [the animation as a video](docs/images/sync.mp4). The books shown are in the public domain.

## Set up your own

You need a machine that runs Docker, and a domain name that points to it. The app only connects over HTTPS, which the setup below takes care of.

**1. Start the server**

```sh
git clone https://github.com/Ihor-Ihorevych/syncreader.git && cd syncreader/server
cp .env.example .env                          # then set INVITE_CODE and DOMAIN in it
mkdir -m 700 data && sudo chown 1000 data     # the server runs as user 1000
docker compose up -d
```

If you already run a web server on that machine, see [server/README.md](server/README.md#behind-your-own-web-server).

**2. Get the app**

Download it from [Releases](https://github.com/Ihor-Ihorevych/syncreader/releases/latest) and type your server's address when you log in. It updates itself from there.

Or build your own: copy `app/.env.example` to `app/.env` and put your address in it, so nobody has to type it. Then follow [app/README.md](app/README.md).

You can also read in a browser at your server's address. See [Web version](server/README.md#web-version) to turn that on.

**3. Make your account**

Open the app, choose "Create an account" and enter your invite code. Send the code to anyone else who may use your server. Everyone gets a library of their own.

## What is where

- `server/`: accounts, books and places. Plain Node, without any packages.
- `app/`: the reader. TypeScript in a [Tauri](https://tauri.app) shell.

## Licence

[MIT](LICENSE). Books are displayed by [foliate-js](https://github.com/johnfactotum/foliate-js) (MIT, a changed copy is in `app/vendor`) and [PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0). The fonts are Literata, Golos Text, Source Sans 3 and PT Serif (SIL Open Font License).
