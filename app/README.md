# SyncReader app

Reads FB2 (also zipped), EPUB, MOBI, AZW3, CBZ, TXT and PDF. Needs Node 24; building the Windows app also needs Rust and the Visual Studio C++ tools.

```sh
npm install
npm run dev           # in a browser, at http://localhost:1420
npx tauri build       # Windows installer, in src-tauri/target/release/bundle/nsis
npx tauri android build --apk --target aarch64   # Android app, in src-tauri/gen/android/app/build/outputs/apk
```

Put your server's address in `.env` first (see [.env.example](.env.example)), so the login screen fills it in. It has to start with `https://`; only `http://localhost` and `http://127.0.0.1` work without encryption.

To log in from `npm run dev`, start the server with `ALLOW_ORIGIN=http://localhost:1420`. The built app needs no setting.

The Android build also needs the Android SDK, and `NDK_HOME` set to a folder in its `ndk` directory.

## The Android signing key
Phones only install signed apps. Make your own key once:

```sh
mkdir -p ~/.syncreader
keytool -genkeypair -keystore ~/.syncreader/syncreader.jks -alias syncreader -keyalg RSA -keysize 4096 -validity 20000 -dname CN=SyncReader
echo "password=the password you just chose" > ~/.syncreader/keystore.properties
```

Android only installs an update signed with the same key, so **back up that folder**. Without the key, the app has to be uninstalled before a newly signed one can be installed. Neither file belongs in git.

## Releases and updates

Pushing a version tag makes GitHub build both apps, sign them and publish them as a release. Installed apps look for a new release when they start and every six hours, download it, and show an "Update" button in the library. On Windows the app closes and opens again; Android asks for permission to install.

```sh
npm version 0.5.0 --no-git-tag-version   # then commit and push
git tag v0.5.0 && git push origin v0.5.0
```

Only apps from these releases update themselves. Ones you build on your own machine never do.

The repository needs these under Settings > Secrets and variables > Actions:

| Secret | What it holds |
|---|---|
| `ANDROID_KEYSTORE` | `~/.syncreader/syncreader.jks` as base64 |
| `ANDROID_KEYSTORE_PASSWORD` | the password in `~/.syncreader/keystore.properties` |
| `TAURI_SIGNING_PRIVATE_KEY` | the contents of `~/.syncreader/update.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | only if that key has a password |

The variable `VITE_SERVER` is optional: the address the login screen fills in. Anyone who downloads the app can read it.

Both keys have to stay the same for as long as the app is in use, or installed copies refuse the update. A release fails if they do not match `src-tauri/release-keys.json`.

**In a fork,** make your own keys. The Android one is described above, and this makes the Windows one:

```sh
npx tauri signer generate -w ~/.syncreader/update.key
```

Then put the contents of `update.key.pub`, and the Android certificate's SHA-256 in lower case without colons (`keytool -list -keystore ~/.syncreader/syncreader.jks`), in `src-tauri/release-keys.json`. Your releases then update from your fork.

## Tests
```sh
npm test              # text handling, and syncing against the real server
npm run build && npm run e2e   # two Edge windows acting as two devices
npm run e2e:app       # the built SyncReader.exe

# A phone connected by USB. ERASES SyncReader's data on that phone, and needs a test build:
npx tauri android build --apk --target aarch64 --features tauri/devtools   # then `adb install -r` it
SYNCREADER_ERASE=1 npm run e2e:android
```

## Worth knowing
- A place is saved only when the reader moves, never because the app or the layout did. See `byReader` in `src/reader/types.ts`.
- Places in TXT books depend on how `src/text.ts` splits them, and all places depend on `vendor/foliate-js`. Changing either can move saved places.
- Scripts in books are blocked by the security policy in `src-tauri/tauri.conf.json`. The browser tests use that same policy.
