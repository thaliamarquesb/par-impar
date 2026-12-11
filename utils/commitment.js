const { ethers } = require("ethers");

/**
 * Calcula o commitment EXATAMENTE como o contrato:
 * keccak256(abi.encode(address(this), block.chainid, creator, bit, salt))
 * Deve ser calculado OFF-CHAIN: nunca envie o salt para um nó RPC (nem em chamadas view).
 */
function makeCommitment({ contract, chainId, creator, bit, salt }) {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "uint256", "address", "uint8", "bytes32"],
      [contract, chainId, creator, bit, salt]
    )
  );
}

/** Salt de 32 bytes criptograficamente aleatório (nunca reutilizar!). */
function randomSalt() {
  return ethers.hexlify(ethers.randomBytes(32));
}

module.exports = { makeCommitment, randomSalt };
