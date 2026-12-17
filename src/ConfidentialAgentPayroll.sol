// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title OrbitPay Confidential Agent Payroll (BNB Privacy Hackathon, Zama track)
/// @notice An AI agent pays allowlisted freelancers in an ERC-7984 confidential
///         token (cUSDT on BSC testnet, chainId 97). Amounts, the per-payment
///         cap and the remaining budget are FHE ciphertexts (`euint64`);
///         plaintext amounts never touch the chain. Only the recipient (and
///         an auditor the employer explicitly grants) may decrypt an amount.
/// @dev Real FHEVM wiring (@fhevm/solidity 0.14.9, `ZamaBscConfig`):
///      - inputs arrive as `externalEuint64` + input proof, converted with
///        `FHE.fromExternal` (proof is bound to this contract + caller);
///      - cap/budget guardrails are evaluated homomorphically with `FHE.le`
///        and `FHE.select` — an over-cap or over-budget payment approves an
///        encrypted zero instead of reverting, so the chain does not leak
///        which guardrail tripped or by how much;
///      - budget is decremented with `FHE.sub`;
///      - decrypt rights are ACL grants (`FHE.allow` / `FHE.allowThis`),
///        permanent and irrevocable per handle;
///      - the atomic split is paid through ERC-7984 `confidentialTransfer`.
///      Funding model: the employer funds this contract with the confidential
///      token and sets an encrypted budget no larger than the funded balance.
///      ERC-7984 transfers cap silently at the available balance, so the
///      actual transferred handles are recorded per payment.
contract ConfidentialAgentPayroll is ZamaBscConfig {
    address public employer;
    address public agent;
    IERC7984 public token;

    euint64 private _encryptedCap; // max per payment
    euint64 private _encryptedBudget; // remaining budget
    uint16 public splitBps; // share to freelancer; remainder to vault
    address public vault;

    mapping(address => bool) public allowlisted;
    mapping(bytes32 => bool) public invoiceUsed;

    struct Payment {
        address recipient;
        euint64 approvedAmount; // after cap/budget guardrails (0 if blocked)
        euint64 freelancerTransferred; // actual ERC-7984 amount moved
        euint64 vaultTransferred;
        bytes32 invoiceHash;
        uint64 timestamp;
    }
    Payment[] private _payments;
    mapping(uint256 => mapping(address => bool)) public canDecrypt;

    event AgentSet(address agent);
    event AllowlistSet(address recipient, bool allowed);
    event PolicySet(bytes32 capHandle, bytes32 budgetHandle, uint16 splitBps, address vault);
    /// @dev No amount in the event: amounts stay encrypted.
    event Paid(uint256 indexed paymentId, address indexed recipient, bytes32 invoiceHash);
    event DecryptGranted(uint256 indexed paymentId, address viewer);

    error NotEmployer();
    error NotAgent();
    error NotAllowlisted();
    error InvoiceReplay();
    error BadSplit();
    error ZeroAddress();
    error PolicyNotSet();
    error NoSuchPayment();

    modifier onlyEmployer() {
        if (msg.sender != employer) revert NotEmployer();
        _;
    }

    constructor(address _agent, address _vault, uint16 _splitBps, address _token) {
        if (_agent == address(0) || _vault == address(0) || _token == address(0)) {
            revert ZeroAddress();
        }
        if (_splitBps == 0 || _splitBps > 10_000) revert BadSplit();
        employer = msg.sender;
        agent = _agent;
        vault = _vault;
        splitBps = _splitBps;
        token = IERC7984(_token);
    }

    function setAgent(address _agent) external onlyEmployer {
        if (_agent == address(0)) revert ZeroAddress();
        agent = _agent;
        emit AgentSet(_agent);
    }

    function setAllowlist(address recipient, bool allowed) external onlyEmployer {
        allowlisted[recipient] = allowed;
        emit AllowlistSet(recipient, allowed);
    }

    /// @notice Employer sets the encrypted cap + budget. Both handles must be
    ///         encrypted in one input (single shared input proof).
    function setPolicy(
        externalEuint64 capInput,
        externalEuint64 budgetInput,
        bytes calldata inputProof
    ) external onlyEmployer {
        _encryptedCap = FHE.fromExternal(capInput, inputProof);
        _encryptedBudget = FHE.fromExternal(budgetInput, inputProof);
        FHE.allowThis(_encryptedCap);
        FHE.allowThis(_encryptedBudget);
        FHE.allow(_encryptedCap, employer);
        FHE.allow(_encryptedBudget, employer);
        emit PolicySet(
            euint64.unwrap(_encryptedCap),
            euint64.unwrap(_encryptedBudget),
            splitBps,
            vault
        );
    }

    /// @notice Agent pays an allowlisted freelancer an encrypted amount.
    /// @dev Over-cap / over-budget amounts approve encrypted zero (no revert,
    ///      no leak). The invoice is consumed either way, so a blocked
    ///      invoice cannot be replayed with a tweaked amount.
    function pay(
        address recipient,
        externalEuint64 amountInput,
        bytes calldata inputProof,
        bytes32 invoiceHash
    ) external returns (uint256 paymentId) {
        if (msg.sender != agent) revert NotAgent();
        if (!allowlisted[recipient]) revert NotAllowlisted();
        if (!FHE.isInitialized(_encryptedCap) || !FHE.isInitialized(_encryptedBudget)) {
            revert PolicyNotSet();
        }
        if (invoiceUsed[invoiceHash]) revert InvoiceReplay();
        invoiceUsed[invoiceHash] = true;

        euint64 amount = FHE.fromExternal(amountInput, inputProof);

        // Encrypted guardrails: amount <= cap AND amount <= remaining budget.
        ebool withinCap = FHE.le(amount, _encryptedCap);
        ebool withinBudget = FHE.le(amount, _encryptedBudget);
        ebool approved_ = FHE.and(withinCap, withinBudget);
        euint64 approved = FHE.select(approved_, amount, FHE.asEuint64(0));

        _encryptedBudget = FHE.sub(_encryptedBudget, approved);
        FHE.allowThis(_encryptedBudget);
        FHE.allow(_encryptedBudget, employer);

        // Atomic split; euint128 intermediate so amount * splitBps cannot wrap.
        euint128 scaled = FHE.mul(FHE.asEuint128(approved), uint128(splitBps));
        euint64 freelancerAmount = FHE.asEuint64(FHE.div(scaled, uint128(10_000)));
        euint64 vaultAmount = FHE.sub(approved, freelancerAmount);

        FHE.allowThis(approved);
        FHE.allow(approved, recipient);
        FHE.allow(approved, employer);
        FHE.allowThis(freelancerAmount);
        FHE.allowTransient(freelancerAmount, address(token));
        FHE.allowThis(vaultAmount);
        FHE.allowTransient(vaultAmount, address(token));

        euint64 freelancerTransferred = token.confidentialTransfer(recipient, freelancerAmount);
        euint64 vaultTransferred = token.confidentialTransfer(vault, vaultAmount);

        FHE.allowThis(freelancerTransferred);
        FHE.allow(freelancerTransferred, recipient);
        FHE.allow(freelancerTransferred, employer);
        FHE.allowThis(vaultTransferred);
        FHE.allow(vaultTransferred, vault);
        FHE.allow(vaultTransferred, employer);

        paymentId = _payments.length;
        _payments.push(
            Payment(
                recipient,
                approved,
                freelancerTransferred,
                vaultTransferred,
                invoiceHash,
                uint64(block.timestamp)
            )
        );
        canDecrypt[paymentId][recipient] = true;
        canDecrypt[paymentId][employer] = true;
        emit Paid(paymentId, recipient, invoiceHash);
    }

    /// @notice Employer grants an auditor decrypt rights for one payment only.
    /// @dev FHE ACL grants are permanent/irrevocable for that handle.
    function grantDecrypt(uint256 paymentId, address viewer) external onlyEmployer {
        if (paymentId >= _payments.length) revert NoSuchPayment();
        FHE.allow(_payments[paymentId].approvedAmount, viewer);
        FHE.allow(_payments[paymentId].freelancerTransferred, viewer);
        canDecrypt[paymentId][viewer] = true;
        emit DecryptGranted(paymentId, viewer);
    }

    function paymentCount() external view returns (uint256) {
        return _payments.length;
    }

    function capHandle() external view returns (bytes32) {
        return euint64.unwrap(_encryptedCap);
    }

    function budgetHandle() external view returns (bytes32) {
        return euint64.unwrap(_encryptedBudget);
    }

    function paymentAt(uint256 paymentId)
        external
        view
        returns (
            address recipient,
            bytes32 approvedHandle,
            bytes32 freelancerTransferredHandle,
            bytes32 vaultTransferredHandle,
            bytes32 invoiceHash,
            uint64 timestamp
        )
    {
        if (paymentId >= _payments.length) revert NoSuchPayment();
        Payment storage p = _payments[paymentId];
        return (
            p.recipient,
            euint64.unwrap(p.approvedAmount),
            euint64.unwrap(p.freelancerTransferred),
            euint64.unwrap(p.vaultTransferred),
            p.invoiceHash,
            p.timestamp
        );
    }
}
