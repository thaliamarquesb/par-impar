// Tasks para interagir com o contrato (local ou Sepolia).
// O salt do criador é guardado em .salts.json (NÃO versionar; quem perde o salt perde o stake).
const { task } = require("hardhat/config");
const fs = require("fs");
const { makeCommitment, randomSalt } = require("../utils/commitment");

const SALT_FILE = ".salts.json";
const STATUS = ["None", "Open", "Joined", "Finished", "Cancelled"];
const load = () => (fs.existsSync(SALT_FILE) ? JSON.parse(fs.readFileSync(SALT_FILE, "utf8")) : {});
const save = (o) => fs.writeFileSync(SALT_FILE, JSON.stringify(o, null, 2));

async function getGame(hre, address, signerIdx) {
  const signers = await hre.ethers.getSigners();
  const signer = signers[Number(signerIdx)];
  if (!signer) throw new Error(`Signer ${signerIdx} não configurado (veja PRIVATE_KEY / PRIVATE_KEY_2 no .env)`);
  return { game: await hre.ethers.getContractAt("ParImpar", address, signer), signer };
}
const saltKey = (chainId, contract, commitment) => `${chainId}:${contract.toLowerCase()}:${commitment}`;

task("pi-create", "Cria um jogo (criador, signer 0)")
  .addParam("contract", "endereço do contrato")
  .addParam("bit", "0 ou 1 (segredo)")
  .addParam("stake", "valor da aposta em ETH")
  .addOptionalParam("window", "janela de revelação em segundos", "3600")
  .addOptionalParam("signer", "índice da conta", "0")
  .setAction(async (a, hre) => {
    const { game, signer } = await getGame(hre, a.contract, a.signer);
    const bit = Number(a.bit);
    if (![0, 1].includes(bit)) throw new Error("bit deve ser 0 ou 1");
    const chainId = (await hre.ethers.provider.getNetwork()).chainId;
    const salt = randomSalt();
    const commitment = makeCommitment({ contract: a.contract, chainId, creator: signer.address, bit, salt });

    // Salva ANTES de enviar a transação: nunca perder o salt.
    const db = load();
    db[saltKey(chainId, a.contract, commitment)] = { bit, salt };
    save(db);

    const tx = await game.createGame(commitment, BigInt(a.window), { value: hre.ethers.parseEther(a.stake) });
    const rc = await tx.wait();
    const ev = rc.logs
      .map((l) => { try { return game.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "GameCreated");
    console.log(`Jogo criado! id = ${ev.args.id}  (tx ${tx.hash})`);
    console.log(`Salt salvo em ${SALT_FILE}. NÃO perca esse arquivo.`);
  });

task("pi-join", "Entra em um jogo (desafiante, signer 1)")
  .addParam("contract").addParam("id").addParam("bit", "0 ou 1")
  .addOptionalParam("signer", "índice da conta", "1")
  .setAction(async (a, hre) => {
    const { game } = await getGame(hre, a.contract, a.signer);
    const g = await game.games(a.id);
    const tx = await game.joinGame(a.id, Number(a.bit), { value: g.stake });
    await tx.wait();
    console.log(`Entrou no jogo ${a.id} com bit ${a.bit}. tx ${tx.hash}`);
  });

task("pi-reveal", "Revela o bit (criador, signer 0)")
  .addParam("contract").addParam("id")
  .addOptionalParam("signer", "índice da conta", "0")
  .setAction(async (a, hre) => {
    const { game } = await getGame(hre, a.contract, a.signer);
    const chainId = (await hre.ethers.provider.getNetwork()).chainId;
    const g = await game.games(a.id);
    const entry = load()[saltKey(chainId, a.contract, g.commitment)];
    if (!entry) throw new Error("Salt não encontrado em .salts.json para este jogo");
    const tx = await game.reveal(a.id, entry.bit, entry.salt);
    await tx.wait();
    console.log(`Revelado. tx ${tx.hash}. Use pi-show e pi-withdraw.`);
  });

task("pi-timeout", "Reivindica o prêmio se o criador não revelou")
  .addParam("contract").addParam("id")
  .addOptionalParam("signer", "índice da conta", "1")
  .setAction(async (a, hre) => {
    const { game } = await getGame(hre, a.contract, a.signer);
    await (await game.claimTimeout(a.id)).wait();
    console.log("Timeout reivindicado. Use pi-withdraw.");
  });

task("pi-cancel", "Cancela jogo aberto (criador)")
  .addParam("contract").addParam("id")
  .addOptionalParam("signer", "índice da conta", "0")
  .setAction(async (a, hre) => {
    const { game } = await getGame(hre, a.contract, a.signer);
    await (await game.cancelGame(a.id)).wait();
    console.log("Jogo cancelado. Use pi-withdraw.");
  });

task("pi-withdraw", "Saca o saldo acumulado")
  .addParam("contract")
  .addOptionalParam("signer", "índice da conta", "0")
  .setAction(async (a, hre) => {
    const { game, signer } = await getGame(hre, a.contract, a.signer);
    const p = await game.pendingWithdrawals(signer.address);
    console.log(`Saldo pendente: ${hre.ethers.formatEther(p)} ETH`);
    if (p === 0n) return;
    await (await game.withdraw()).wait();
    console.log("Sacado.");
  });

task("pi-show", "Mostra o estado de um jogo")
  .addParam("contract").addParam("id")
  .setAction(async (a, hre) => {
    const { game } = await getGame(hre, a.contract, 0);
    const g = await game.games(a.id);
    console.log({
      status: STATUS[Number(g.status)],
      creator: g.creator,
      challenger: g.challenger,
      stakeETH: hre.ethers.formatEther(g.stake),
      challengerBit: Number(g.challengerBit),
      revealDeadline: g.revealDeadline ? new Date(Number(g.revealDeadline) * 1000).toISOString() : null,
    });
  });
