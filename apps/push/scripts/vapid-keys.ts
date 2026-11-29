/**
 * Make a VAPID key pair for the push sender. Run once: `npm run keys --workspace=apps/push`.
 * The public key goes in wrangler.jsonc and in the site's VITE_VAPID_PUBLIC_KEY; the private key
 * is a secret (`npx wrangler@4 secret put VAPID_PRIVATE_JWK`) and must never be committed.
 */
import { b64urlEncode } from "../src/webpush.ts";

const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const publicKey = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
const { key_ops: _ops, ext: _ext, ...jwk } = await crypto.subtle.exportKey("jwk", pair.privateKey);

console.log("Public key (safe to share; goes in wrangler.jsonc and Vercel's VITE_VAPID_PUBLIC_KEY):\n");
console.log(publicKey);
console.log("\nPrivate key (SECRET; paste it when `npx wrangler@4 secret put VAPID_PRIVATE_JWK` asks, then forget it):\n");
console.log(JSON.stringify(jwk));
