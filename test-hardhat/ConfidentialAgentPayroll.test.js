const assert = require("node:assert");
const hre = require("hardhat");
const { FhevmType } = require("@fhevm/hardhat-plugin");

// Local FHEVM cleartext/mock host (chainId 31337). Amounts are plain units.
describe("ConfidentialAgentPayroll (real FHEVM wiring)", function () {
  this.timeout(300000);

  let employer, agent, freelancer, vault, stranger, auditor;
  let token, tokenAddr, payroll, payrollAddr;

  async function enc(contractAddr, user, values) {
    const input = hre.fhevm.createEncryptedInput(contractAddr, user.address);
    for (const v of values) input.add64(v);
    return input.encrypt();
  }

  async function decrypt(handle, contractAddr, user) {
    return hre.fhevm.userDecryptEuint(FhevmType.euint64, handle, contractAddr, user);
  }

  before(async function () {
    [employer, agent, freelancer, vault, stranger, auditor] =
      await hre.ethers.getSigners();

    token = await (await hre.ethers.getContractFactory("MockConfidentialUSDT"))
      .connect(employer)
      .deploy();
    await token.waitForDeployment();
    tokenAddr = await token.getAddress();

    payroll = await (
      await hre.ethers.getContractFactory("ConfidentialAgentPayroll")
    )
      .connect(employer)
      .deploy(agent.address, vault.address, 8800, tokenAddr);
    await payroll.waitForDeployment();
    payrollAddr = await payroll.getAddress();

    await hre.fhevm.assertCoprocessorInitialized(payroll, "ConfidentialAgentPayroll");
    await hre.fhevm.assertCoprocessorInitialized(token, "MockConfidentialUSDT");

    // Fund payroll with 250 mcUSDT (encrypted mint straight to payroll).
    const fund = await enc(tokenAddr, employer, [250]);
    await (await token.mint(payrollAddr, fund.handles[0], fund.inputProof)).wait();

    await (await payroll.setAllowlist(freelancer.address, true)).wait();

    // Encrypted policy: cap 100/payment, budget 250 total.
    const policy = await enc(payrollAddr, employer, [100, 250]);
    await (
      await payroll.setPolicy(policy.handles[0], policy.handles[1], policy.inputProof)
    ).wait();
  });

  it("agent pays allowlisted freelancer: 50 -> 44 freelancer / 6 vault, budget 250 -> 200", async function () {
    const amt = await enc(payrollAddr, agent, [50]);
    const tx = await payroll
      .connect(agent)
      .pay(freelancer.address, amt.handles[0], amt.inputProof, hre.ethers.id("INV-1"));
    await tx.wait();

    assert.strictEqual(await payroll.paymentCount(), 1n);
    const p = await payroll.paymentAt(0);
    assert.strictEqual(await decrypt(p.approvedHandle, payrollAddr, freelancer), 50n);
    assert.strictEqual(
      await decrypt(p.freelancerTransferredHandle, payrollAddr, freelancer),
      44n
    );
    assert.strictEqual(await decrypt(p.vaultTransferredHandle, payrollAddr, vault), 6n);
    assert.strictEqual(await decrypt(await payroll.budgetHandle(), payrollAddr, employer), 200n);

    // Recipient's confidential token balance is 44.
    const bal = await token.confidentialBalanceOf(freelancer.address);
    assert.strictEqual(await decrypt(bal, tokenAddr, freelancer), 44n);
  });

  it("over-cap payment approves encrypted zero, budget unchanged", async function () {
    const amt = await enc(payrollAddr, agent, [101]); // cap is 100
    await (
      await payroll
        .connect(agent)
        .pay(freelancer.address, amt.handles[0], amt.inputProof, hre.ethers.id("INV-2"))
    ).wait();

    const p = await payroll.paymentAt(1);
    assert.strictEqual(await decrypt(p.approvedHandle, payrollAddr, freelancer), 0n);
    assert.strictEqual(
      await decrypt(p.freelancerTransferredHandle, payrollAddr, freelancer),
      0n
    );
    assert.strictEqual(await decrypt(await payroll.budgetHandle(), payrollAddr, employer), 200n);
  });

  it("over-budget payment approves encrypted zero", async function () {
    // Spend 100 + 100 (both within cap): budget 200 -> 0.
    for (const inv of ["INV-3", "INV-4"]) {
      const amt = await enc(payrollAddr, agent, [100]);
      await (
        await payroll
          .connect(agent)
          .pay(freelancer.address, amt.handles[0], amt.inputProof, hre.ethers.id(inv))
      ).wait();
    }
    assert.strictEqual(await decrypt(await payroll.budgetHandle(), payrollAddr, employer), 0n);

    const amt = await enc(payrollAddr, agent, [1]);
    await (
      await payroll
        .connect(agent)
        .pay(freelancer.address, amt.handles[0], amt.inputProof, hre.ethers.id("INV-5"))
    ).wait();
    const p = await payroll.paymentAt(4);
    assert.strictEqual(await decrypt(p.approvedHandle, payrollAddr, freelancer), 0n);
  });

  it("non-agent and non-allowlisted are blocked", async function () {
    const amt = await enc(payrollAddr, stranger, [10]);
    await assert.rejects(
      payroll
        .connect(stranger)
        .pay(freelancer.address, amt.handles[0], amt.inputProof, hre.ethers.id("INV-6"))
    );
    const amt2 = await enc(payrollAddr, agent, [10]);
    await assert.rejects(
      payroll
        .connect(agent)
        .pay(stranger.address, amt2.handles[0], amt2.inputProof, hre.ethers.id("INV-7"))
    );
  });

  it("invoice replay is blocked", async function () {
    const amt = await enc(payrollAddr, agent, [10]);
    await assert.rejects(
      payroll
        .connect(agent)
        .pay(freelancer.address, amt.handles[0], amt.inputProof, hre.ethers.id("INV-1"))
    );
  });

  it("auditor grant lets auditor decrypt that payment only", async function () {
    await (await payroll.grantDecrypt(0, auditor.address)).wait();
    assert.strictEqual(await payroll.canDecrypt(0, auditor.address), true);
    const p = await payroll.paymentAt(0);
    assert.strictEqual(await decrypt(p.approvedHandle, payrollAddr, auditor), 50n);
  });
});
