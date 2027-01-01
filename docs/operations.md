# Running the live site

State: 2027-01-01. No addresses or passwords here, this repo is public. `vps` is the ssh name of the server.

## What runs where

- Server: 2 cores, 3.9 GB memory, **shared with other projects**. Heavy computing happens on the PC.
- `~/docker/docker-compose.yaml`: `trains-api` (limit 512 MB, uses about 150), `trains-web`, `trains-pipeline` (limit 2.5 GB).
- **Only on the server, not in git:** that compose file, the Dockerfiles and nginx config in `~/docker/trains/`, the Caddy config.
  `api.Dockerfile` compiles `router.c`; `pipeline.Dockerfile` needs gcc too.
- Caddy sends `/api/*` straight to the API and everything else to the web container.
- Data: `~/docker/trains-data/out` is a link to `out-a` or `out-b` (about 0.8 GB each). New data goes into the other
  one, then the link flips. The API notices by itself.

## Deploy code

Check first: `uv run ruff check .`, `uv run pytest -q`, and in `web/`: `npm run lint`, `npm test`, `npm run build`
(the build finds type errors the tests don't).

    git push vps:docker/one-rail-away main:refs/heads/overnight-deploy
    ssh vps
    cd ~/docker/one-rail-away && git merge --ff-only overnight-deploy
    cd ~/docker
    docker tag aaron-trains-api:latest aaron-trains-api:before-<topic>     # way back, same for trains-web
    docker compose build -q trains-api trains-web && docker compose up -d trains-api trains-web

Or `scripts/deploy.sh` on the server: pulls from GitHub and asks at each step.

Push to GitHub with the SSH address (`git@github.com:...`). The https one has no stored login on the PC and hangs.

**Way back:** tag the old image as `latest`, then `docker compose up -d`. Images from before 2027-01-01 (`:before-on-demand`)
need data with reach files, which no longer exists.

## Refresh the data

- Automatic: Monday 04:30, `scripts/run-trains-pipeline.sh`, log in `~/logs/trains-pipeline.log`. Rehearsal with all
  local trains: **14.5 minutes, 1.75 GB**.
- It publishes nothing if the run fails or stations with journeys drop below 80% of the live ones (`ALLOW_SHRINK=1`
  overrides). It warns when a country loses over 30% of its stations.
- After a refresh look at `build_issues.json` and the `WARNING` lines. Operators rename trains: at the 2027 timetable
  change the Dutch "Intercity" became "IC28" and the filter dropped almost all of them.

**From the PC:** build there, then

1. `readlink ~/docker/trains-data/out` on the server: write only into the **other** slot.
2. `rsync -a --delete` the data into it. Repeat with `-aci --dry-run`: it must list nothing.
3. If the file format changed: start the new API image on a spare local port with the new data and ask it for one start.
4. Flip: `flock -n ~/logs/trains-pipeline.lock sh -c "ln -sfnT out-b out.tmp && mv -fT out.tmp out"` in `trains-data`.
5. New format: `docker compose up -d` at the same moment.

## Check a change in real browsers

See `.claude/skills/verify/SKILL.md`. Checked on 2027-01-01: Chrome, Firefox and WebKit (Safari's engine), phone and PC
size, no errors. Never checked: a real iPhone.

## Useful commands

    docker logs aaron-trains-api | grep -c BOOK        # clicks on Book
    docker stats --no-stream | grep trains             # memory

Partner links: `BOOKING_PARTNER` and `BOOKING_LINK_PREFIX` on `trains-api` (see `server/booking.py`), then restart. Steps for Omio:
`superpowers/research/2026-12-31-booking-partners.md`.
