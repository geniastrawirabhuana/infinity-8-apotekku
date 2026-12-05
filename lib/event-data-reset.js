'use strict';

const RESET_LOCK_CLASS = 58058;
const RESET_LOCK_ID = 1;

async function lockEventDataMutation(client) {
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [RESET_LOCK_CLASS, RESET_LOCK_ID]);
}

async function readInvitationTokenEpoch(client) {
  const result = await client.query(`SELECT CASE WHEN isfinite(valid_after)
    THEN (extract(epoch FROM valid_after) * 1000)::bigint ELSE 0::bigint END AS valid_after_ms
    FROM invitation_token_epoch WHERE singleton = true`);
  return Number(result.rows[0]?.valid_after_ms || 0);
}

module.exports = { lockEventDataMutation, readInvitationTokenEpoch };
