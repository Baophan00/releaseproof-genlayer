#!/usr/bin/env node
/**
 * Seed real, verified releases on the deployed ReleaseProof contract.
 *
 *   node scripts/seed_studionet.js <contract address>
 *
 * Registers and verifies genlayerlabs/genlayer-js v2.2.0 and v2.1.0 against the
 * live GitHub release API. Every write uses an explicit Studio fee estimate and
 * waits for FINALIZED; a leader ERROR aborts instead of being reported as seed.
 */
const fs = require("fs");
const path = require("path");
const { createClient, createAccount } = require("genlayer-js");
const { studionet } = require("genlayer-js/chains");

const KEYFILE = path.join(__dirname, ".releaseproof-keys.json");
const FEE_PARAMS = {
  leaderTimeunitsAllocation: 600n,
  validatorTimeunitsAllocation: 600n,
  executionBudgetPerRound: 20000000000000000n,
  totalMessageFees: 0n,
  appealRounds: 0n,
  rotations: [0n],
};
const SEEDS = [
  { repo: "genlayerlabs/genlayer-js", tag: "v2.2.0" },
  { repo: "genlayerlabs/genlayer-js", tag: "v2.1.0" },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function addressFromArgv() {
  const address = process.argv[2];
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new Error("usage: node scripts/seed_studionet.js <0x contract address>");
  }
  return address;
}

async function withRetry(fn, label) {
  let last;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      const message = String((error && error.message) || error);
      if (!/DOCTYPE|fetch failed|ECONNRESET|ETIMEDOUT|timeout|temporarily unavailable|not available|502|503|504|rate limit|-32029/i.test(message)) {
        throw error;
      }
      console.log(`  ${label}: transport hiccup, retry ${attempt + 1}/10`);
      await sleep(5000);
    }
  }
  throw last;
}

function leader(receipt) {
  const receipts =
    (receipt && receipt.consensus_data && receipt.consensus_data.leader_receipt) || [];
  return Array.isArray(receipts) ? receipts[0] : receipts;
}

function explainFailure(receipt) {
  const first = leader(receipt) || {};
  return JSON.stringify(
    first.genvm_result || first.result || first.calldata || receipt,
    null,
    2
  ).slice(0, 2500);
}

async function write(client, address, functionName, args, label) {
  const estimate = await withRetry(
    () => client.estimateTransactionFees(FEE_PARAMS),
    `${label} fee estimate`
  );
  const fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };
  const hash = await withRetry(
    () => client.writeContract({ address, functionName, args, value: 0n, fees }),
    label
  );
  console.log(`${label} tx`, hash);
  const receipt = await withRetry(
    () =>
      client.waitForTransactionReceipt({
        hash,
        status: "FINALIZED",
        retries: 240,
        interval: 3000,
      }),
    `${label} receipt`
  );
  const first = leader(receipt) || {};
  const result = String(first.execution_result || "").toUpperCase();
  console.log(`${label} leader`, result || "(none)");
  if (result === "ERROR") {
    throw new Error(`${label} failed on chain:\n${explainFailure(receipt)}`);
  }
  return hash;
}

(async () => {
  const address = addressFromArgv();
  const keyring = JSON.parse(fs.readFileSync(KEYFILE, "utf8"));
  const account = createAccount(keyring.submitter);
  const client = createClient({ chain: studionet, account });
  console.log("submitter", account.address);
  console.log("contract", address);

  for (const seed of SEEDS) {
    const existing = await withRetry(
      () => client.readContract({ address, functionName: "list_releases", args: [0, 100] }),
      "read ledger"
    );
    const already = (existing || []).find(
      (row) =>
        String(row.repo).toLowerCase() === seed.repo.toLowerCase() &&
        String(row.tag).toLowerCase() === seed.tag.toLowerCase()
    );
    if (!already) {
      await write(client, address, "register", [seed.repo, seed.tag], `register ${seed.tag}`);
    } else {
      console.log(`${seed.tag} already registered as ${already.id}`);
    }
  }

  const rows = await withRetry(
    () => client.readContract({ address, functionName: "list_releases", args: [0, 100] }),
    "read ledger"
  );
  for (const seed of SEEDS) {
    const row = (rows || []).find(
      (item) =>
        String(item.repo).toLowerCase() === seed.repo.toLowerCase() &&
        String(item.tag).toLowerCase() === seed.tag.toLowerCase()
    );
    if (!row) throw new Error(`registration for ${seed.repo}@${seed.tag} not found`);
    if (row.status === "verified") {
      console.log(`${seed.repo}@${seed.tag} already verified as release ${row.id}`);
      continue;
    }
    await write(client, address, "verify", [String(row.id)], `verify ${seed.tag}`);
  }

  const finalRows = await withRetry(
    () => client.readContract({ address, functionName: "list_releases", args: [0, 100] }),
    "read final ledger"
  );
  const stats = await withRetry(
    () => client.readContract({ address, functionName: "stats", args: [] }),
    "stats"
  );
  console.log("\nSEEDED LEDGER");
  for (const row of finalRows || []) {
    console.log(
      JSON.stringify({
        id: row.id,
        repo: row.repo,
        tag: row.tag,
        status: row.status,
        title: row.title,
        published_at: row.published_at,
        assets_count: row.assets_count,
        target_commitish: row.target_commitish,
        release_url: row.release_url,
        verified_at: row.verified_at,
      })
    );
  }
  console.log("stats", JSON.stringify(stats));
  const verified = (finalRows || []).filter((row) => row.status === "verified");
  if (verified.length < SEEDS.length) {
    throw new Error(`only ${verified.length}/${SEEDS.length} seeds verified`);
  }
})().catch((error) => {
  console.error("SEED FAILED:", error.message);
  if (error.cause) console.error(String(error.cause).slice(0, 1200));
  process.exit(1);
});
