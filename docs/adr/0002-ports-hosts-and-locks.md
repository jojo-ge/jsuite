# 0002. Ports, hosts and locks for many stub-made apps on one machine

- Status: Accepted
- Date: 2026-12-21
- Decision doc: [DOC-303 — Ports, hosts and locks — decisions](https://jticket.local/e/ports-hosts-and-locks-decisions)
- Plan: PROJ-151 (jStub)

## Context

A stub-made app is copied from trythings at commit `3bf5aea9`, and a straight copy cannot run beside trythings or beside another copy. trythings' host ports (3000, 5432, 5433, 80, 443, plus 100 × n for slots) are literals in its compose file; its lock files are `/tmp/tnt-verify-*.lock`; its main compose project is named after its folder and `wt-nuke` removes every `tnt-wt-*` project on the machine; and its `.local` names need Caddy on host ports 80/443 and `/etc/hosts` lines.

## Decision

- **App name:** lowercase letters and digits, starting with a letter, no hyphen; `tnt` and any name another app on the machine uses are refused. The name prefixes everything that must not collide: compose projects `<app>`, `<app>-slot-<n>`, `<app>-wt-<slug>` (the main project's name is set in the compose file, not taken from the folder), the lock files, the database names and the `.local` host.
- **Port block:** each app has 100 consecutive host ports from a **base**, a multiple of 100 between 21000 and 42900. Environment n (0 = main, 1–4 = slots) takes the ten ports from base + 10n: +0 the app, +1 its database, +2 its test database, +3…+9 the app's own services. base + 90…99 is reserved. The main stack publishes the app and both databases on `localhost`, as the slots do; sandboxes publish no ports. Slots stay at four.
- **Where it is recorded:** one small committed JSON file at the app's root holds the name and the base. Every port, `.env` URL, Caddy upstream and slot formula is derived from it; no port is a literal anywhere else. There is no machine-wide registry: the wizard proposes the first free block by reading that file from every codebase registered in jTicket and checking nothing listens on the candidate ports.
- **Services:** the runner's library holds one table of service name → offset (`app` 0, `db` 1, `dbTest` 2). An app adds a service with one row; the runner hands every environment's ports to compose as `PORT_<NAME>` and writes them into `.env`. The main stack is environment 0 of the same formula.
- **Names:** `https://<app>.local` for the main stack and `https://wt<n>.<app>.local` for slot n, claimed by the app's Caddy in one OrbStack label `<app>.local,*.<app>.local`. No host port 80/443, nothing in `/etc/hosts`; OrbStack terminates HTTPS. A later address is a subdomain needing no new claim.
- **Locks:** each app has its own — `/tmp/<app>-verify-machine.lock` and `/tmp/<app>-verify-slot-<n>.lock` (main is slot 0). Which command takes which lock is copied from trythings unchanged. No setting for extra or shared locks is built.
- **No slot dashboard:** jTicket's Fleet page is the slot dashboard. `slot-dashboard`, its pages and daemon files are not copied.
- **OrbStack is required:** the wizard, `up` and `slot` refuse without it, each in one line; the suites and `check` do not test for it.
- **Proof:** unit specs on the port and name derivation; the gate's throwaway app gets a unique name and the first free block; one walkthrough at the end of the build with two apps up at once and their sweeps run side by side.

## Options rejected

- Hyphens or capitals in a name; a main project named after its folder; two apps with the same name on one machine.
- Fixed ports; trythings' 1000-port blocks with slots 100 apart; a main stack that publishes nothing on `localhost`.
- A registry file in the home folder or jSuite's `.data`; a base kept only in `.env`.
- A second port formula for the main stack; ports chosen by hand per slot.
- One label entry per slot; a Caddy per slot; a shared edge for all apps.
- One machine lock shared by all stub-made apps; taking trythings' lock; a configurable list of locks.
- A dashboard port in the block; a second place that lists slots.
- A `localhost` path offered as a way to run the app; an `/etc/hosts` fallback; certificates of the app's own.
- A two-app run inside the gate.

## Consequences

- Two apps, and a stub app beside trythings, can run and sweep at the same time.
- An app not registered in jTicket is caught only by the listening check, which misses it while it is stopped.
- All apps and trythings share one Docker (about 9.4 GB here); nothing stops two apps' sweeps from adding up past what it can bear.
- HTTPS on a two-level slot name (`https://staff.wt1.<app>.local`) is unproven: the build must prove it, or name such addresses `staff-wt1.<app>.local` instead.
- What Fleet offers in place of the dashboard is settled in ADR 0003.
- Nothing here is high risk; nothing deploys.
