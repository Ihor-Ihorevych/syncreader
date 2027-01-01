# SyncReader app

Reads FB2 (also zipped), EPUB, TXT and PDF. Needs Node 24; building the Windows app also needs Rust and the Visual Studio C++ tools.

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
