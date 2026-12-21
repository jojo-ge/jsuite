# Stubapp

A Nuxt 4 app on Node 22 and pnpm 10.34.9. Every command goes through the runner
at the repo root:

```bash
./stubapp                 # lists the commands
./stubapp <command> ...   # runs bin/<command>.ts with those arguments
```

The runner runs from the directory you are in, so inside a slot or a sandbox it
targets that stack.

## Host requirements

- **OrbStack** — required. The app's Caddy takes its `.local` names from an
  OrbStack label and publishes no host port 80 or 443, so nothing goes in
  `/etc/hosts`. Docker Desktop does not resolve those names, so the app does
  not run without OrbStack.
- **pnpm** 10.34.9 — the version `packageManager` in `package.json` names.
- **Node** 22.

## The app's name and ports

`app.json` holds the app's name and the base of its block of 100 host ports.
Every host port the app uses is worked out from that base; no other file
writes a host port as a number.

`bin/lib/app.ts` does the working out. Environment n (0 is the main stack, 1
to 4 the slots) takes the ten ports from base + 10n, one per row of its service
table: `app` 0, `db` 1, `dbTest` 2. An app adds a service of its own with one
row there, and every environment gets a `PORT_<NAME>` for it. The compose
projects, the database names and the `.local` hosts are worked out from the
name in the same file.

```bash
cp .env.example .env
./stubapp env             # fills in the main stack's URLs, names and ports
```

## The main stack

```bash
./stubapp up              # the app, its database, its test database and Caddy
./stubapp slot down 0     # stop them; the data is kept
./stubapp nuke            # remove them with their volumes (asks; --yes skips)
```

`up` refuses, in one line and with nothing started, when Docker is not
OrbStack. It ends when the page answers: at `https://stubapp.local` in a
browser, and at `localhost:<base>` from a shell, where the databases answer on
the next two ports (`DATABASE_URL` and `DATABASE_URL_TEST` in `.env`). `up` is
`./stubapp slot up 0`: environment 0 is the main stack.

`docker-compose.yml` names its compose project `stubapp`, and the runner
passes the same name with `-p`, so the folder's name never matters and `nuke`
removes this project alone. Caddy publishes no host port: its one OrbStack
label, `stubapp.local,*.stubapp.local`, claims the app's host and every name
under it. An address the app adds, such as `staff.stubapp.local`, gets a site
block in the Caddyfile's marked place and needs no new claim.

## Dependencies

`pnpm-workspace.yaml` holds pnpm's settings. pnpm refuses a version published
less than three days ago; the comments there say what to do when a security fix
is younger than that. Install from the lockfile with
`pnpm install --frozen-lockfile`.
