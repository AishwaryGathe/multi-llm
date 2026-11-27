import { defaultWorkspaceId } from "./workspaces.js";
import { createHash } from "node:crypto";

export function quotaScope(provider, encryptedKey, model, workspaceId = defaultWorkspaceId) {
  if (provider !== "groq") return null;
  const credentialId = createHash("sha256")
    .update(workspaceId === defaultWorkspaceId ? encryptedKey : workspaceId + ":" + encryptedKey).digest("hex");
  return [provider, credentialId, model];
}

function count(value) {
  if (!/^\d+$/.test(value ?? "")) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

// Groq publishes durations such as 2m59.56s, rather than Unix timestamps.
function duration(value) {
  if (!/^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/.test(value ?? "")) return null;
  const units = { h: 3600000, m: 60000, s: 1000, ms: 1 };
  const milliseconds = [...value.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)]
    .reduce((sum, [, amount, unit]) => sum + Number(amount) * units[unit], 0);
  return milliseconds > 0 && milliseconds <= 86400000 ? milliseconds : null;
}

export function observeGroqQuota(headers, now = Date.now()) {
  return ["requests", "tokens"].flatMap((dimension) => {
    const remaining = count(headers.get("x-ratelimit-remaining-" + dimension));
    const limit = count(headers.get("x-ratelimit-limit-" + dimension));
    const delay = duration(headers.get("x-ratelimit-reset-" + dimension));
    if (remaining === null || delay === null || (limit !== null && remaining > limit)) return [];
    return [{ dimension, remaining, limit, observedAt: new Date(now), resetAt: new Date(now + Math.ceil(delay)) }];
  });
}

async function locked(db, scope, work) {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(scope)]);
    const result = await work();
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

const scopeWhere = "provider=$1 AND credential_id=$2 AND model=$3";
const fresh = `reset_at > now() AND observed_at >
  now() - CASE dimension WHEN 'requests' THEN interval '5 minutes' ELSE interval '60 seconds' END`;

export async function providerQuotaBlock(db, scope, tokens) {
  const { rows } = await db.query(`
    SELECT s.dimension, s.remaining,
      CASE s.dimension WHEN 'tokens' THEN coalesce(sum(r.tokens),0) ELSE count(r.id) END AS held
    FROM provider_quota_snapshots s
    LEFT JOIN provider_quota_reservations r
      ON r.provider=s.provider AND r.credential_id=s.credential_id AND r.model=s.model
        AND r.expires_at > now()
    WHERE s.provider=$1 AND s.credential_id=$2 AND s.model=$3 AND ${fresh}
    GROUP BY s.dimension,s.remaining`, scope);
  const blocked = rows.find(({ dimension, remaining, held }) =>
    Number(remaining) - Number(held) < (dimension === "tokens" ? tokens : 1));
  return blocked && "provider_quota:" + blocked.dimension;
}

export function reserveProviderQuota(db, scope, tokens) {
  return locked(db, scope, async () => {
    // An expired lease might have reached the provider. When its quota window
    // is still known, keep its estimated spend and release its concurrency slot.
    await db.query(`
      WITH expired AS (
        DELETE FROM provider_quota_reservations
        WHERE ${scopeWhere} AND expires_at <= now()
        RETURNING tokens, expires_at
      )
      UPDATE provider_quota_snapshots s
      SET remaining=greatest(0, s.remaining - (
        SELECT CASE s.dimension WHEN 'requests' THEN count(*) ELSE coalesce(sum(tokens),0) END
        FROM expired WHERE expires_at >= s.observed_at
      ))
      WHERE ${scopeWhere} AND dimension IN ('requests','tokens') AND ${fresh}`, scope);

    const reason = await providerQuotaBlock(db, scope, tokens);
    if (reason) return { reason };
    const { rows: [reservation] } = await db.query(
      `INSERT INTO provider_quota_reservations(provider,credential_id,model,tokens,expires_at)
       VALUES ($1,$2,$3,$4,clock_timestamp()+interval '200 seconds') RETURNING id`,
      [...scope, tokens],
    );
    return reservation;
  });
}

export function settleProviderQuota(db, scope, reservationId, observations, submitted) {
  return locked(db, scope, async () => {
    const { rows: [reservation] } = await db.query(
      `DELETE FROM provider_quota_reservations WHERE ${scopeWhere} AND id=$4 RETURNING tokens`,
      [...scope, reservationId],
    );
    if (!reservation || !submitted) return;

    for (const dimension of ["requests", "tokens"]) {
      const observation = observations.find((entry) => entry.dimension === dimension);
      if (observation) {
        await db.query(`
          INSERT INTO provider_quota_snapshots AS current
            (provider,credential_id,model,dimension,remaining,quota_limit,observed_at,reset_at)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE $8::timestamptz > clock_timestamp()
          ON CONFLICT (provider,credential_id,model,dimension) DO UPDATE SET
            remaining=CASE WHEN current.reset_at > EXCLUDED.observed_at
              THEN least(current.remaining,EXCLUDED.remaining) ELSE EXCLUDED.remaining END,
            quota_limit=CASE WHEN current.observed_at <= EXCLUDED.observed_at
              THEN EXCLUDED.quota_limit ELSE current.quota_limit END,
            observed_at=greatest(current.observed_at,EXCLUDED.observed_at),
            reset_at=CASE WHEN current.reset_at > EXCLUDED.observed_at
              THEN greatest(current.reset_at,EXCLUDED.reset_at) ELSE EXCLUDED.reset_at END
          WHERE EXCLUDED.reset_at > current.observed_at`,
        [...scope, dimension, observation.remaining, observation.limit, observation.observedAt, observation.resetAt]);
      } else {
        // Missing headers reveal no new quota. Charge the local estimate only
        // against an existing fresh snapshot and release concurrency either way.
        await db.query(`
          UPDATE provider_quota_snapshots SET remaining=greatest(0,remaining-$5)
          WHERE ${scopeWhere} AND dimension=$4 AND ${fresh}`,
        [...scope, dimension, dimension === "tokens" ? reservation.tokens : 1]);
      }
    }
  });
}
