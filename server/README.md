# SyncReader server

Stores accounts, book files and reading places. The [main README](../README.md) shows how to set it up with Docker.

## Settings
They go in `.env`; [.env.example](.env.example) explains each one. After a change, run `docker compose up -d`. Changing the invite code does not affect accounts that already exist.

## Everyday commands
```sh
docker compose exec syncreader node src/cli.js set-password anna   # for a forgotten password; asks for the new one
docker compose exec syncreader node src/cli.js add-user anna       # an account without the invite code
docker compose exec syncreader node src/cli.js list-users
docker compose logs syncreader
```

To update, run `git pull` and then `docker compose up -d --build`.

If the server has no copy of this repository, set `DEPLOY_TO` in the `.env` on your own computer and run `./deploy.sh` there. It sends the files over SSH and restarts the server. The first time, create the `.env` on the server as well.

## Web version
It is off until you put it there. Then people can read in a browser at your server's address, with the same accounts as in the apps.

With `deploy.sh`, set `WEB=1` in the `.env` on your own computer. Otherwise build it with Node 24 or newer and copy it into the `web` folder:

```sh
(cd ../app && npm ci && npm run build:web)
mkdir -p web && cp -r ../app/dist-web/. web/
docker compose up -d
```

Repeat the first two lines after an update. To turn it off, empty the `web` folder.

Remove `COMPOSE_PROFILES=https` from `.env`, and have your web server pass your domain on to `127.0.0.1:8090`. For Caddy:

```
books.example.com {
	reverse_proxy 127.0.0.1:8090
}
```

For nginx, inside the `server` block that has your certificate:

```
client_max_body_size 500m;
location / {
	proxy_pass http://127.0.0.1:8090;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
	proxy_buffering off;
}
```

## Backups
Once a day the server copies the database to `data/backup`, keeps the 14 newest copies, and adds any new books. Books deleted from a library stay in the backup until you remove them by hand. It is on the same disk, so copy the folder elsewhere as well.

To restore, stop the server and make a new `data` folder containing `backup/books` as `books`, and the chosen `syncreader-<date>.db` renamed to `syncreader.db`. It has to belong to user 1000.

## Without Docker
Needs Node 24 or newer and nothing else.

```sh
npm start     # http://127.0.0.1:8080, with the data in ./data
npm test
```

Besides `INVITE_CODE`, it reads these environment variables:
- `PORT` (8080) and `HOST` (127.0.0.1)
- `DATA_DIR` (`data`); set it for `src/cli.js` as well
- `WEB_DIR` (`web`): the folder with the web version, if there is one
- `TRUST_PROXY=1`: only behind a web server, so login limits count real visitor addresses
- `ALLOW_ORIGIN`: one more web address whose pages may use the server, such as `http://localhost:1420` while developing the app
