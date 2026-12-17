# OrbitPay Confidential Agent Payroll

BNB Chain Privacy Hackathon — Zama track (10,000 cUSDT, up to 5 winners).
Deadline 15 Jan 2027 23:59 UTC. Status: registered on HackQuest,
deployed on BSC testnet, NOT submitted yet.

## Idea
An AI agent pays allowlisted freelancers under employer-set guardrails —
per-payment cap, total budget, allowlist, atomic split (freelancer/vault),
invoice replay protection. With Zama FHE on BSC testnet (chainId 97) the
amounts, cap and remaining budget stay encrypted: the public sees a payment
happened, the recipient decrypts only their own amount, an auditor sees only
what the employer grants. Confidentiality is essential: public payroll leaks
every salary; public agent budgets leak the employer's treasury policy.

Differentiation vs plain confidential payroll: the payer is an autonomous
agent bounded by *encrypted* policy — even the agent's limits are not public.

## FHEVM wiring (17 Dec 2026)
- `src/ConfidentialAgentPayroll.sol` — real Zama FHEVM
  (`@fhevm/solidity` 0.14.9, `ZamaBscConfig`: BSC mainnet 56 / testnet 97 /
  local 31337):
  - cap, budget, amounts are `euint64`; inputs are `externalEuint64` +
    input proof via `FHE.fromExternal`;
  - guardrails evaluated homomorphically: `FHE.le(amount, cap)` AND
    `FHE.le(amount, budget)`, `FHE.select` approves the amount or an
    encrypted zero (over-cap/over-budget does not revert and does not leak
    which guardrail tripped);
  - budget decremented with `FHE.sub`; split computed with an `euint128`
    intermediate (`FHE.mul`/`FHE.div`) so `amount * splitBps` cannot wrap;
  - decrypt rights via ACL: `FHE.allowThis` / `FHE.allow` (permanent per
    handle), `FHE.allowTransient` to the token before transfer;
  - atomic split paid through ERC-7984 `confidentialTransfer`
    (`@openzeppelin/confidential-contracts` 0.5.3 `IERC7984`); actual
    transferred handles recorded per payment (ERC-7984 caps silently at
    balance, so fund the payroll contract and set budget ≤ funded balance).
- `src/MockConfidentialUSDT.sol` — local/demo ERC-7984 token. On BSC testnet
  point the payroll at Zama's official cUSDT instead.
- `test-hardhat/` — Hardhat + `@fhevm/hardhat-plugin` 0.13.0-1 (alpha)
  cleartext host, **6/6 PASS**: pay 50 → 44 freelancer / 6 vault, budget
  250 → 200; over-cap (101 > cap 100) approves encrypted 0; over-budget
  approves encrypted 0; non-agent / non-allowlisted / invoice replay
  blocked; auditor grant decrypts that payment. Recipient confidential
  balance verified by user-decrypt.
- Foundry: `forge build` PASS (solc 0.8.27, cancun, viaIR; payroll
  5,696 B runtime). FHE execution tests run under Hardhat's mock host —
  plain Foundry has no FHE coprocessor.
- Version note: `@openzeppelin/confidential-contracts@0.5.3` peer-pins
  `@fhevm/solidity@0.11.1`, but BSC config (`ZamaBscConfig`) only exists in
  0.14.x, so install uses `--legacy-peer-deps`. ERC-7984 compiles and runs
  against 0.14.9 in the local host; re-verify against Zama's official BSC
  testnet cUSDT + relayer before deploy.
- `frontend/` — Vite demo wired to Zama SDK (`@zama-fhe/sdk` 3.9.2,
  `bscTestnet` preset chain 97, relayer https://relayer.testnet.zama.org,
  no API key on testnet): wallet connect + chain switch, employer encrypts
  cap/budget (`sdk.encrypt` euint64) + allowlist, agent encrypts amount and
  pays, decrypt view for cap/budget/payment/balance
  (`sdk.decryption.decryptValues`). Deployed BSC testnet: payroll
  `0xF32Cb24BB7295d741C6843cd0004363c1b2D9692`, mock token
  `0xDEd46b489BCD24D6BC6c23b294738BDFe80B30F2`. `npm run build` PASS
  (dist ~11MB, TFHE/KMS WASM + encrypt worker). Run: `cd frontend &&
  npm install --legacy-peer-deps && npm run dev`. Not yet smoke-tested with
  a live wallet signature.

Run locally:
```sh
npm install --legacy-peer-deps
npm test          # hardhat test, FHEVM cleartext host
npm run compile
forge build
```

## Next (needs user order)
1. Verify HackQuest terms/eligibility (Indonesia not explicit in public
   sources; no country restriction found) + register.
2. Deploy BSC testnet against official cUSDT, fund + set policy, smoke pay.
3. Frontend with Zama SDK encrypt/decrypt, demo site, 3-min video, X thread.
Workshop: Zama office hours 22 Dec 2026.
