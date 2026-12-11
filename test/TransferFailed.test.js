const { expect } = require("chai");
const { ethers } = require("hardhat");
const { makeCommitment, randomSalt } = require("../utils/commitment");

const STAKE = ethers.parseEther("1");

describe("ParImpar - saque para contrato que recusa ETH", () => {
  it("reverte com TransferFailed e não perde o saldo pendente", async () => {
    const [creator] = await ethers.getSigners();
    const game = await ethers.deployContract("ParImpar");
    const gameAddr = await game.getAddress();
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const rejecter = await ethers.deployContract("RejectEther", [gameAddr]);
    const rejecterAddr = await rejecter.getAddress();

    const salt = randomSalt();
    const commitment = makeCommitment({
      contract: gameAddr, chainId, creator: creator.address, bit: 1, salt,
    });
    await game.createGame(commitment, 3600, { value: STAKE });
    // criador 1 + desafiante 0 = ímpar => desafiante (RejectEther) vence
    await rejecter.join(1, 0, { value: STAKE });
    await game.reveal(1, 1, salt);

    await expect(rejecter.withdraw()).to.be.revertedWithCustomError(game, "TransferFailed");
    // a transação inteira reverteu: o prêmio continua disponível
    expect(await game.pendingWithdrawals(rejecterAddr)).to.equal(2n * STAKE);
    expect(await ethers.provider.getBalance(gameAddr)).to.equal(2n * STAKE);
  });
});