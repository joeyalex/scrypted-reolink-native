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

B1200 kit cameras can't be moved while the NVR uses them: they close the
connection before login.

## Snapshot Stream setting

`getSnapshot()` defaults to the main stream, whose framing differs from the sub
stream HomeKit shows. The new per-camera setting defaults to Sub. It has no
effect while Scrypted's "Snapshots from Prebuffer" is enabled.
