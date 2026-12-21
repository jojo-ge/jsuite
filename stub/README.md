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

## Dependencies

`pnpm-workspace.yaml` holds pnpm's settings. pnpm refuses a version published
less than three days ago; the comments there say what to do when a security fix
is younger than that. Install from the lockfile with
`pnpm install --frozen-lockfile`.
