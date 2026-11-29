# Profile redesign: animated cover, profile location, private feed areas

Date: 29 Nov 2026 · Branch: `feat/ui-v2` · Status: waiting for approval

## Why

The user finds the profile unrealistic and badly displayed. The cover is a plain gradient with one heartbeat line.
The interests chips add nothing. Location is muddled: the same Home/Work/Other ward list drives the feed and
alerts and also appears on the public profile (see "Earlier decision this reverses").

## Goals

1. **Cover:** a detailed, animated cover in the CityPulse style (option A, "skyline pulse").
2. **Interests:** removed completely.
3. **Location:** split into two separate things:
   - **Profile location** (public, optional): one place, chosen with a District dropdown and then a
     Thana/Upazila dropdown in Edit profile, shown on the profile as "Mirpur, Dhaka".
   - **Feed areas** (private): the wards that drive the report feed and "new report in your area" alerts. They
     keep their Home / Work / Other labels. At least one is chosen at sign-up; the person can add or remove
     them any time on their own page. Only the owner sees them.

## Non-goals

- Uploaded cover photos (the cover stays generated, so there's nothing to moderate).
- Changing what the feed or alerts do with feed areas (same rules, same 20-area limit).
- Changing who can see a profile: still the owner, admins, and people who voted on one of the person's reports.
- A full Bangla UI (names are stored in both languages, and the UI shows English as today).

## Anti-goals (a failure even if it works)

- Any feed area, or its Home/Work label, visible to anyone but the owner.
- A cover that stutters on a cheap Android phone, drains battery while off screen, or moves for someone who
  turned motion off.
- Free-text locations (spam, made-up places): only real district/thana pairs are accepted.

## 1. Cover (option A, skyline pulse)

Generated SVG in `components/ProfileCover.jsx`, the same for every profile in a module, owner's and public.

**Look changed on 30 Nov 2026 (user):** the multicolour buildings looked like a rainbow and the user preferred the
old cover's shade. From six demos (classic pulse, tonal skyline, line-art city, horizon glow, civic map, layered
skyline, each in day and night) the user chose **4, Horizon glow, keeping the rickshaw animation**:

- the sky is the old cover's gradient (the module colour fading darker, with its glow in the top corner); night is
  the same hue, deeper, with a moon and stars;
- the city is one dark silhouette against a soft glow of the module's accent colour (sunset by day, city lights
  at night), with warm windows and rooftop water tanks;
- the rickshaw, pings and heartbeat stay; the rickshaw takes the module's colours *(my call, to avoid a rainbow)*.

The bullets below are the original option A and still hold, except the near-layer colours.

- **Text:** "CityPulse" large at the top left; under it, the module's own name: "Green Guard" or
  "Price Patrol" (user: each module shows its own name).
- **Scene:** a city skyline along the bottom in two layers:
  - **far layer:** towers in the module colour, drifting very slowly for depth;
  - **near layer:** ~~buildings in varied muted colours~~ one silhouette colour (changed 30 Nov, see above),
    with rooftop water tanks.
- **Motion:**
  - the heartbeat line draws across the rooftops, fades, and draws again;
  - windows light up and dim at random;
  - report pings pop on rooftops with a ripple ring: civic pins on Green Guard, "৳" price tags on
    Price Patrol;
  - *(my call)* a small rickshaw crosses the street at the bottom every few seconds.
- **Light and dark** *(my call)*: light mode shows a dusk sky, dark mode a night sky with a few stars.
- **Layout:** the profile photo overlaps the bottom-left, so the heartbeat peak and the pings sit in the middle
  and on the right. Height stays 144 px on phones and 192 px on desktop. Text keeps a 4.5:1 contrast against the sky.
- **Performance:**
  - CSS keyframes on `transform`, `opacity` and `stroke-dashoffset` only; no new library, and no animation of
    layout properties;
  - the animation pauses when the cover is off screen (IntersectionObserver) or the tab is hidden;
  - there are fewer than about 60 SVG nodes.
- **Reduced motion:** with the OS setting or the in-app Motion: reduce, the cover shows one still frame with
  the heartbeat fully drawn.
- **Accessibility:** the cover stays `aria-hidden` (decoration only).

## 2. Remove interests

- **Frontend:**
  - the Interests field in Edit profile, the `InterestChips` on the profile header, and the "Pick what you
    care about" step of the completeness meter all go;
  - "Edit profile" sub-text becomes "Name, bio, what you do, location, link, email".
- **Backend:**
  - drop `interests` from the PATCH body, `public_fields`, the account-deletion wipe, `allowed_interests()`
    and `profile.max_interests` in the config;
  - migration 0003 drops the `users.interests` column.
- **Existing data:** the stored interests are deleted by the migration (user asked to remove the feature).

## 3. Profile location (public, optional)

- **Data:** a static list shipped in the repo (`backend/app/data/bd_places.json`, also served to the frontend):
  - 64 districts, each with English and Bangla names;
  - for each district, its places: upazilas, plus the city thanas for districts with a metropolitan police
    (Dhaka, Chattogram, Khulna, Rajshahi, Sylhet, Barishal, Rangpur, Gazipur);
  - each place has a stable id, English and Bangla names, and a type (`upazila` or `city_thana`).
- **Building the list** *(my call)*: compile it once from open data, then check the city thanas against the
  metropolitan police lists (for example Dhaka's 50 thanas). Record the source and licence in the file header.
  It's a static file, with no package or network call at runtime.
- **Storage:** new nullable columns `users.home_district_id` and `users.home_place_id` (migration 0003). A place
  without a district is not allowed; a district without a place is allowed.
- **API:**
  - `GET /api/places` returns the list (cacheable, public, no user data);
  - `PATCH /api/me` accepts `home_district_id` and `home_place_id`, and both can be null to clear;
  - the server rejects a district that doesn't exist, or a place that doesn't belong to that district (422).
- **UI:**
  - two linked dropdowns in Edit profile: District first, then "Thana / Upazila", listing only that district's
    places, city thanas first;
  - both have a "Not set" option;
  - changing the district clears the place.
- **Display:** on the profile header, in the details row with occupation and website: "Mirpur, Dhaka", or only
  "Dhaka" if no place is set. It's visible to whoever can see the profile.
- **Completeness meter:** "Add your location" replaces the interests step.

## 4. Feed areas (private)

- **Data:** unchanged (`user_addresses`, kinds home / work / other, at least one, at most 20).
- **Sign-up:** unchanged (at least one area is still required). The step's wording says these choose which
  reports reach your feed and alerts, and that nobody else sees them.
- **Own page:** the existing "My areas" page (`EditAreas`) is renamed **"Feed areas"**. It's reached from a row on
  the profile ("Feed areas: 3 wards · only you can see this") and the profile no longer lists the wards inline.
- **Privacy:**
  - the public profile response (`GET /api/people/{id}`) drops `areas` entirely;
  - the owner's own `GET /api/me` still returns `addresses` for the Feed areas page.

## Earlier decision this reverses

`backend/app/routers/people.py` returned every feed ward and its Home/Work label to anyone allowed to see the
profile. That was an earlier user decision (the test said "shown (user decision)"), but it contradicted the rule
in `models/user.py` ("home/work wards are never public"). This design reverses it: feed areas are private, and a
test asserts that the public profile never contains `areas`, `addresses` or any ward name.

## Migration 0003

- Add `users.home_district_id SMALLINT NULL` and `users.home_place_id INTEGER NULL`, plus a CHECK that a place
  is never set without a district.
- Drop `users.interests`.
- Downgrade restores the empty column and drops the two new ones.
- Existing users get an empty profile location, and their feed areas are untouched.

## Tests

- **PATCH location:**
  - a valid pair works;
  - a place from another district gives 422;
  - an unknown id gives 422;
  - a place without a district gives 422;
  - clearing works.
- **Public profile:**
  - it shows the location;
  - it never shows feed areas or interests.
- **Feed areas:** add, remove, the at-least-one rule and the 20 limit (existing tests still pass).
- **Migration:** upgrade, then downgrade.
- **Phone audit** at 320 and 390 px (tap targets ≥ 44 px, inputs 16 px), and the cover in light and dark.
- **Motion:** the cover is still under reduced motion and stops animating when off screen (checked in Playwright).

## Left to the builder

- **Exact skyline drawing,** colours and timings, within the rules above.
- **Dropdown component:** whether the dropdowns use the existing Radix Select or a native `<select>`. Native is
  easier for 500+ items on phones.
- **Wording of the new rows,** in the app's existing tone (short, plain, no "please").

## Calls I made (for the user to check)

1. Dusk sky in light mode, night sky with stars in dark mode.
2. A small rickshaw crossing the cover.
3. Price Patrol pings are "৳" price tags, Green Guard pings are civic pins.
4. Compile the place list ourselves from open data plus the police lists, not from one npm package (the
   packages I found miss many city thanas).
5. Stored interests are deleted, not kept hidden.
6. "My areas" is renamed "Feed areas", and the profile shows a single row linking to it.
7. The DEMO seed gives the demo accounts a profile location (for example "Bashundhara, Dhaka"), so demo profiles look real.
