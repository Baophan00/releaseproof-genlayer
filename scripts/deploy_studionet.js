#!/usr/bin/env node
/**
 * Deploy ReleaseProof to GenLayer Studio Network with genlayer-js 2.2.0.
 *
 *   node scripts/deploy_studionet.js
 *
 * The deploy receipt can exist even when the contract's __init__ failed, so the
 * script reads stats() back after FINALIZED as the real proof of deployment.
 */
const fs = require("fs");
const path = require("path");
const { createClient, createAccount, generatePrivateKey } = require("genlayer-js");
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function keys() {
  if (fs.existsSync(KEYFILE)) {
    return JSON.parse(fs.readFileSync(KEYFILE, "utf8"));
  }
  const generated = {
    deployer: generatePrivateKey(),
    submitter: generatePrivateKey(),
  };
  fs.writeFileSync(KEYFILE, JSON.stringify(generated, null, 2), { mode: 0o600 });
  fs.chmodSync(KEYFILE, 0o600);
  return generated;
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

function leaderResult(receipt) {
  const receipts =
    (receipt && receipt.consensus_data && receipt.consensus_data.leader_receipt) || [];
  const first = Array.isArray(receipts) ? receipts[0] : receipts;
  return String((first && first.execution_result) || "").toUpperCase();
}

(async () => {
  const keyring = keys();
  fs.chmodSync(KEYFILE, 0o600);
  const account = createAccount(keyring.deployer);
  const client = createClient({ chain: studionet, account });
  const code = new Uint8Array(
    fs.readFileSync(path.join(process.cwd(), "contracts/release_proof.py"))
  );

  console.log("deployer", account.address);
  console.log("network", studionet.name, studionet.id);

  await withRetry(() => client.initializeConsensusSmartContract(), "consensus");

  const estimate = await withRetry(() => client.estimateTransactionFees(FEE_PARAMS), "fee estimate");
  console.log("fee estimate", String(estimate.feeValue));
  const fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };

  const hash = await withRetry(
    () => client.deployContract({ code, args: [], fees }),
    "deploy"
  );
  console.log("deploy tx", hash);

  const receipt = await withRetry(
    () =>
      client.waitForTransactionReceipt({
        hash,
        status: "FINALIZED",
        retries: 240,
        interval: 3000,
      }),
    "receipt"
  );

  const result = leaderResult(receipt);
  console.log("leader execution_result", result || "(none)");
  if (result === "ERROR") {
    const leader =
      (receipt.consensus_data && receipt.consensus_data.leader_receipt) || [];
    const first = Array.isArray(leader) ? leader[0] : leader;
    throw new Error(
      `deploy reverted in __init__: ${JSON.stringify(first && first.genvm_result).slice(0, 900)}`
    );
  }

  const address =
    (receipt.data && receipt.data.contract_address) ||
    (receipt.data && receipt.data.contractAddress) ||
    (receipt.txDataDecoded && receipt.txDataDecoded.contractAddress) ||
    receipt.contract_address ||
    receipt.contractAddress;
  if (!address) {
    throw new Error(`no contract address in receipt: ${JSON.stringify(receipt).slice(0, 1200)}`);
  }
  console.log("contract", address);

  const stats = await withRetry(
    () => client.readContract({ address, functionName: "stats", args: [] }),
    "stats"
  );
  console.log("stats", JSON.stringify(stats));
  console.log(`explorer https://explorer-studio.genlayer.com/address/${address}`);
  console.log(`\nnext: put ${address} in app/src.js, rebuild, then seed with`);
  console.log(`  node scripts/seed_studionet.js ${address}`);
})().catch((error) => {
  console.error("DEPLOY FAILED:", error.message);
  if (error.cause) console.error(String(error.cause).slice(0, 1200));
  process.exit(1);
});
