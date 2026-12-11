// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ParImpar} from "../ParImpar.sol";

/// @dev SOMENTE PARA TESTES. Não tem receive/fallback, então recusa ETH.
contract RejectEther {
    ParImpar public immutable target;

    constructor(address t) {
        target = ParImpar(t);
    }

    function join(uint256 id, uint8 bit) external payable {
        target.joinGame{value: msg.value}(id, bit);
    }

    function withdraw() external {
        target.withdraw();
    }
}