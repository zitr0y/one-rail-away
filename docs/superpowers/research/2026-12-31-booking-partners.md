# Booking partners: Omio & Rail Europe (2026-12-31)

Trainline stays the default (`BOOKING_PARTNER=trainline`). Because no prefilled
Omio or Rail Europe search URL could be verified past Cloudflare, both partners
redirect to their homepage until a verified URL contract exists.

## Findings

**Verified directly (13 public HTTP requests; stopped at bot protection):**
- Omio (`www.omio.com/`, `/trains-from-berlin-to-munich`, `/?departure_fk=...`,
  `/search-frontend/results?...`) all returned HTTP 403 Cloudflare challenges.
- Rail Europe (`www.raileurope.com/en`, `/en/journey/...`, `/en/about-us/affiliates`)
  all returned HTTP 403 Cloudflare challenges.
- Travelpayouts lists Omio live at `travelpayouts.com/en/offers/omio-affiliate-program/`
  (HTTP 200: 6% commission, 30-day cookie, links/widgets).
- `travelpayouts.com/en/offers/raileurope-affiliate-program/` meta-refreshes to
  `travelpayouts.com/`, and `.../rail-europe-affiliate-program/` returns 404.

**Documented (not live-verified):**
- Travelpayouts wrapper links use
  `https://tp.media/r?marker=MARKER&trs=PROJECT&p=PROGRAM&u=<encoded_url>` or
  `https://c91.travelpayouts.com/click?shmarker=MARKER&promo_id=2078&...&custom_url=<encoded_url>`.
- Travelpayouts dashboard/extension also emits short links (`https://omio.tp.st/XXXX`,
  `https://tp.st/XXXX`) that embed the target directly (no suffix appended).
- Third-party/Travelpayouts docs cite Omio `departure_fk`/`arrival_fk` numeric IDs
  and `/search-frontend/results?...&outbound_date=YYYY-MM-DD`, but Omio publishes
  no open station-ID CSV like Trainline's `trainline-eu/stations`.
- Rail Europe documents shareable web search URLs and runs its primary affiliate
  program on Rakuten Advertising (`click.linksynergy.com`, program 42638).

**Guesses / unverified:**
- Whether Omio/Rail Europe prefilled URLs work cleanly in a real browser today.
- Whether Rail Europe is joinable inside the logged-in Travelpayouts dashboard.
- Whether `tp.media/r?...&u=` works reliably when constructed by appending an
  encoded URL vs generated in Travelpayouts' link tool.

## Owner switchover checklist

1. Create a Travelpayouts account (private individual) and join the **Omio**
   program (or check if **Rail Europe** is active inside the dashboard / Rakuten).
2. In Travelpayouts **Links**, generate a link to `https://www.omio.com/` (either
   a short link like `https://omio.tp.st/XXXXXX` or a full/prefix `tp.media/r?...&u=`
   URL — `/api/book` supports both, and rejects any host not in `ALLOWED_HOSTS`
   in `server/booking.py`).
3. On the VPS, edit `/home/aaron/docker/docker-compose.yaml` under `trains-api` ->
   `environment:` and add:
   - `BOOKING_PARTNER=omio` (or `raileurope`)
   - `BOOKING_LINK_PREFIX=<paste the generated Travelpayouts link>`
4. Restart the API: `cd /home/aaron/docker && docker compose up -d trains-api`.
5. Check `curl -s https://onestopeurope.eu/api/config` returns
   `{"affiliate_links":true,"booking_partner":"Omio"}`, then test a click in an
   incognito browser (button says "Search on Omio", "Affiliate link" note shows,
   redirect lands on Omio and Travelpayouts logs the click).
6. Update `web/public/legal.html`, `web/public/privacy.html`, and
   `web/src/legalPages.test.ts` to name Omio / Travelpayouts, then rebuild `trains-web`.
