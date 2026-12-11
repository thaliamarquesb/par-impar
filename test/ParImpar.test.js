const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { makeCommitment, randomSalt } = require("../utils/commitment");

const STAKE = ethers.parseEther("1");
const WINDOW = 3600; // 1h
const Status = { None: 0, Open: 1, Joined: 2, Finished: 3, Cancelled: 4 };

async function deployFixture() {
  const [creator, challenger, other] = await ethers.getSigners();
  const game = await ethers.deployContract("ParImpar");
  await game.waitForDeployment();
  const address = await game.getAddress();
  const chainId = (await ethers.provider.getNetwork()).chainId;
  return { game, address, chainId, creator, challenger, other };
}

async function create(ctx, bit, opts = {}) {
  const { stake = STAKE, window = WINDOW, salt = randomSalt(), signer = ctx.creator } = opts;
  const commitment = makeCommitment({
    contract: ctx.address,
    chainId: ctx.chainId,
    creator: signer.address,
    bit,
    salt,
  });
  await ctx.game.connect(signer).createGame(commitment, window, { value: stake });
  const id = await ctx.game.gameCount();
  return { id, commitment, salt, bit };
}

describe("ParImpar", () => {
  describe("createGame", () => {
    it("cria o jogo, guarda o estado e emite evento", async () => {
      const ctx = await loadFixture(deployFixture);
      const salt = randomSalt();
      const commitment = makeCommitment({
        contract: ctx.address, chainId: ctx.chainId, creator: ctx.creator.address, bit: 1, salt,
      });
      await expect(ctx.game.connect(ctx.creator).createGame(commitment, WINDOW, { value: STAKE }))
        .to.emit(ctx.game, "GameCreated")
        .withArgs(1, ctx.creator.address, STAKE, commitment, WINDOW);

      const g = await ctx.game.games(1);
      expect(g.creator).to.equal(ctx.creator.address);
      expect(g.stake).to.equal(STAKE);
      expect(g.commitment).to.equal(commitment);
      expect(g.status).to.equal(Status.Open);
      expect(await ethers.provider.getBalance(ctx.address)).to.equal(STAKE);
    });

    it("rejeita stake zero", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.game.createGame(ethers.id("x"), WINDOW, { value: 0 })
      ).to.be.revertedWithCustomError(ctx.game, "ZeroStake");
    });

    it("rejeita commitment vazio", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.game.createGame(ethers.ZeroHash, WINDOW, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "EmptyCommitment");
    });

    it("rejeita janela fora dos limites", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.game.createGame(ethers.id("x"), 60, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "InvalidRevealWindow");
      await expect(
        ctx.game.createGame(ethers.id("x"), 8 * 24 * 3600, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "InvalidRevealWindow");
    });

    it("rejeita reutilização do mesmo commitment (reuso de nonce/salt)", async () => {
      const ctx = await loadFixture(deployFixture);
      const salt = randomSalt();
      await create(ctx, 1, { salt });
      const commitment = makeCommitment({
        contract: ctx.address, chainId: ctx.chainId, creator: ctx.creator.address, bit: 1, salt,
      });
      await expect(
        ctx.game.createGame(commitment, WINDOW, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "CommitmentAlreadyUsed");
    });
  });

  describe("joinGame", () => {
    it("desafiante entra com o mesmo valor", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE }))
        .to.emit(ctx.game, "GameJoined");
      const g = await ctx.game.games(id);
      expect(g.challenger).to.equal(ctx.challenger.address);
      expect(g.challengerBit).to.equal(0);
      expect(g.status).to.equal(Status.Joined);
      expect(g.revealDeadline).to.be.gt(0);
    });

    it("rejeita valor diferente do stake", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(
        ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE - 1n })
      ).to.be.revertedWithCustomError(ctx.game, "WrongStake");
      await expect(
        ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE + 1n })
      ).to.be.revertedWithCustomError(ctx.game, "WrongStake");
    });

    it("rejeita o próprio criador", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(
        ctx.game.connect(ctx.creator).joinGame(id, 0, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "CreatorCannotJoin");
    });

    it("rejeita bit inválido", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(
        ctx.game.connect(ctx.challenger).joinGame(id, 2, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "InvalidBit");
    });

    it("rejeita jogo inexistente e jogo já ocupado", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.game.connect(ctx.challenger).joinGame(99, 0, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
      const { id } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await expect(
        ctx.game.connect(ctx.other).joinGame(id, 1, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });
  });

  describe("reveal", () => {
    // [bit criador, bit desafiante]: soma par => criador vence; ímpar => desafiante vence
    for (const [cb, ch] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
      it(`criador=${cb} desafiante=${ch}: vencedor correto recebe 2x stake`, async () => {
        const ctx = await loadFixture(deployFixture);
        const { id, salt } = await create(ctx, cb);
        await ctx.game.connect(ctx.challenger).joinGame(id, ch, { value: STAKE });
        await ctx.game.connect(ctx.creator).reveal(id, cb, salt);

        const creatorWins = (cb + ch) % 2 === 0;
        const winner = creatorWins ? ctx.creator : ctx.challenger;
        const loser = creatorWins ? ctx.challenger : ctx.creator;
        expect(await ctx.game.pendingWithdrawals(winner.address)).to.equal(2n * STAKE);
        expect(await ctx.game.pendingWithdrawals(loser.address)).to.equal(0n);
        expect((await ctx.game.games(id)).status).to.equal(Status.Finished);

        await expect(ctx.game.connect(winner).withdraw()).to.changeEtherBalance(winner, 2n * STAKE);
        expect(await ethers.provider.getBalance(ctx.address)).to.equal(0n);
      });
    }

    it("rejeita salt errado", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 1, randomSalt())
      ).to.be.revertedWithCustomError(ctx.game, "InvalidReveal");
    });

    it("rejeita bit diferente do comprometido (criador não pode trocar o bit)", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 0, salt)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidReveal");
    });

    it("rejeita bit inválido (2) mesmo com commitment válido para ele", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 2);
      await ctx.game.connect(ctx.challenger).joinGame(id, 1, { value: STAKE });
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 2, salt)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidBit");
    });

    it("só o criador revela (quem vê o salt na mempool não consegue usar)", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await expect(
        ctx.game.connect(ctx.challenger).reveal(id, 1, salt)
      ).to.be.revertedWithCustomError(ctx.game, "NotCreator");
    });

    it("rejeita revelar antes de alguém entrar", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 1);
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 1, salt)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });

    it("rejeita revelar após o prazo", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await time.increase(WINDOW + 1);
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 1, salt)
      ).to.be.revertedWithCustomError(ctx.game, "DeadlinePassed");
    });

    it("não permite revelar duas vezes", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 1, { value: STAKE });
      await ctx.game.connect(ctx.creator).reveal(id, 1, salt);
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 1, salt)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });

    it("commitment de um jogo não vale em outro contrato/criador (vinculado ao endereço)", async () => {
      const ctx = await loadFixture(deployFixture);
      const salt = randomSalt();
      // atacante copia o hash do criador legítimo
      const victimCommit = makeCommitment({
        contract: ctx.address, chainId: ctx.chainId, creator: ctx.creator.address, bit: 1, salt,
      });
      await ctx.game.connect(ctx.other).createGame(victimCommit, WINDOW, { value: STAKE });
      const id = await ctx.game.gameCount();
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      // nem o atacante consegue revelar, pois o hash inclui o endereço do criador original
      await expect(
        ctx.game.connect(ctx.other).reveal(id, 1, salt)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidReveal");
    });
  });

  describe("claimTimeout", () => {
    it("rejeita antes do prazo", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await expect(ctx.game.claimTimeout(id))
        .to.be.revertedWithCustomError(ctx.game, "DeadlineNotPassed");
    });

    it("após o prazo, desafiante leva o prêmio (criador que some perde)", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id, salt } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await time.increase(WINDOW + 1);
      await expect(ctx.game.connect(ctx.other).claimTimeout(id)).to.emit(ctx.game, "GameTimedOut");
      expect(await ctx.game.pendingWithdrawals(ctx.challenger.address)).to.equal(2n * STAKE);
      await expect(ctx.game.connect(ctx.challenger).withdraw())
        .to.changeEtherBalance(ctx.challenger, 2n * STAKE);
      // revelar depois do timeout não funciona
      await expect(
        ctx.game.connect(ctx.creator).reveal(id, 1, salt)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });

    it("rejeita em jogo aberto ou finalizado", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(ctx.game.claimTimeout(id)).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });
  });

  describe("cancelGame", () => {
    it("criador cancela jogo aberto e recupera o stake", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(ctx.game.connect(ctx.creator).cancelGame(id)).to.emit(ctx.game, "GameCancelled");
      expect((await ctx.game.games(id)).status).to.equal(Status.Cancelled);
      await expect(ctx.game.connect(ctx.creator).withdraw())
        .to.changeEtherBalance(ctx.creator, STAKE);
      await expect(
        ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE })
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });

    it("só o criador cancela", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await expect(
        ctx.game.connect(ctx.other).cancelGame(id)
      ).to.be.revertedWithCustomError(ctx.game, "NotCreator");
    });

    it("não cancela depois que alguém entrou (evita o criador desistir ao ver o bit do desafiante)", async () => {
      const ctx = await loadFixture(deployFixture);
      const { id } = await create(ctx, 1);
      await ctx.game.connect(ctx.challenger).joinGame(id, 0, { value: STAKE });
      await expect(
        ctx.game.connect(ctx.creator).cancelGame(id)
      ).to.be.revertedWithCustomError(ctx.game, "InvalidStatus");
    });
  });

  describe("withdraw", () => {
    it("rejeita saque sem saldo e saque duplo", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.game.connect(ctx.other).withdraw())
        .to.be.revertedWithCustomError(ctx.game, "NothingToWithdraw");
      const { id } = await create(ctx, 1);
      await ctx.game.connect(ctx.creator).cancelGame(id);
      await ctx.game.connect(ctx.creator).withdraw();
      await expect(ctx.game.connect(ctx.creator).withdraw())
        .to.be.revertedWithCustomError(ctx.game, "NothingToWithdraw");
    });

    it("resiste a ataque de reentrância", async () => {
      const ctx = await loadFixture(deployFixture);
      const attacker = await ethers.deployContract("ReentrancyAttacker", [ctx.address]);
      await attacker.waitForDeployment();
      const attackerAddr = await attacker.getAddress();

      // Jogo 1: atacante (desafiante, bit 0) vence contra criador com bit 1 (soma ímpar)
      const g1 = await create(ctx, 1);
      await attacker.join(g1.id, 0, { value: STAKE });
      await ctx.game.connect(ctx.creator).reveal(g1.id, 1, g1.salt);

      // Jogo 2: outro dinheiro "em risco" dentro do contrato
      await create(ctx, 1, { signer: ctx.other });

      await attacker.attack();

      expect(await attacker.reentryAttempts()).to.equal(1n);
      expect(await attacker.reentrySucceeded()).to.equal(false);
      expect(await ethers.provider.getBalance(attackerAddr)).to.equal(2n * STAKE);
      // sobra exatamente o stake do jogo 2
      expect(await ethers.provider.getBalance(ctx.address)).to.equal(STAKE);
    });
  });

  it("invariante: saldo do contrato = stakes em jogo + saldos pendentes", async () => {
    const ctx = await loadFixture(deployFixture);
    const a = await create(ctx, 1);                          // aberto: 1 stake
    const b = await create(ctx, 0, { signer: ctx.other });    // vai finalizar: 2 stakes pendentes
    await ctx.game.connect(ctx.challenger).joinGame(b.id, 0, { value: STAKE });
    await ctx.game.connect(ctx.other).reveal(b.id, 0, b.salt);
    expect(await ethers.provider.getBalance(ctx.address)).to.equal(
      STAKE + (await ctx.game.pendingWithdrawals(ctx.other.address))
    );
    await ctx.game.connect(ctx.creator).cancelGame(a.id);
  });
});
