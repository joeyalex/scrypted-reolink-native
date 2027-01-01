# Local patch: direct connections and sub stream snapshots

Patch file: `reolink-direct-connection.patch`, made against `4e4eacb`
(99.5.65). Not in upstream. Reapply it like the patches in
`LOCAL_PATCHES.md`.

## Moving a camera off the NVR without re-pairing HomeKit

**Why:** every camera adopted through the NVR streams through it and uses up
its connections. Deleting a camera and adding it by IP gives it a new nativeId,
so a new Scrypted device ID, and HomeKit sees a new accessory.

**How:** the camera keeps its nativeId; only its connection changes.

- The button logs in to the camera, checks it is the same one and is still a
  Camera, then stores a *pending* switch in `directConnectionState` and
  requests a restart.
- The switch is applied in `resolveConnection()` before the camera object is
  built. It can't be applied live: the running object would use channel 0 of
  the NVR, which is another camera.
- `ReolinkNativeNvrDevice.getDevice()` hands moved cameras to the plugin, and
  `ReolinkNativePlugin.getDevice()` hands moved-back ones to the NVR, so there
  is one object whichever parent Scrypted asks. `refreshDeviceState()` then
  updates the parent.

Stream names stay the same. Stream IDs contain the channel, so the camera's
rebroadcast RTSP path can change.

**Identity check:** the UID decides when there is one. UID-less cameras (B1200
and other kit cameras) match if the NVR lists the same address for the channel,
or else by model and name. `serialNumber` is not used: it isn't stable (it has
been seen to change on the same camera), and comparing it rejected a B1200.

B1200 kit cameras on stock firmware can't be moved while the NVR uses them:
they accept one connection and close any other before login. They need firmware
with a raised `support_total_users`.

## Snapshot Stream setting

`getSnapshot()` defaults to the main stream, whose framing differs from the sub
stream HomeKit shows. The new per-camera setting defaults to Sub. It has no
effect while Scrypted's "Snapshots from Prebuffer" is enabled.
