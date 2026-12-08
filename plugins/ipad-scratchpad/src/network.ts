import os from "node:os";

/** Who may open a connection to the iPad link at all (before any token check). */

const unmap = (address: string | undefined): string => (address ?? "").replace(/^::ffff:/i, "").toLowerCase();

function ipv4(address: string): number[] | null {
	const parts = address.split(".");
	if (parts.length !== 4) return null;
	const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
	return bytes.every((b) => b >= 0 && b <= 255) ? bytes : null;
}

export function isLoopback(address: string | undefined): boolean {
	const a = unmap(address);
	return a === "::1" || ipv4(a)?.[0] === 127;
}

/** Tailscale's ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
export function isTailscaleAddress(address: string | undefined): boolean {
	const a = unmap(address);
	const v4 = ipv4(a);
	if (v4) return v4[0] === 100 && v4[1]! >= 64 && v4[1]! <= 127;
	return a.startsWith("fd7a:115c:a1e0:");
}

export function isPrivateLan(address: string | undefined): boolean {
	const v4 = ipv4(unmap(address));
	if (!v4) return false;
	return v4[0] === 10 || (v4[0] === 172 && v4[1]! >= 16 && v4[1]! <= 31) || (v4[0] === 192 && v4[1] === 168);
}

export interface LocalAddresses { tailscale: string[]; lan: string[] }

/** The Mac's own addresses. Tailscale addresses must sit on a tunnel interface
 *  (utun*), so a network that happens to hand out 100.64/10 addresses on
 *  Wi-Fi (carrier-grade NAT) is never mistaken for the private Tailscale link. */
export function localAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): LocalAddresses {
	const tailscale: string[] = [], lan: string[] = [];
	for (const [name, infos] of Object.entries(interfaces)) {
		for (const info of infos ?? []) {
			if (info.internal) continue;
			if (/^(utun|tailscale)/.test(name) && isTailscaleAddress(info.address)) tailscale.push(unmap(info.address));
			else if (/^(en|bridge)/.test(name) && info.family === "IPv4" && isPrivateLan(info.address)) lan.push(info.address);
		}
	}
	// IPv4 first: easier to read and type.
	tailscale.sort((a, b) => Number(a.includes(":")) - Number(b.includes(":")));
	return { tailscale, lan };
}

/** Allow: this Mac itself; a Tailscale peer reaching our Tailscale address;
 *  and, only when enabled, a private-LAN peer reaching our LAN address. */
export function connectionAllowed(local: string | undefined, remote: string | undefined, options: { lan: boolean }, mine: LocalAddresses = localAddresses()): boolean {
	const l = unmap(local), r = unmap(remote);
	if (isLoopback(l) && isLoopback(r)) return true;
	if (mine.tailscale.includes(l) && isTailscaleAddress(r)) return true;
	if (options.lan && mine.lan.includes(l) && isPrivateLan(r)) return true;
	return false;
}
