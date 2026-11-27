import { isAdmin, sessionCookie } from "../../../lib/admin.js";
import { defaultWorkspaceId } from "../../../lib/workspaces.js";
import { pool } from "../../../lib/db.js";
import { isCloudflareAccountId, providers } from "../../../lib/provider-config.js";
import { checkProviderConnection } from "../../../lib/provider-check.js";
import {
  credentialStorageReady, decryptProviderKey, readProviderCredential, saveProviderCredential, markProviderVerified,
} from "../../../lib/provider-credentials.js";
import { readJson } from "../../../lib/space.js";

export const maxDuration = 25;

function reply(status, message) {
  return Response.json({ message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request) {
  if (!await isAdmin(request.cookies.get(sessionCookie)?.value)) return reply(401, "Sign in required.");
  if (!credentialStorageReady()) return reply(503, "Provider credential storage is not configured.");

  let payload;
  try {
    payload = await readJson(request, 8192);
  } catch (error) {
    return reply(error.status || 400, "Send a valid provider credential request.");
  }
  const { provider, operation } = payload;
  if (typeof provider !== "string" || !Object.hasOwn(providers, provider) ||
      !["save", "test"].includes(operation))
    return reply(400, "Choose a supported provider and action.");

  let envelope;
  let key;
  let accountId = null;
  try {
    if (operation === "save") {
      key = typeof payload.key === "string" ? payload.key.trim() : "";
      if (!/^[!-~]{1,4096}$/.test(key)) return reply(400, "Enter an API key without spaces.");
      if (providers[provider].requiresAccountId) {
        accountId = typeof payload.accountId === "string" ? payload.accountId.trim().toLowerCase() : "";
        if (!isCloudflareAccountId(accountId)) return reply(400, "Enter a valid Cloudflare account ID.");
      }
    } else {
      const stored = await readProviderCredential(pool, defaultWorkspaceId, provider);
      if (!stored) return reply(404, "Save a key for this provider first.");
      envelope = stored.encrypted_key;
      accountId = stored.account_id;
      key = decryptProviderKey(provider, envelope);
    }

    const failure = await checkProviderConnection(provider, { key, accountId });
    if (failure.status) return reply(failure.status, failure.message);

    if (operation === "save") {
      await saveProviderCredential(pool, defaultWorkspaceId, provider, { key, accountId });
      return reply(200, "Connection verified and API key saved.");
    }

    const verified = await markProviderVerified(pool, defaultWorkspaceId, provider, envelope);
    return verified
      ? reply(200, "Connection verified.")
      : reply(409, "The saved key changed during the check. Test it again.");
  } catch {
    return reply(503, "Could not read or save provider credentials. Check the server configuration.");
  }
}
