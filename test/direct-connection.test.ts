import { describe, expect, it } from "vitest";
import {
  applyPendingSwitch,
  compareIdentity,
  describeDirectError,
  readConnectionState,
  writeConnectionState,
  type KeyValueStorage,
} from "../src/direct-connection";

/**
 * Moving a camera between the NVR and its own IP keeps its nativeId, so its
 * HomeKit pairing survives. What must hold: nothing changes until the switch
 * is applied, both directions restore a full set of connection values, and a
 * switch that can't be completed leaves the camera as it was.
 */

function store(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  const storage: KeyValueStorage = {
    getItem: (k) => data.get(k),
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
  return { data, storage };
}

const onNvr = () =>
  store({
    ipAddress: "10.0.0.2",
    username: "nvruser",
    password: "nvr-test",
    rtspChannel: "3",
    directIpAddress: "10.0.0.50",
    directUsername: "admin",
    directPassword: "cam-test",
  });
const nvr = store({
  ipAddress: "10.0.0.2",
  username: "nvruser",
  password: "nvr-test-changed",
});
const base = { mode: "nvr", nvrNativeId: "n-nvr", nvrChannel: 3 } as const;

describe("applyPendingSwitch", () => {
  it("does nothing for a camera that was never moved", () => {
    const cam = onNvr();
    const before = new Map(cam.data);
    expect(applyPendingSwitch(cam.storage, () => nvr.storage)).toBe(undefined);
    expect(cam.data).toEqual(before);
  });

  it("moves to direct, then back with the NVR's current login", () => {
    const cam = onNvr();
    writeConnectionState(cam.storage, { ...base, pending: "direct" });
    expect(cam.data.get("rtspChannel")).toBe("3");

    expect(applyPendingSwitch(cam.storage, () => nvr.storage)).toEqual({
      ...base,
      mode: "direct",
    });
    expect(cam.data.get("ipAddress")).toBe("10.0.0.50");
    expect(cam.data.get("password")).toBe("cam-test");
    expect(cam.data.get("rtspChannel")).toBe("0");
    expect(cam.data.has("directPassword")).toBe(false);

    writeConnectionState(cam.storage, {
      ...base,
      mode: "direct",
      pending: "nvr",
    });
    expect(applyPendingSwitch(cam.storage, () => nvr.storage)).toEqual(base);
    expect(cam.data.get("ipAddress")).toBe("10.0.0.2");
    expect(cam.data.get("password")).toBe("nvr-test-changed");
    expect(cam.data.get("rtspChannel")).toBe("3");
  });

  it("keeps the current connection when values are missing", () => {
    const cam = onNvr();
    cam.data.delete("directPassword");
    writeConnectionState(cam.storage, { ...base, pending: "direct" });
    expect(applyPendingSwitch(cam.storage, () => nvr.storage)).toEqual(base);
    expect(cam.data.get("ipAddress")).toBe("10.0.0.2");
    expect(cam.data.get("rtspChannel")).toBe("3");

    writeConnectionState(cam.storage, {
      ...base,
      mode: "direct",
      pending: "nvr",
    });
    expect(applyPendingSwitch(cam.storage, () => undefined)?.mode).toBe(
      "direct",
    );
  });

  it("ignores damaged state", () => {
    for (const bad of ["{", "null", '{"mode":"direct"}', '{"mode":"x"}'])
      expect(
        readConnectionState(store({ directConnectionState: bad }).storage),
      ).toBe(undefined);
  });
});

describe("compareIdentity", () => {
  const expected = {
    nativeId: "n-nvr-95270000ABCDEFGH-cam",
    serialNumber: "00000000000000",
    model: "RLC-1212A",
    name: "Gate",
  };

  it("trusts the UID over everything else", () => {
    expect(compareIdentity(expected, { uid: "95270000abcdefgh" }).same).toBe(
      true,
    );
    expect(
      compareIdentity(
        { ...expected, uid: "95270000ABCDEFGH" },
        { uid: "9527000099999999", model: "RLC-1212A", name: "Gate" },
      ).same,
    ).toBe(false);
  });

  it("does not match on an all-zero serial", () => {
    expect(
      compareIdentity(expected, {
        serialNumber: "00000000000000",
        model: "RLC-1212A",
        name: "Driveway",
      }).same,
    ).toBe(false);
  });

  it("needs both model and name without a UID or serial", () => {
    expect(
      compareIdentity(expected, { model: "RLC-1212A", name: "Gate" }).same,
    ).toBe(true);
    expect(compareIdentity(expected, { model: "RLC-1212A" }).same).toBe(false);
  });
});

describe("describeDirectError", () => {
  it("explains a camera that hangs up before login", () => {
    expect(describeDirectError(new Error("Baichuan socket closed"))).toContain(
      "stay on the NVR",
    );
  });
});
