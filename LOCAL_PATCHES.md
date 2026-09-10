# Local patches

This fork carries a small number of fixes on top of upstream
`apocaliss92/scrypted-reolink-native` and `apocaliss92/nodelink-js` that
aren't (yet) merged there. This file is the reference for what they are,
why they exist, and how to reapply them when upstream ships a new version.

Local repo layout this assumes: `scrypted-reolink-native/` and
`nodelink-js/` as sibling folders (both forks), alongside a full
`scrypted/` monorepo checkout (needed for the `@scrypted/common` /
`@scrypted/rtsp` local dependencies). `scrypted-reolink-native`'s
`package.json` points `@apocaliss92/nodelink-js` at `file:../nodelink-js`.

## Patch files

- `nodelink-js-reconnect-uid-fixes.patch` — 4 fixes, all in `nodelink-js`
- `scrypted-reolink-native-cache-ttl-fix.patch` — 3 fixes, in this repo
  (the cache TTL fix the filename refers to, plus two recurring
  build-error fixes — Fix 4 and Fix 5 below — folded in since they keep
  resurfacing given our environment)

Built and verified against `nodelink-js` v0.7.1 and
`scrypted-reolink-native` @ 0.5.65 (commit `fd957cb`).

## Reapplying after an upstream update

```bash
# nodelink-js
cd nodelink-js
git fetch upstream --tags   # upstream = apocaliss92/nodelink-js
git checkout <new-version-tag>
git apply --3way path/to/nodelink-js-reconnect-uid-fixes.patch
npm install && npm run build

# scrypted-reolink-native
cd ../scrypted-reolink-native
git pull origin main   # or fetch/checkout the new upstream commit
git apply --3way path/to/scrypted-reolink-native-cache-ttl-fix.patch
npm install && npm run build
npm run scrypted-deploy scrypted.josephalexander.org
```

If `git apply --3way` fails outright (rather than leaving conflict
markers to resolve), fall back to `patch -p1 --fuzz=3 < file.patch` — it's
looser but may leave `.rej` files for hunks it can't place; check those
by hand against the descriptions below.

If a patch doesn't apply cleanly at all (upstream restructured the
surrounding code), use the "Root cause" description below to relocate
and reapply the fix by hand — that's the actual point of documenting the
*why*, not just the diff.

---

## Fix 1: Stream profile rejection was permanent, not transient

**Symptom:** after any disconnect (switch blip, camera reboot, NVR losing
a channel briefly), a camera's sub stream — sometimes main — vanishes
from available streams permanently. Only a full plugin restart recovers
it. Logs show `Stream profile rejected by device (response_code 400)`
once, then that channel/profile is silently excluded from
`getVideoStreamOptions()` forever after.

**Root cause:** `ReolinkBaichuanApi._rejectedStreamProfiles` was a plain
`Set<string>`, added to on the first 400 and never cleared except by
recreating the whole API instance. A 400 during/after a disconnect
reflects "camera wasn't reachable at that moment," not "this profile is
unsupported" — but the code treated every 400 as the latter,
permanently.

We found three independent, real-world triggers for this over several
debugging sessions:
1. The general Baichuan connection (Scrypted ↔ NVR) drops and
   reconnects — e.g. a network blip.
2. An individual camera drops off and reconnects *to the NVR*, while
   Scrypted's connection to the NVR itself never drops (NVR pushes a
   `channel info` event with `state=connect` for that channel).
3. A per-stream "no video data" watchdog inside `BaichuanVideoStream`
   restarts a stream and that restart attempt itself hits a transient
   400 — no connectivity-level event happens at all in this case.

**Fix (`nodelink-js`):** four changes together in
`ReolinkBaichuanApi.ts`:
- `_rejectedStreamProfiles` is now a `Map<string, number>` (key →
  timestamp), with a 3-minute TTL checked in `isStreamProfileRejected()`.
  This alone handles trigger #3, since nothing else can reliably signal
  "that specific watchdog-restart is healthy again."
- Cleared entirely on a successful general-socket reconnect (handles
  #1).
- Cleared for a specific channel when its NVR-pushed `online` event
  fires (handles #2).

## Fix 2: Discovery silently dropped channels with no UID

**Symptom:** one camera (in our case, an older/differently-adopted
camera on the NVR) never receives motion events, while its video
streaming works fine. Debug logs show the raw motion event arriving at
the NVR (`Baichuan event on nvr: {"type":"motion","channel":N,...}`)
immediately followed by `No device found for channel N (nativeId:
undefined), ignoring event`.

**Root cause:** `ReolinkCgiApi.getChannels()` filtered the NVR's
`GetChannelstatus` response with `.filter((s) => !!s?.uid)` —
unconditionally dropping any channel the NVR reports without a UID.
That channel then never appears in the periodic discovery scan that
builds `channelToNativeIdMap` (used purely for event routing), even
though the *same* camera streams fine — streaming reads the channel
directly from the device's own stored `rtspChannel` setting, a
completely separate path that never depended on this scan.
`syncEntitiesFromRemote` downstream already had a graceful fallback for
a uid-less channel (`uid || name || 'channel-${channel}'`) — the CGI
filter just never gave it the chance to run.

**Fix (`nodelink-js`):** loosen the filter to `!!s?.uid || !!s?.name`,
so a channel with a name but no UID survives into discovery instead of
being dropped outright.

We'd previously worked around this a different way (allowing UID-less
camera adoption); that workaround was lost when upstream shipped an
update. This fix addresses the same root cause directly in the
discovery filter instead, so it isn't tied to how a specific camera was
originally adopted.

## Fix 3: The plugin's own stream-options cache never expired

**Symptom:** even with Fix 1 correctly clearing `nodelink-js`'s internal
rejection state, a camera's sub stream still never came back without a
full plugin restart.

**Root cause:** `ReolinkCamera.cachedVideoStreamOptions` (in
`scrypted-reolink-native`, not `nodelink-js`) is only invalidated on a
400 rejection or explicit user action (credentials change, manual
"re-read streams" button) — never when something *recovers*. So even
once `nodelink-js` was fully fixed and ready to give a correct answer
again, this outer cache in the plugin kept returning its old, reduced
list forever, and `buildVideoStreamOptions()` (where Fix 1 lives) was
simply never called again.

**Fix (`scrypted-reolink-native`):** added a companion
`cachedVideoStreamOptionsAt` timestamp and a matching 3-minute TTL
(matching Fix 1's window) in `getVideoStreamOptions()`, so the cache is
periodically allowed to refresh rather than being trusted indefinitely
once populated.

## Fix 4: `multifocal.ts` imported with wrong case

**Symptom:** build fails immediately on a fresh Linux/WSL checkout with
`Module not found: Can't resolve './multiFocal'`, even though
`multifocal.ts` exists.

**Root cause:** three files (`main.ts`, `camera.ts`, `nvr.ts`) import the
file as `"./multiFocal"` (capital F), but the file on disk is
`multifocal.ts` (lowercase). macOS's default filesystem is
case-insensitive, so this has never broken for the upstream maintainer
— it fails on any case-sensitive filesystem (Linux, WSL2). This will
recur on every fresh pull until upstream fixes the casing themselves;
it isn't dependency-version-related like the others below.

**Fix (`scrypted-reolink-native`):** correct the import path casing in
all three files to match the actual filename.

## Fix 5: `device.type` needs a cast in `intercom-provider.ts`

**Symptom:** build fails with `TS2345: Argument of type 'string' is not
assignable to parameter of type 'ScryptedDeviceType'` at the
`this.canMixin(device.type, device.interfaces)` call.

**Root cause:** `intercom-provider.ts`'s own `canMixin(type:
ScryptedDeviceType, ...)` (required by the `MixinProvider` interface it
implements) expects the strict `ScryptedDeviceType` enum. Our local
`@scrypted/sdk` — linked via `file:../scrypted/sdk` to keep it in sync
with `@scrypted/common`/`@scrypted/rtsp`, see the SDK-version-split note
below — declares `ScryptedDevice.type` as plain `string`, looser than
what upstream's own pinned npm `@scrypted/sdk` version declares. At
runtime the value is always a valid `ScryptedDeviceType`; this is a
type-check-only mismatch caused by our specific SDK-linking setup, not
a functional bug.

**Fix (`scrypted-reolink-native`):** cast `device.type as
ScryptedDeviceType` at the call site.

**Why this is folded into the durable patch, not treated as transient:**
unlike the dependency-lag bugs we hit early on (`DeviceCapabilities`
missing a field, `OsdConfig`'s shape changing) — which were genuinely
one-off, upstream catching up to its own version bump, and stopped
recurring once they did — this one is tied to *our* choice to link
`@scrypted/sdk` locally rather than use upstream's pinned npm version
(see "SDK version split" below). As long as that setup stands, expect
this to keep recurring on fresh pulls.

---

## SDK version split (build environment note, not a code patch)

**Check this every time, including after any fresh clone or
`node_modules` reset — it's silent until the plugin fails to load on
the server, not at build time:**

```bash
grep '"@scrypted/sdk"' scrypted-reolink-native/package.json
```

Must show `"file:../scrypted/sdk"`. If it shows a plain version range
(e.g. `"^0.3.118"`) instead, that's this bug — fix it and reinstall:

```bash
cd scrypted-reolink-native
sed -i 's#"@scrypted/sdk": *"[^"]*"#"@scrypted/sdk": "file:../scrypted/sdk"#' package.json
rm -rf node_modules package-lock.json
npm install
```

Not a patch file — a `package.json` change made once during initial
setup, and evidently easy to lose if `package.json` ever comes from a
fresh clone rather than a carried-forward one. Upstream pins
`@scrypted/sdk` to a semver range resolved from the npm registry, but
our sibling `scrypted/` monorepo checkout's own `@scrypted/common` and
`@scrypted/rtsp` depend on the *local* `scrypted/sdk` via `file:` paths
— pulling in two different `@scrypted/sdk` versions at once, which
breaks the SDK bridge at plugin **load** time on the server (not at
build time — the build succeeds either way), with the symptom
`Cannot convert undefined or null to object` in
`@scrypted/sdk/dist/src/index.js`, `Object.assign(exports.sdk,
sdkModule.getScryptedStatic())`. Fix 5 above is a direct consequence of
keeping this setup.

## Not patched here — known, unrelated finding

While debugging Fix 1/3, we also traced the misleading
`"video streams not set up or no longer exists"` error text to
**Scrypted core** (`plugins/prebuffer-mixin/src/main.ts`,
`startPrebufferSession()`): it swallows any error from
`getVideoStreamOptions()` in an empty `catch {}` and proceeds to call
`getVideoStream(undefined)` anyway, which is what actually produces that
specific (unhelpful) message. This isn't in either of our two repos, so
there's nothing to patch here — noting it in case the same misleading
error text shows up again and looks unrelated to Fixes 1–3.

## A recurring, genuinely-transient category (different from Fixes 4/5 above)

Separately: right after upstream bumps its *own* `nodelink-js`
dependency version, `scrypted-reolink-native`'s source can briefly lag
that bump — e.g. we hit `DeviceCapabilities` missing a field, then
later `OsdConfig`'s shape changing underneath `camera.ts`. These were
genuine upstream bugs (source not yet caught up to its own just-bumped
dependency) that resolved themselves within days as upstream continued
developing — unlike Fixes 4/5, these aren't folded into the durable
patch, because reapplying an old fix for a field/shape that's since
changed again would just create a new mismatch. If you hit a build
error that *isn't* the two above right after a version bump, check
whether it's already fixed on the repo's current `main` before
assuming it's something to chase by hand.
