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

/** What is known about this camera from its NVR and from Scrypted. */
export interface ExpectedCamera {
  nativeId?: string;
  uid?: string;
  /** Address the NVR lists for the channel, if it reports one. */
  ip?: string;
  model?: string;
  /** The names it goes by. Scrypted's can differ from the NVR's. */
  names: (string | undefined)[];
}

/** What the camera answering at an address says about itself. */
export interface ActualCamera {
  /** The address it answered on. */
  ip: string;
  uid?: string;
  model?: string;
  name?: string;
}

const norm = (v?: string) => v?.trim().toLowerCase() || undefined;

/**
 * Decide whether the camera answering at an IP is the one behind the NVR
 * channel. A UID that both sides report is decisive either way. Without one
 * (B1200 and other kit cameras have none), the NVR listing that same address
 * for the channel is enough; otherwise model *and* name must match.
 *
 * Deliberately ignores `serialNumber`: despite its name it isn't a stable
 * identifier. It has been seen to change on the same camera, so the value read
 * through the NVR and the one read directly needn't agree.
 */
export function compareIdentity(
  expected: ExpectedCamera,
  actual: ActualCamera,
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

  // Only a match counts: the NVR may have no address for it, or a stale one.
  if (norm(expected.ip) && norm(expected.ip) === norm(actual.ip))
    return { same: true, reason: "the NVR lists this address for it" };

  const model = norm(actual.model);
  const name = norm(actual.name);
  if (
    model &&
    name &&
    model === norm(expected.model) &&
    expected.names.some((n) => norm(n) === name)
  )
    return { same: true, reason: "model and name match (no UID to compare)" };

  const names = [...new Set(expected.names.filter((n) => norm(n)))];
  return {
    same: false,
    reason:
      `there was no UID to compare, and the model and name don't both match ` +
      `(expected ${names.join(" or ") || "unnamed"}, ${expected.model || "unknown model"})`,
  };
}

/** Turn a connection error into something that says what to do about it. */
export function describeDirectError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/socket closed|ECONNRESET|EPIPE/i.test(msg))
    return (
      `the camera closed the connection before login (${msg}). NVR kit cameras ` +
      `such as the B1200 accept only one connection on stock firmware, and the ` +
      `NVR is using it.`
    );
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|timed? ?out/i.test(msg))
    return `couldn't reach a Reolink camera at that address (${msg}).`;
  if (/login/i.test(msg))
    return `login failed, check the camera's own username and password (${msg}).`;
  return msg;
}
