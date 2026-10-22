import { getPublicTabMetadata } from "../ranking/policy";
import type { ICollectionToken } from "./contracts";

interface IIdentitySource {
  getControl(): Promise<ICollectionToken & { collectionEnabled: boolean }>;
  getIdentity(): Promise<{
    dataEpoch: string;
    identityVersion: string;
    key: CryptoKey;
  }>;
}

export interface IPageIdentity extends ICollectionToken {
  pageKey: string;
  identityVersion: string;
  title: string;
  domain: string;
}

interface IIdentityOptions {
  isDomainExcluded?: (domain: string) => boolean;
}

/** Full URLs only exist while signing; consumers receive bounded metadata. */
export class ActivityIdentity {
  constructor(
    private source: IIdentitySource,
    private options: IIdentityOptions = {}
  ) {}

  async identify(
    tab: Partial<chrome.tabs.Tab>,
    token: ICollectionToken
  ): Promise<IPageIdentity | null> {
    const expected = {
      dataEpoch: token.dataEpoch,
      collectionRevision: token.collectionRevision,
    };
    const rawUrl = tab.url || tab.pendingUrl || "";
    const metadata = getPublicTabMetadata(tab);
    if (!metadata || this.options.isDomainExcluded?.(metadata.domain))
      return null;
    const control = await this.source.getControl();
    if (!isCurrent(control, expected)) return null;
    const identity = await this.source.getIdentity();
    if (identity.dataEpoch !== expected.dataEpoch) return null;
    // URL normalizes scheme/hostname, but keeps path, query and fragment distinct.
    const canonicalUrl = new URL(rawUrl).href;
    const signature = await crypto.subtle.sign(
      "HMAC",
      identity.key,
      new TextEncoder().encode(`${identity.identityVersion}\n${canonicalUrl}`)
    );
    // Clearing data or pausing collection may happen while Web Crypto is pending.
    if (!isCurrent(await this.source.getControl(), expected)) return null;
    const digest = Array.from(new Uint8Array(signature), (value) =>
      value.toString(16).padStart(2, "0")
    ).join("");
    return {
      dataEpoch: expected.dataEpoch,
      collectionRevision: expected.collectionRevision,
      pageKey: `${identity.identityVersion}:${digest}`,
      identityVersion: identity.identityVersion,
      ...metadata,
    };
  }
}

function isCurrent(
  current: ICollectionToken & { collectionEnabled: boolean },
  token: ICollectionToken
): boolean {
  return (
    current.collectionEnabled &&
    current.dataEpoch === token.dataEpoch &&
    current.collectionRevision === token.collectionRevision
  );
}
