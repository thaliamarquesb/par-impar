// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ParImpar} from "../ParImpar.sol";

/// @dev SOMENTE PARA TESTES. Tenta reentrar em withdraw() ao receber ETH.
contract ReentrancyAttacker {
    ParImpar public immutable target;
    bool public reentrySucceeded;
    uint256 public reentryAttempts;

    constructor(address t) {
        target = ParImpar(t);
    }

    function join(uint256 id, uint8 bit) external payable {
        target.joinGame{value: msg.value}(id, bit);
    }

    function attack() external {
        target.withdraw();
    }

    receive() external payable {
        reentryAttempts++;
        try target.withdraw() {
            reentrySucceeded = true;
        } catch {}
    }
}
