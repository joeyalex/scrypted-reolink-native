/**
 * Moving a camera between "through the NVR" and "direct to its own IP" without
 * changing its nativeId.
 *
 * Scrypted finds a device by plugin + nativeId, and HomeKit pairing hangs off
 * the resulting device id. Deleting and re-adding a camera produces a new
 * nativeId and therefore a new, unpaired accessory. Keeping the nativeId and
 * changing only how the plugin connects keeps the pairing.
 *
 * The switch is recorded as *pending* and applied only when the camera is next
 * constructed, i.e. after a plugin restart. Changing the channel under a live
 * NVR-attached instance would point it at the NVR's channel 0, which is some
 * other camera's video.
 *
 * This module has no Scrypted imports so it can be unit tested on its own.
 */

export type ConnectionMode = "nvr" | "direct";

export interface ConnectionState {
  mode: ConnectionMode;
  /** Applied (and cleared) the next time the camera is constructed. */
  pending?: ConnectionMode;
  /** NVR the camera came from, and its channel there. Needed to move back. */
  nvrNativeId: string;
  nvrChannel: number;
}

/** The part of the DOM Storage interface used here. */
export interface KeyValueStorage {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const CONNECTION_STATE_KEY = "directConnectionState";

export function readConnectionState(
  storage: KeyValueStorage | undefined,
): ConnectionState | undefined {
  const raw = storage?.getItem(CONNECTION_STATE_KEY);
  if (!raw) return undefined;
  try {
    const state = JSON.parse(raw) as ConnectionState;
    if (
      (state?.mode !== "nvr" && state?.mode !== "direct") ||
      typeof state.nvrNativeId !== "string" ||
      !state.nvrNativeId ||
      !Number.isInteger(state.nvrChannel)
    ) {
      return undefined;
    }
    return state;
  } catch {
    return undefined;
  }
}

export function writeConnectionState(
  storage: KeyValueStorage,
  state: ConnectionState,
): void {
  storage.setItem(CONNECTION_STATE_KEY, JSON.stringify(state));
}

/**
 * Apply a pending switch, if there is one, and return the resulting state.
 * Must run before the camera object is constructed. If the values needed for
 * the switch are missing, the pending request is dropped and the camera keeps
 * its current connection.
 */
export function applyPendingSwitch(
  storage: KeyValueStorage | undefined,
  getNvrStorage: (nvrNativeId: string) => KeyValueStorage | undefined,
): ConnectionState | undefined {
  const state = readConnectionState(storage);
  if (!storage || !state?.pending) return state;

  const { pending, ...current } = state;
  if (pending === current.mode) {
    writeConnectionState(storage, current);
    return current;
  }

  const source =
    pending === "direct"
      ? {
          ipAddress: storage.getItem("directIpAddress"),
          username: storage.getItem("directUsername"),
          password: storage.getItem("directPassword"),
        }
      : (() => {
          const nvr = getNvrStorage(current.nvrNativeId);
          return {
            ipAddress: nvr?.getItem("ipAddress"),
            username: nvr?.getItem("username"),
            password: nvr?.getItem("password"),
          };
        })();

  if (!source.ipAddress || !source.username || !source.password) {
    writeConnectionState(storage, current);
    return current;
  }

  storage.setItem("ipAddress", source.ipAddress);
  storage.setItem("username", source.username);
  storage.setItem("password", source.password);
  storage.setItem(
    "rtspChannel",
    String(pending === "direct" ? 0 : current.nvrChannel),
  );
  // Now stored as the camera's own password; don't keep a second copy.
  storage.removeItem("directPassword");

  const next: ConnectionState = { ...current, mode: pending };
  writeConnectionState(storage, next);
  return next;
}

export interface CameraIdentity {
  uid?: string;
  serialNumber?: string;
  model?: string;
  name?: string;
}

const norm = (v?: string) => v?.trim().toLowerCase() || undefined;
// Some firmwares report an all-zero serial, which would "match" any camera.
const normSerial = (v?: string) => {
  const s = norm(v);
  return s && !/^0+$/.test(s) ? s : undefined;
};

/**
 * Decide whether the camera answering at an IP is the one behind the NVR
 * channel. A UID or serial number that both sides report is decisive either
 * way. Only when neither can be compared do we fall back to model *and* name.
 */
export function compareIdentity(
  expected: CameraIdentity & { nativeId?: string },
  actual: CameraIdentity,
): { same: boolean; reason: string } {
  const uid = norm(actual.uid);
  // Adoption puts the UID in the nativeId, so that works even if it was
  // never stored separately.
  if (uid && uid.length >= 8 && norm(expected.nativeId)?.includes(uid))
    return { same: true, reason: "UID matches" };
  if (uid && norm(expected.uid))
    return norm(expected.uid) === uid
      ? { same: true, reason: "UID matches" }
      : { same: false, reason: "the UID belongs to a different camera" };

  const serial = normSerial(actual.serialNumber);
  if (serial && normSerial(expected.serialNumber))
    return normSerial(expected.serialNumber) === serial
      ? { same: true, reason: "serial number matches" }
      : {
          same: false,
          reason: "the serial number belongs to a different camera",
        };

  const same =
    !!norm(actual.model) &&
    !!norm(actual.name) &&
    norm(actual.model) === norm(expected.model) &&
    norm(actual.name) === norm(expected.name);
  return same
    ? { same, reason: "model and name match (no UID or serial to compare)" }
    : {
        same,
        reason:
          "there was no UID or serial number to compare, and the model and name don't both match",
      };
}

/** Turn a connection error into something that says what to do about it. */
export function describeDirectError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/socket closed|ECONNRESET|EPIPE/i.test(msg))
    return (
      `the camera closed the connection before login (${msg}). NVR kit cameras ` +
      `such as the B1200 do this while the NVR is using them, so they need to ` +
      `stay on the NVR.`
    );
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|timed? ?out/i.test(msg))
    return `couldn't reach a Reolink camera at that address (${msg}).`;
  if (/login/i.test(msg))
    return `login failed, check the camera's own username and password (${msg}).`;
  return msg;
}
