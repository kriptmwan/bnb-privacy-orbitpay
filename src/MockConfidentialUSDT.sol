// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title MockConfidentialUSDT (local/demo only)
/// @notice ERC-7984 confidential token used to exercise OrbitPay locally and
///         on BSC testnet demos. On BSC testnet the payroll should point at
///         Zama's official cUSDT instead; this mock is NOT that token.
contract MockConfidentialUSDT is ZamaBscConfig, ERC7984, Ownable {
    constructor()
        ERC7984("Mock Confidential USDT", "mcUSDT", "")
        Ownable(msg.sender)
    {}

    function mint(address to, externalEuint64 amountInput, bytes calldata inputProof)
        external
        onlyOwner
    {
        _mint(to, FHE.fromExternal(amountInput, inputProof));
    }
}
