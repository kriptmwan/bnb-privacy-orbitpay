import { ethers } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { web } from "@zama-fhe/sdk/web";

export const CHAIN_ID = 97;
export const PAYROLL = "0xF32Cb24BB7295d741C6843cd0004363c1b2D9692";
export const TOKEN = "0xDEd46b489BCD24D6BC6c23b294738BDFe80B30F2";
const RPC = "https://bsc-testnet.bnbchain.org";

const PAYROLL_ABI = [
  "function employer() view returns (address)",
  "function agent() view returns (address)",
  "function vault() view returns (address)",
  "function splitBps() view returns (uint16)",
  "function paymentCount() view returns (uint256)",
  "function capHandle() view returns (bytes32)",
  "function budgetHandle() view returns (bytes32)",
  "function allowlisted(address) view returns (bool)",
  "function setAllowlist(address recipient, bool allowed)",
  "function setPolicy(bytes32 capInput, bytes32 budgetInput, bytes inputProof)",
  "function pay(address recipient, bytes32 amountInput, bytes inputProof, bytes32 invoiceHash) returns (uint256)",
  "function paymentAt(uint256 paymentId) view returns (address recipient, bytes32 approvedHandle, bytes32 freelancerTransferredHandle, bytes32 vaultTransferredHandle, bytes32 invoiceHash, uint64 timestamp)",
  "event Paid(uint256 indexed paymentId, address indexed recipient, bytes32 invoiceHash)",
];
const TOKEN_ABI = ["function confidentialBalanceOf(address) view returns (bytes32)"];

const $ = (id) => document.getElementById(id);
const log = (m) => { $("log").textContent += `${new Date().toISOString()} ${m}\n`; };
let provider, signer, account, sdk, payroll;

async function connect() {
  if (!window.ethereum) throw new Error("No injected wallet found");
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  try {
    await provider.send("wallet_switchEthereumChain", [{ chainId: "0x61" }]); // 97
  } catch (e) {
    if (e.code === 4902) {
      await provider.send("wallet_addEthereumChain", [{
        chainId: "0x61", chainName: "BSC Testnet",
        nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
        rpcUrls: [RPC], blockExplorerUrls: ["https://testnet.bscscan.com"],
      }]);
    } else throw e;
  }
  signer = await provider.getSigner();
  account = await signer.getAddress();
  // Zama relayer SDK: bscTestnet preset carries relayerUrl + ACL/KMS/input-verifier
  // addresses for chain 97; testnet relayer needs no API key.
  sdk = new ZamaSDK(createConfig({
    chains: [{ ...bscTestnet, network: RPC }],
    ethereum: window.ethereum,
    relayers: { [CHAIN_ID]: web() },
  }));
  payroll = new ethers.Contract(PAYROLL, PAYROLL_ABI, signer);
  $("account").textContent = `Connected ${account} · chain 97`;
  log(`connected ${account}`);
  await refresh();
}

async function refresh() {
  const read = new ethers.Contract(PAYROLL, PAYROLL_ABI, new ethers.JsonRpcProvider(RPC));
  const [employer, agent, split, count] = await Promise.all([
    read.employer(), read.agent(), read.splitBps(), read.paymentCount(),
  ]);
  $("state").innerHTML =
    `Employer <code>${employer}</code><br>Agent <code>${agent}</code><br>` +
    `Split ${Number(split) / 100}% freelancer · Payments ${count}`;
}

async function encrypt(values) {
  // Amounts are encrypted client-side; only handles + input proof go on-chain.
  return sdk.encrypt({
    values: values.map((v) => ({ type: "euint64", value: BigInt(v) })),
    contractAddress: PAYROLL,
    userAddress: account,
  });
}

async function decryptHandles(pairs) {
  const live = pairs.filter(([, h]) => h && !/^0x0+$/.test(h));
  if (!live.length) return "no handles set yet";
  const clear = await sdk.decryption.decryptValues(
    live.map(([, h]) => ({ encryptedValue: h, contractAddress: PAYROLL })),
  );
  return live.map(([name, h]) => `${name}: ${clear[h]}`).join("\n");
}

const run = (fn) => async () => {
  try { if (!sdk) await connect(); await fn(); }
  catch (e) { log(`ERROR ${e.shortMessage || e.message}`); }
};

$("connect").onclick = run(async () => {});
$("setPolicy").onclick = run(async () => {
  const { encryptedValues, inputProof } = await encrypt([$("cap").value, $("budget").value]);
  log("cap+budget encrypted, sending setPolicy…");
  const tx = await payroll.setPolicy(encryptedValues[0], encryptedValues[1], inputProof);
  log(`setPolicy tx ${tx.hash}`); await tx.wait(); log("policy set"); await refresh();
});
$("allow").onclick = run(async () => {
  const tx = await payroll.setAllowlist($("allowAddr").value.trim(), true);
  log(`allowlist tx ${tx.hash}`); await tx.wait(); log("allowlisted");
});
$("pay").onclick = run(async () => {
  const recipient = $("recipient").value.trim();
  const { encryptedValues, inputProof } = await encrypt([$("amount").value]);
  const invoiceHash = ethers.keccak256(ethers.toUtf8Bytes($("invoice").value));
  log("amount encrypted, sending pay…");
  const tx = await payroll.pay(recipient, encryptedValues[0], inputProof, invoiceHash);
  log(`pay tx ${tx.hash}`); const rc = await tx.wait();
  log(`paid in block ${rc.blockNumber} (amount stays encrypted)`); await refresh();
});
$("decryptPolicy").onclick = run(async () => {
  const [cap, budget] = await Promise.all([payroll.capHandle(), payroll.budgetHandle()]);
  $("decrypted").textContent = await decryptHandles([["cap", cap], ["budget remaining", budget]]);
});
$("decryptPayment").onclick = run(async () => {
  const p = await payroll.paymentAt(BigInt($("paymentId").value));
  $("decrypted").textContent =
    `recipient ${p.recipient}\n` + await decryptHandles([
      ["approved", p.approvedHandle],
      ["freelancer received", p.freelancerTransferredHandle],
      ["vault received", p.vaultTransferredHandle],
    ]);
});
$("decryptBalance").onclick = run(async () => {
  const token = new ethers.Contract(TOKEN, TOKEN_ABI, signer);
  const handle = await token.confidentialBalanceOf(account);
  const clear = await sdk.decryption.decryptValues(
    [{ encryptedValue: handle, contractAddress: TOKEN }]);
  $("decrypted").textContent = `my confidential balance: ${clear[handle]}`;
});
refresh().catch((e) => log(`read-only state unavailable: ${e.message}`));
