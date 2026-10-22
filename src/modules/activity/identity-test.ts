import assert from "assert";
import { webcrypto } from "crypto";
import { ActivityIdentity } from "./identity";

const FIRST_EPOCH = "10000000-0000-4000-8000-000000000001";
const SECOND_EPOCH = "10000000-0000-4000-8000-000000000002";

describe("Activity page identity", () => {
  let originalCrypto: PropertyDescriptor | undefined;
  let key: CryptoKey;
  let control: {
    dataEpoch: string;
    collectionRevision: number;
    collectionEnabled: boolean;
  };
  const page = {
    url: "https://Example.COM/Topic/1?q=two#reply",
    title: "Example topic",
  };

  before(() => {
    originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
  });

  after(() => {
    if (originalCrypto) {
      Object.defineProperty(globalThis, "crypto", originalCrypto);
    } else {
      Reflect.deleteProperty(globalThis, "crypto");
    }
  });

  beforeEach(async () => {
    key = await crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    control = {
      dataEpoch: FIRST_EPOCH,
      collectionRevision: 1,
      collectionEnabled: true,
    };
  });

  function source() {
    return {
      getControl: async () => ({ ...control }),
      getIdentity: async () => ({
        dataEpoch: control.dataEpoch,
        identityVersion: "1",
        key,
      }),
    };
  }

  it("normalizes only the URL standard and never returns the full URL", async () => {
    const identity = new ActivityIdentity(source());
    const first = await identity.identify(page, control);
    const same = await identity.identify(
      { ...page, url: "https://example.com/Topic/1?q=two#reply" },
      control
    );
    assert(first);
    assert.strictEqual(first.pageKey, same?.pageKey);
    assert.match(first.pageKey, /^1:[\da-f]{64}$/);
    assert.strictEqual(first.domain, "example.com");
    assert(!JSON.stringify(first).includes("/Topic/1"));
    assert(!JSON.stringify(first).includes("q=two"));
    const variants = [
      "https://example.com/topic/1?q=two#reply",
      "https://example.com/Topic/1/?q=two#reply",
      "https://example.com/Topic/1?q=three#reply",
      "https://example.com/Topic/1?q=two#other",
      "https://www.example.com/Topic/1?q=two#reply",
      "http://example.com/Topic/1?q=two#reply",
    ];
    const keys = await Promise.all(
      variants.map(
        async (url) =>
          (
            await identity.identify({ ...page, url }, control)
          )?.pageKey
      )
    );
    assert.strictEqual(new Set([first.pageKey, ...keys]).size, 7);
  });

  it("limits titles and shares a page identity between different tab instances", async () => {
    const identity = new ActivityIdentity(source());
    const first = await identity.identify(
      { ...page, id: 10, title: "x".repeat(500) },
      control
    );
    const second = await identity.identify({ ...page, id: 11 }, control);
    assert.strictEqual(first?.title.length, 180);
    assert.strictEqual(first?.pageKey, second?.pageKey);
  });

  it("filters excluded pages before accessing identity material", async () => {
    let accesses = 0;
    const backing = source();
    const identity = new ActivityIdentity(
      {
        ...backing,
        getControl: async () => {
          accesses += 1;
          return backing.getControl();
        },
      },
      { isDomainExcluded: (domain) => domain === "excluded.example.com" }
    );
    for (const url of [
      "chrome://extensions/",
      "file:///private/topic",
      "https://127.0.0.1/topic",
      "https://[::1]/topic",
      "https://localhost/topic",
      "https://wiki.internal/topic",
      "https://excluded.example.com/topic",
      "not a URL",
    ]) {
      assert.strictEqual(await identity.identify({ url }, control), null);
    }
    assert.strictEqual(
      await identity.identify({ ...page, incognito: true }, control),
      null
    );
    assert.strictEqual(accesses, 0);
  });

  it("rejects paused and stale collection tokens", async () => {
    const identity = new ActivityIdentity(source());
    const oldToken = { ...control };
    control.collectionEnabled = false;
    assert.strictEqual(await identity.identify(page, oldToken), null);
    control.collectionEnabled = true;
    control.collectionRevision += 1;
    assert.strictEqual(await identity.identify(page, oldToken), null);
  });

  it("rejects a key response that finishes after clearing data", async () => {
    let release!: (value: {
      dataEpoch: string;
      identityVersion: string;
      key: CryptoKey;
    }) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const backing = source();
    const identity = new ActivityIdentity({
      ...backing,
      getIdentity: () => {
        entered();
        return new Promise((resolve) => (release = resolve));
      },
    });
    const pending = identity.identify(page, control);
    await started;
    control.dataEpoch = SECOND_EPOCH;
    release({ dataEpoch: FIRST_EPOCH, identityVersion: "1", key });
    assert.strictEqual(await pending, null);
  });

  it("rotating the private key changes page identity", async () => {
    const identity = new ActivityIdentity(source());
    const first = await identity.identify(page, control);
    key = await crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    control.dataEpoch = SECOND_EPOCH;
    const second = await identity.identify(page, control);
    assert.notStrictEqual(first?.pageKey, second?.pageKey);
    assert.strictEqual(second?.dataEpoch, SECOND_EPOCH);
    assert.strictEqual(key.extractable, false);
  });
});
