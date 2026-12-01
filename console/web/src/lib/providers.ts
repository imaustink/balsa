import type { Provider, ProviderLink, Snapshot } from './api'
import { hashStr } from './model'

// Services outside the cluster (clouds, certificate authorities, secret
// stores) and the controllers in it that talk to them.

const HUES: Record<string, number> = {
  aws: 32, cloudflare: 22, gcp: 140, azure: 205, letsencrypt: 222, zerossl: 160, 'google-trust': 140,
  digitalocean: 210, hashicorp: 265, '1password': 215, bitwarden: 215, github: 270,
}

/** A provider's color: its brand's, near enough, or one from its name. */
export const providerHue = (id: string) => HUES[id] ?? 20 + (hashStr(id) % 300)

export const linkOK = (l: ProviderLink) => l.ready && !l.error

/** A provider is failing when any link to it is. */
export const providerOK = (p: Provider) => p.links.every(linkOK)

/** The links whose controller runs in a namespace. */
export function linksFrom(snap: Snapshot, ns: string): { p: Provider; l: ProviderLink }[] {
  return (snap.providers ?? []).flatMap(p => p.links.filter(l => l.namespace === ns).map(l => ({ p, l })))
}

/** A link in a few words: "Route 53 · external-dns". */
export const linkLabel = (l: ProviderLink) => `${l.service} · ${l.controller}`
